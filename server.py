import os
import subprocess
from fastapi import FastAPI, HTTPException, Body, UploadFile, File, Form
import re
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from pydantic import BaseModel
import shutil

app = FastAPI()

# static ディレクトリの HTML/CSS/JS を配信する。
app.mount("/static", StaticFiles(directory="static"), name="static")

ROOT_DIR = os.path.abspath(".")
EXCLUDED_DIRS = {"static", "__pycache__", ".git"}
EXCLUDED_FILES = {"server.py", "Dockerfile", "docker-compose.yml"}


def resolve_project_path(path: str) -> str:
    """プロジェクト外へのパス指定を拒否して絶対パスへ変換する。"""
    normalized = os.path.normpath(path or ".")
    if normalized == ".":
        return ROOT_DIR
    if normalized.startswith("/") or normalized == ".." or normalized.startswith("../"):
        raise HTTPException(status_code=400, detail="Invalid path")
    full_path = os.path.abspath(os.path.join(ROOT_DIR, normalized))
    if os.path.commonpath([ROOT_DIR, full_path]) != ROOT_DIR:
        raise HTTPException(status_code=400, detail="Invalid path")
    return full_path


def is_hidden_or_excluded(path: str) -> bool:
    parts = path.split(os.sep)
    return any(part in EXCLUDED_DIRS or part.startswith(".") for part in parts)


class FileContent(BaseModel):
    path: str
    content: str


class CreateFileRequest(BaseModel):
    path: str
    content: str = ""

class CreateDirectoryRequest(BaseModel):
    path: str


class RenameFileRequest(BaseModel):
    old_path: str
    new_path: str

@app.get("/")
def read_root():
    return FileResponse('static/index.html')

@app.get("/api/files")
def list_files():
    """List all files in the current directory (recursively), filtering out system files."""
    files = []

    for root, dirs, filenames in os.walk(ROOT_DIR):
        dirs[:] = [d for d in dirs if d not in EXCLUDED_DIRS and not d.startswith(".")]

        for filename in filenames:
            rel_path = os.path.relpath(os.path.join(root, filename), ROOT_DIR)
            if filename in EXCLUDED_FILES or is_hidden_or_excluded(rel_path):
                continue
            files.append(rel_path)
    return sorted(files)

@app.get("/api/directories")
def list_directories():
    """空フォルダを含む、表示可能なフォルダ一覧を返す。"""
    directories = []
    for root, dirs, _ in os.walk(ROOT_DIR):
        dirs[:] = [d for d in dirs if d not in EXCLUDED_DIRS and not d.startswith(".")]
        for dirname in dirs:
            rel_path = os.path.relpath(os.path.join(root, dirname), ROOT_DIR)
            if not is_hidden_or_excluded(rel_path):
                directories.append(rel_path)
    return sorted(directories)

@app.get("/api/files/{file_path:path}")
def read_file(file_path: str):
    """Read content of a file."""
    full_path = resolve_project_path(file_path)
    if not os.path.exists(full_path):
        raise HTTPException(status_code=404, detail="File not found")
    try:
        with open(full_path, 'r', encoding='utf-8') as f:
            return {"content": f.read()}
    except UnicodeDecodeError:
         return {"content": "Binary or non-UTF-8 file"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/files/{file_path:path}")
def save_file(file_path: str, file: FileContent):
    """Save content to a file."""
    try:
        full_path = resolve_project_path(file_path)
        with open(full_path, 'w', encoding='utf-8') as f:
            f.write(file.content)
        return {"status": "success"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/create-file")
def create_file(request: CreateFileRequest):
    """空ファイルを作成する。"""
    full_path = resolve_project_path(request.path)
    rel_path = os.path.relpath(full_path, ROOT_DIR)
    filename = os.path.basename(full_path)

    if filename in EXCLUDED_FILES or is_hidden_or_excluded(rel_path):
        raise HTTPException(status_code=403, detail="Cannot create this file")
    if os.path.exists(full_path):
        raise HTTPException(status_code=409, detail="File already exists")

    os.makedirs(os.path.dirname(full_path), exist_ok=True)
    with open(full_path, "w", encoding="utf-8") as f:
        f.write(request.content)

    return {"status": "success", "path": rel_path}

@app.post("/api/create-directory")
def create_directory(request: CreateDirectoryRequest):
    """プロジェクト内に空フォルダを作成する。"""
    full_path = resolve_project_path(request.path)
    rel_path = os.path.relpath(full_path, ROOT_DIR)
    if rel_path == "." or is_hidden_or_excluded(rel_path):
        raise HTTPException(status_code=403, detail="Cannot create this directory")
    if os.path.exists(full_path):
        raise HTTPException(status_code=409, detail="Directory already exists")
    os.makedirs(full_path)
    return {"status": "success", "path": rel_path}

@app.delete("/api/files/{file_path:path}")
def delete_file(file_path: str):
    """指定ファイルを削除する。"""
    full_path = resolve_project_path(file_path)
    rel_path = os.path.relpath(full_path, ROOT_DIR)
    filename = os.path.basename(full_path)

    if filename in EXCLUDED_FILES or is_hidden_or_excluded(rel_path):
        raise HTTPException(status_code=403, detail="Cannot delete this file")
    if not os.path.exists(full_path):
        raise HTTPException(status_code=404, detail="File not found")
    if os.path.isdir(full_path):
        raise HTTPException(status_code=400, detail="Directory deletion is not supported")

    os.remove(full_path)
    return {"status": "success"}

@app.delete("/api/directories/{directory_path:path}")
def delete_directory(directory_path: str):
    """指定フォルダとその内容を削除する。"""
    full_path = resolve_project_path(directory_path)
    rel_path = os.path.relpath(full_path, ROOT_DIR)
    if rel_path == "." or is_hidden_or_excluded(rel_path):
        raise HTTPException(status_code=403, detail="Cannot delete this directory")
    if not os.path.exists(full_path):
        raise HTTPException(status_code=404, detail="Directory not found")
    if not os.path.isdir(full_path):
        raise HTTPException(status_code=400, detail="Not a directory")
    shutil.rmtree(full_path)
    return {"status": "success"}

@app.post("/api/rename-file")
def rename_file(request: RenameFileRequest):
    """ファイルをリネームする。"""
    old_full_path = resolve_project_path(request.old_path)
    new_full_path = resolve_project_path(request.new_path)
    old_rel_path = os.path.relpath(old_full_path, ROOT_DIR)
    new_rel_path = os.path.relpath(new_full_path, ROOT_DIR)
    old_filename = os.path.basename(old_full_path)
    new_filename = os.path.basename(new_full_path)

    if old_filename in EXCLUDED_FILES or new_filename in EXCLUDED_FILES:
        raise HTTPException(status_code=403, detail="Cannot rename this file")
    if is_hidden_or_excluded(old_rel_path) or is_hidden_or_excluded(new_rel_path):
        raise HTTPException(status_code=403, detail="Cannot rename this file")
    if not os.path.exists(old_full_path):
        raise HTTPException(status_code=404, detail="File not found")
    if os.path.isdir(old_full_path):
        raise HTTPException(status_code=400, detail="Directory rename is not supported")
    if os.path.exists(new_full_path):
        raise HTTPException(status_code=409, detail="Destination already exists")

    os.makedirs(os.path.dirname(new_full_path), exist_ok=True)
    os.replace(old_full_path, new_full_path)
    return {"status": "success", "path": new_rel_path}

@app.get("/api/raw/{file_path:path}")
def raw_file(file_path: str):
    """画像などをそのまま配信する。"""
    full_path = resolve_project_path(file_path)
    if not os.path.exists(full_path) or os.path.isdir(full_path):
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(full_path)

@app.post("/api/upload")
async def upload_file(file: UploadFile = File(...), directory: str = Form(".")):
    """Upload a file to the specified directory."""
    try:
        filename = os.path.basename(file.filename or "").replace(" ", "_")

        if not filename or filename.startswith(".") or ".." in filename:
             raise HTTPException(status_code=400, detail="Invalid filename")

        if filename in EXCLUDED_FILES:
             raise HTTPException(status_code=403, detail="Cannot overwrite system files")

        target_dir = "." if directory in ("", ".") else directory
        target_dir_path = resolve_project_path(target_dir)
        os.makedirs(target_dir_path, exist_ok=True)

        full_path = os.path.join(target_dir_path, filename)
        with open(full_path, "wb") as buffer:
            shutil.copyfileobj(file.file, buffer)

        rel_path = os.path.relpath(full_path, ROOT_DIR)
        return {"status": "success", "filename": filename, "path": rel_path}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

class CompileRequest(BaseModel):
    filename: str = "main.tex"
    source_filename: str | None = None
    line: int = 1


class GitConfigRequest(BaseModel):
    name: str = ""
    email: str = ""

def read_text_file(path: str) -> str:
    """LaTeX の出力ファイルを文字化けで失敗せずに読み込む。"""
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        return f.read()

def git_command(*args: str) -> list[str]:
    """Bind mount の所有者が異なるコンテナ内でも、この作業ツリーだけを許可する。"""
    return ["git", "-c", f"safe.directory={ROOT_DIR}", *args]



# pLaTeX2e 専用クラス（lualatex では組版できず uplatex+dvipdfmx が必要なもの）。
# 該当する \documentclass を検出したら platex 用の latexmkrc に切り替える。
PLATEX_CLASS_RE = re.compile(
    r"\\documentclass(?:\[[^\]]*\])?\s*\{\s*"
    r"(jrsj|jsarticle|jsbook|jsreport|jarticle|jbook|jreport|"
    r"tarticle|tbook|treport|jspf|ujarticle|ujbook|ujreport)\s*\}"
)


def select_latexmkrc(tex_full_path: str) -> str:
    """対象 .tex の documentclass を見て使用する latexmkrc を決める。"""
    platex_rc = os.path.abspath(".latexmkrc.platex")
    default_rc = os.path.abspath(".latexmkrc")
    try:
        with open(tex_full_path, "r", encoding="utf-8", errors="ignore") as f:
            head = f.read(8192)
    except Exception:
        head = ""
    if os.path.exists(platex_rc) and PLATEX_CLASS_RE.search(head):
        return platex_rc
    return default_rc


@app.post("/api/compile")
def compile_latex(request: CompileRequest = Body(...)):
    """Compile specific tex file using latexmk."""
    target_file = request.filename
    if not target_file.endswith('.tex'):
        raise HTTPException(status_code=400, detail="Only .tex files can be compiled")
    target_full_path = resolve_project_path(target_file)

    try:
        # -cd により対象 .tex のディレクトリ基準で画像や \input を解決する。
        # documentclass に応じて lualatex / uplatex の設定を切り替える。
        latexmkrc_path = select_latexmkrc(target_full_path)
        cmd = ["latexmk", "-pdfdvi", "-synctex=1", "-cd", "-g", "-f", "-interaction=nonstopmode"]
        if os.path.exists(latexmkrc_path):
            cmd.extend(["-r", latexmkrc_path])
        cmd.append(target_file)

        result = subprocess.run(cmd, check=True, capture_output=True)

        pdf_path = target_file.rsplit('.', 1)[0] + '.pdf'
        log_path = target_file.rsplit('.', 1)[0] + '.log'
        log_full_path = resolve_project_path(log_path)

        page = 1
        if request.line > 0:
            target_dir = os.path.dirname(target_full_path) or ROOT_DIR
            source_file = request.source_filename or target_file
            source_full_path = resolve_project_path(source_file)
            source_from_target = os.path.relpath(source_full_path, target_dir)
            pdf_basename = os.path.basename(target_file).rsplit('.', 1)[0] + '.pdf'
            try:
                synctex_cmd = [
                    "synctex", "view",
                    "-i", f"{request.line}:1:{source_from_target}",
                    "-o", pdf_basename,
                ]
                synctex_result = subprocess.run(
                    synctex_cmd, cwd=target_dir, capture_output=True, text=True
                )
                match = re.search(r'^Page:(\d+)', synctex_result.stdout, re.MULTILINE)
                if match:
                    page = int(match.group(1))
            except Exception:
                pass

        return {
            "status": "success", 
            "pdf_path": pdf_path,
            "page": page
        }
    except subprocess.CalledProcessError as e:
        logs = (e.stdout + b"\n" + e.stderr).decode('utf-8', errors='replace')
        log_path = target_file.rsplit('.', 1)[0] + '.log'
        log_full_path = resolve_project_path(log_path)
        if os.path.exists(log_full_path):
            logs = read_text_file(log_full_path)
        return {"status": "error", "logs": logs}

@app.get("/api/log")
def get_compile_log(filename: str):
    """指定した .tex に対応する latexmk の .log を返す。"""
    if not filename.endswith(".tex"):
        raise HTTPException(status_code=400, detail="Only .tex files are supported")
    log_path = filename.rsplit(".", 1)[0] + ".log"
    log_full_path = resolve_project_path(log_path)
    if not os.path.isfile(log_full_path):
        raise HTTPException(status_code=404, detail="Log file not found")
    return {"path": log_path, "content": read_text_file(log_full_path)}

@app.get("/api/git/config")
def get_git_config():
    """Get current git user configuration."""
    name, email = "", ""
    try:
        r_name = subprocess.run(
            git_command("config", "user.name"),
            capture_output=True, text=True, cwd=ROOT_DIR
        )
        name = r_name.stdout.strip()
        r_email = subprocess.run(
            git_command("config", "user.email"),
            capture_output=True, text=True, cwd=ROOT_DIR
        )
        email = r_email.stdout.strip()
    except Exception:
        pass
    is_repository = subprocess.run(
        git_command("rev-parse", "--is-inside-work-tree"),
        capture_output=True, text=True, cwd=ROOT_DIR
    ).returncode == 0
    return {"name": name, "email": email, "is_repository": is_repository}

@app.post("/api/git/config")
def set_git_config(req: GitConfigRequest):
    """Set git user configuration."""
    name = req.name.strip()
    email = req.email.strip()
    if not name:
        raise HTTPException(status_code=400, detail="User name is required")
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise HTTPException(status_code=400, detail="Valid email address is required")
    try:
        repository_check = subprocess.run(
            git_command("rev-parse", "--is-inside-work-tree"),
            capture_output=True, cwd=ROOT_DIR
        )
        if repository_check.returncode != 0:
            subprocess.run(git_command("init"), check=True, cwd=ROOT_DIR)
        subprocess.run(git_command("config", "user.name", name), check=True, cwd=ROOT_DIR)
        subprocess.run(git_command("config", "user.email", email), check=True, cwd=ROOT_DIR)
        return {"status": "success"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))



@app.get("/api/citations")
def get_citations():
    """Extract citations from all .bib files in the project."""
    citations = []
    for root, dirs, filenames in os.walk(ROOT_DIR):
        dirs[:] = [d for d in dirs if d not in EXCLUDED_DIRS and not d.startswith(".")]
        rel_root = os.path.relpath(root, ROOT_DIR)
        if any(x in rel_root for x in ['template', 'Paper_template']):
            continue
        for filename in filenames:
            if filename.endswith(".bib"):
                bib_path = os.path.join(root, filename)
                try:
                    with open(bib_path, 'r', encoding='utf-8') as f:
                        content = f.read()
                        entries = re.finditer(r'@(\w+)\s*\{\s*([^,]+),', content)
                        for match in entries:
                            entry_type = match.group(1).lower()
                            key = match.group(2).strip()
                            
                            entry_content = content[match.end():]
                            title_match = re.search(r'title\s*=\s*[\{\"](.+?)[\}\"]', entry_content, re.IGNORECASE | re.DOTALL)
                            author_match = re.search(r'author\s*=\s*[\{\"](.+?)[\}\"]', entry_content, re.IGNORECASE | re.DOTALL)
                            year_match = re.search(r'year\s*=\s*[\{\"]?(\d{4})[\}\"]?', entry_content, re.IGNORECASE | re.DOTALL)
                            
                            citations.append({
                                "key": key,
                                "type": entry_type,
                                "title": title_match.group(1).strip() if title_match else "No Title",
                                "author": author_match.group(1).strip() if author_match else "Unknown Author",
                                "year": year_match.group(1).strip() if year_match else "",
                                "file": os.path.relpath(bib_path, ROOT_DIR)
                            })
                except Exception as e:
                    print(f"Error parsing {bib_path}: {e}")
    return citations

@app.get("/pdf")
def get_pdf(file: str = "main.pdf"):
    """Serve the generated PDF."""
    if not file.endswith('.pdf'):
        raise HTTPException(status_code=400, detail="Not a PDF file")

    full_path = resolve_project_path(file)
    if os.path.exists(full_path):
        return FileResponse(full_path, media_type='application/pdf')
    raise HTTPException(status_code=404, detail="PDF not found")
