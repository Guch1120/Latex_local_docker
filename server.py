import os
import gzip
import signal
import shlex
import uuid
import subprocess
import tempfile
import io
import tarfile
import threading
import json
import time
import socket
import select
from fastapi import FastAPI, HTTPException, Body, UploadFile, File, Form, Request
import re
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, HTMLResponse, StreamingResponse
from pydantic import BaseModel, Field
import shutil

app = FastAPI()

# static ディレクトリの HTML/CSS/JS を配信する。
app.mount("/static", StaticFiles(directory="static"), name="static")

ROOT_DIR = os.path.abspath(".")
EXCLUDED_DIRS = {"static", "__pycache__", ".git"}
EXCLUDED_FILES = {"server.py", "Dockerfile", "docker-compose.yml"}
def get_static_cache_buster() -> str:
    """static 配下の主要アセットの更新時刻からキャッシュバスターを動的生成する。"""
    mtimes = []
    for rel in ("static/script.js", "static/style.css", "static/index.html"):
        try:
            mtimes.append(int(os.stat(os.path.join(ROOT_DIR, rel)).st_mtime))
        except OSError:
            pass
    return str(max(mtimes)) if mtimes else str(int(time.time()))


def _detect_host_owner() -> tuple[int, int] | None:
    """バインドマウントされた作業ディレクトリのホスト側所有者 (uid, gid) を取得する。
    Windows Docker Desktop 等で ROOT_DIR が root(0:0) 所有の場合は None を返す。
    """
    if not hasattr(os, "lchown"):
        return None
    try:
        st = os.stat(ROOT_DIR)
        if st.st_uid != 0 or st.st_gid != 0:
            return (st.st_uid, st.st_gid)
    except OSError:
        pass
    return None


HOST_OWNER = _detect_host_owner()


def sync_owner(path: str, include_parents: bool = False) -> None:
    """コンテナ内(root)が作成・更新したファイル/ディレクトリの所有者をホスト側ユーザーへ揃える。"""
    if HOST_OWNER is None or not path:
        return
    uid, gid = HOST_OWNER
    abs_path = os.path.abspath(path)
    targets = [abs_path]
    if include_parents:
        cur = os.path.dirname(abs_path)
        while cur and cur != ROOT_DIR:
            try:
                if os.path.commonpath([ROOT_DIR, cur]) != ROOT_DIR:
                    break
            except ValueError:
                break
            targets.append(cur)
            cur = os.path.dirname(cur)
    for target in targets:
        try:
            st = os.lstat(target)
            if st.st_uid == 0 or st.st_gid == 0:
                os.lchown(target, uid, gid)
        except OSError:
            pass


def sync_root_owned_in_dir(directory: str, recursive: bool = False) -> None:
    """指定ディレクトリ内の root 所有ファイル・ディレクトリをホスト側ユーザー所有に揃える。"""
    if HOST_OWNER is None or not directory or not os.path.isdir(directory):
        return
    uid, gid = HOST_OWNER
    sync_owner(directory)
    if not recursive:
        try:
            with os.scandir(directory) as entries:
                for entry in entries:
                    try:
                        st = entry.stat(follow_symlinks=False)
                        if st.st_uid == 0 or st.st_gid == 0:
                            os.lchown(entry.path, uid, gid)
                    except OSError:
                        pass
        except OSError:
            pass
        return

    for root, dirs, files in os.walk(directory):
        if os.path.abspath(root) == ROOT_DIR and ".git" in dirs:
            dirs.remove(".git")
        for name in dirs:
            target = os.path.join(root, name)
            try:
                st = os.lstat(target)
                if st.st_uid == 0 or st.st_gid == 0:
                    os.lchown(target, uid, gid)
            except OSError:
                pass
        for name in files:
            target = os.path.join(root, name)
            try:
                st = os.lstat(target)
                if st.st_uid == 0 or st.st_gid == 0:
                    os.lchown(target, uid, gid)
            except OSError:
                pass


if HOST_OWNER is not None:
    threading.Thread(
        target=sync_root_owned_in_dir,
        args=(ROOT_DIR, True),
        daemon=True,
    ).start()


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
    with open("static/index.html", "r", encoding="utf-8") as f:
        html = f.read().replace("__STATIC_CACHE_BUSTER__", get_static_cache_buster())
    return HTMLResponse(html, headers={"Cache-Control": "no-cache, no-store, must-revalidate"})


@app.get("/manifest.json")
def read_manifest():
    return FileResponse("static/manifest.json", media_type="application/manifest+json")


@app.get("/sw.js")
def read_service_worker():
    return FileResponse(
        "static/sw.js",
        media_type="application/javascript",
        headers={"Service-Worker-Allowed": "/"},
    )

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
        sync_owner(full_path)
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
    sync_owner(full_path, include_parents=True)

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
    sync_owner(full_path, include_parents=True)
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
    sync_owner(new_full_path, include_parents=True)
    return {"status": "success", "path": new_rel_path}

@app.get("/api/raw/{file_path:path}")
def raw_file(file_path: str):
    """画像などをそのまま配信する。"""
    full_path = resolve_project_path(file_path)
    if not os.path.exists(full_path) or os.path.isdir(full_path):
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(full_path)

def convert_svg_to_pdf(svg_full_path: str) -> str:
    """SVG を画素崩れしないベクター PDF へ変換し、生成された PDF の絶対パスを返す。"""
    converter = shutil.which("rsvg-convert")
    if converter is None:
        raise HTTPException(
            status_code=503,
            detail="SVG変換ツール (rsvg-convert) が未導入です。./start.sh（または start.bat）で再ビルドしてください。"
        )
    if not os.path.isfile(svg_full_path):
        raise HTTPException(status_code=404, detail="SVG file not found")
    pdf_full_path = svg_full_path.rsplit(".", 1)[0] + ".pdf"
    result = subprocess.run(
        [converter, "-f", "pdf", "-o", pdf_full_path, svg_full_path],
        capture_output=True,
        text=True,
        timeout=30,
    )
    if result.returncode != 0 or not os.path.isfile(pdf_full_path):
        detail = (result.stderr or result.stdout or "SVGからPDFへの変換に失敗しました。").strip()
        raise HTTPException(status_code=500, detail=detail)
    sync_owner(pdf_full_path, include_parents=True)
    return pdf_full_path


class ConvertSvgRequest(BaseModel):
    path: str


@app.post("/api/convert-svg")
def api_convert_svg(request: ConvertSvgRequest):
    """既存の SVG ファイルを LaTeX 挿入用のベクター PDF へ変換する。"""
    svg_full_path = resolve_project_path(request.path)
    if not svg_full_path.lower().endswith(".svg"):
        raise HTTPException(status_code=400, detail="Only .svg files are supported")
    pdf_full_path = convert_svg_to_pdf(svg_full_path)
    return {
        "status": "success",
        "svg_path": os.path.relpath(svg_full_path, ROOT_DIR).replace(os.sep, "/"),
        "pdf_path": os.path.relpath(pdf_full_path, ROOT_DIR).replace(os.sep, "/"),
    }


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
        sync_owner(full_path, include_parents=True)

        rel_path = os.path.relpath(full_path, ROOT_DIR).replace(os.sep, "/")
        latex_path = rel_path
        converted_from_svg = False
        svg_warning = ""
        if filename.lower().endswith(".svg"):
            try:
                pdf_full_path = convert_svg_to_pdf(full_path)
                latex_path = os.path.relpath(pdf_full_path, ROOT_DIR).replace(os.sep, "/")
                converted_from_svg = True
            except HTTPException as svg_err:
                svg_warning = str(svg_err.detail)

        return {
            "status": "success",
            "filename": filename,
            "path": rel_path,
            "latex_path": latex_path,
            "converted_from_svg": converted_from_svg,
            "svg_warning": svg_warning,
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

class CompileRequest(BaseModel):
    filename: str = "main.tex"
    source_filename: str | None = None
    line: int = 1
    force: bool = False
    timeout: int | None = None


class GitConfigRequest(BaseModel):
    name: str = ""
    email: str = ""
    remote_url: str = ""
    repository_path: str = ""


class GitRepositoryRequest(BaseModel):
    repository_path: str = "documents"


class GitPathsRequest(BaseModel):
    paths: list[str] = Field(default_factory=list)


class GitCommitRequest(BaseModel):
    message: str = ""


class CodexChatRequest(BaseModel):
    message: str
    current_file: str | None = None
    cursor_line: int | None = None


def read_text_file(path: str) -> str:
    """LaTeX の出力ファイルを文字化けで失敗せずに読み込む。"""
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        return f.read()

DOCUMENTS_DIR = os.path.join(ROOT_DIR, "documents")
os.makedirs(DOCUMENTS_DIR, exist_ok=True)
sync_owner(DOCUMENTS_DIR)
SSH_DIR = os.path.expanduser("~/.ssh")
SSH_PRIVATE_KEY = os.path.join(SSH_DIR, "id_ed25519")
SSH_PUBLIC_KEY = f"{SSH_PRIVATE_KEY}.pub"
TOOL_UPSTREAM_URL = "https://github.com/Guch1120/Latex_local_docker.git"
TOOL_UPDATE_DATA_DIR = "/var/lib/latex-editor"
TOOL_UPDATE_GIT_DIR = os.path.join(TOOL_UPDATE_DATA_DIR, "upstream.git")
TOOL_UPDATE_APPLIED_COMMIT_FILE = os.path.join(TOOL_UPDATE_DATA_DIR, "applied_commit")
GIT_TARGET_DIR_FILE = os.path.join(TOOL_UPDATE_DATA_DIR, "git_target_dir")
PRINTER_PRESETS_FILE = os.path.join(TOOL_UPDATE_DATA_DIR, "printer_presets.json")
GIT_DISALLOWED_TOP_DIRS = {"static", "__pycache__", ".git", "readme_images", "templates"}
TOOL_UPDATE_FILES = {
    ".dockerignore",
    ".latexmkrc",
    ".latexmkrc.platex",
    "Dockerfile",
    "HowToUse.md",
    "README.md",
    "create_shortcut.bat",
    "docker-compose.yml",
    "server.py",
    "start.bat",
    "stop.bat",
    "start.sh",
    "stop.sh"
}
DOCKER_REBUILD_FILES = {
    ".dockerignore",
    "Dockerfile",
    "docker-compose.yml"
}
TOOL_UPDATE_DIRECTORIES = ("readme_images/", "static/", "templates/")
CODEX_TIMEOUT_SECONDS = 240
codex_lock = threading.Lock()
codex_login_lock = threading.Lock()
codex_login_state = {
    "process": None,
    "lines": [],
    "url": "",
    "status": "idle"
}
codex_login_relay_started = False


def normalize_git_repo_relpath(rel_path: str) -> str:
    """Git管理対象ディレクトリをプロジェクト配下の安全な相対パスへ正規化する。"""
    raw = (rel_path or "").strip().replace("\\", "/").strip("/")
    if not raw or raw == ".":
        raise HTTPException(
            status_code=400,
            detail="ツール本体ルートは選択できません。documents や論文用サブフォルダを指定してください。"
        )
    full_path = resolve_project_path(raw)
    normalized = os.path.relpath(full_path, ROOT_DIR).replace(os.sep, "/")
    top_dir = normalized.split("/", 1)[0]
    if normalized in ("", ".") or top_dir in GIT_DISALLOWED_TOP_DIRS or top_dir.startswith("."):
        raise HTTPException(
            status_code=400,
            detail=f"システムフォルダ ({top_dir}) はGit対象に指定できません。"
        )
    return normalized


def get_git_repo_relpath() -> str:
    """保存済みのGit対象ディレクトリ相対パスを返す（既定: documents）。"""
    try:
        with open(GIT_TARGET_DIR_FILE, "r", encoding="utf-8") as f:
            saved = f.read().strip()
        if saved:
            return normalize_git_repo_relpath(saved)
    except (FileNotFoundError, HTTPException, OSError):
        pass
    return "documents"


def set_git_repo_relpath(rel_path: str) -> str:
    """Git対象ディレクトリを検証して永続領域へ保存する。"""
    normalized = normalize_git_repo_relpath(rel_path)
    os.makedirs(TOOL_UPDATE_DATA_DIR, exist_ok=True)
    with open(GIT_TARGET_DIR_FILE, "w", encoding="utf-8") as f:
        f.write(normalized + "\n")
    return normalized


def get_git_repo_dir() -> str:
    """現在のGit対象ディレクトリの絶対パスを返す。"""
    return resolve_project_path(get_git_repo_relpath())


def list_git_candidate_directories() -> list[dict]:
    """Git対象として選択可能なディレクトリ一覧（.gitの有無付き）を返す。"""
    candidates: dict[str, bool] = {}
    current_rel = get_git_repo_relpath()
    candidates["documents"] = os.path.isdir(os.path.join(DOCUMENTS_DIR, ".git"))
    candidates[current_rel] = os.path.isdir(os.path.join(resolve_project_path(current_rel), ".git"))
    try:
        with os.scandir(ROOT_DIR) as entries:
            for entry in entries:
                if not entry.is_dir():
                    continue
                name = entry.name
                if name in GIT_DISALLOWED_TOP_DIRS or name.startswith("."):
                    continue
                candidates[name] = os.path.isdir(os.path.join(entry.path, ".git"))
    except OSError:
        pass
    return [
        {"path": path, "is_git": is_git}
        for path, is_git in sorted(candidates.items(), key=lambda item: (not item[1], item[0]))
    ]


def git_command(*args: str, repo_dir: str | None = None) -> list[str]:
    """Bind mount の所有者が異なるコンテナ内でも文書リポジトリを許可する。"""
    target_dir = repo_dir or get_git_repo_dir()
    return ["git", "-c", f"safe.directory={target_dir}", *args]


def ensure_git_available() -> None:
    """Gitが利用できない場合に、利用者へ分かるエラーを返す。"""
    if shutil.which("git") is None:
        raise HTTPException(
            status_code=503,
            detail="Gitがコンテナにインストールされていません。Dockerイメージを再ビルドしてください。"
        )


def run_git(
    *args: str,
    check: bool = False,
    env: dict[str, str] | None = None,
    timeout: int = 30,
    repo_dir: str | None = None
) -> subprocess.CompletedProcess:
    """選択中のGit対象ディレクトリでGitコマンドを実行する。"""
    target_dir = repo_dir or get_git_repo_dir()
    try:
        return subprocess.run(
            git_command(*args, repo_dir=target_dir),
            cwd=target_dir,
            capture_output=True,
            text=True,
            check=check,
            env=env,
            timeout=timeout
        )
    finally:
        if args and args[0] in {"init", "config", "remote", "add", "reset", "commit", "pull", "checkout", "merge"}:
            sync_root_owned_in_dir(target_dir, recursive=True)


def is_documents_repository(repo_dir: str | None = None) -> bool:
    """選択中の対象ディレクトリ自体がGit管理のルートであることを確認する。"""
    target_dir = repo_dir or get_git_repo_dir()
    if not os.path.isdir(target_dir):
        return False
    result = run_git("rev-parse", "--show-toplevel", repo_dir=target_dir)
    return (
        result.returncode == 0
        and os.path.realpath(result.stdout.strip()) == os.path.realpath(target_dir)
    )


def require_documents_repository() -> None:
    """文書Gitリポジトリが未設定なら操作を拒否する。"""
    ensure_git_available()
    if not is_documents_repository():
        raise HTTPException(status_code=409, detail="先にGit初期設定を保存してください。")


def git_log_text(result: subprocess.CompletedProcess, fallback: str) -> str:
    """Gitの標準出力と標準エラーをコピー可能なログへまとめる。"""
    parts = [part.strip() for part in (result.stdout, result.stderr) if part and part.strip()]
    return "\n".join(parts) or fallback


def validate_git_paths(paths: list[str]) -> list[str]:
    """ステージ対象を選択中リポジトリ内の相対パスだけに制限する。"""
    repo_dir = get_git_repo_dir()
    normalized_paths = []
    for path in paths:
        normalized = os.path.normpath(path.strip())
        if (
            not normalized
            or normalized == "."
            or os.path.isabs(normalized)
            or normalized == ".."
            or normalized.startswith(f"..{os.sep}")
        ):
            raise HTTPException(status_code=400, detail=f"Invalid Git path: {path}")
        full_path = os.path.realpath(os.path.join(repo_dir, normalized))
        if os.path.commonpath([os.path.realpath(repo_dir), full_path]) != os.path.realpath(repo_dir):
            raise HTTPException(status_code=400, detail=f"Invalid Git path: {path}")
        normalized_paths.append(normalized.replace(os.sep, "/"))
    if not normalized_paths:
        raise HTTPException(status_code=400, detail="ファイルを1つ以上選択してください。")
    return list(dict.fromkeys(normalized_paths))


def parse_git_status(output: str) -> list[dict]:
    """porcelain v2のNUL区切り出力をGUI用の変更一覧へ変換する。"""
    records = output.split("\0")
    changes = []
    index = 0
    while index < len(records):
        record = records[index]
        index += 1
        if not record:
            continue
        if record.startswith("1 "):
            parts = record.split(" ", 8)
            if len(parts) == 9:
                xy, path = parts[1], parts[8]
                changes.append({
                    "path": path,
                    "original_path": None,
                    "index_status": xy[0],
                    "worktree_status": xy[1],
                    "staged": xy[0] != ".",
                    "unstaged": xy[1] != "."
                })
        elif record.startswith("2 "):
            parts = record.split(" ", 9)
            original_path = records[index] if index < len(records) else ""
            index += 1
            if len(parts) == 10:
                xy, path = parts[1], parts[9]
                changes.append({
                    "path": path,
                    "original_path": original_path,
                    "index_status": xy[0],
                    "worktree_status": xy[1],
                    "staged": xy[0] != ".",
                    "unstaged": xy[1] != "."
                })
        elif record.startswith("? "):
            changes.append({
                "path": record[2:],
                "original_path": None,
                "index_status": "?",
                "worktree_status": "?",
                "staged": False,
                "unstaged": True
            })
    return changes


def get_git_status_payload() -> dict:
    """現在の変更、ブランチ、直前コミット、push状態を返す。"""
    require_documents_repository()
    status_result = run_git("status", "--porcelain=v2", "-z", "--untracked-files=all")
    if status_result.returncode != 0:
        raise HTTPException(status_code=500, detail=git_log_text(status_result, "Git status failed"))
    branch_result = run_git("symbolic-ref", "--quiet", "--short", "HEAD")
    branch = branch_result.stdout.strip() if branch_result.returncode == 0 else ""
    commit_result = run_git("log", "-1", "--pretty=format:%h %s")
    last_commit = commit_result.stdout.strip() if commit_result.returncode == 0 else ""
    upstream_result = run_git(
        "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"
    )
    upstream = upstream_result.stdout.strip() if upstream_result.returncode == 0 else ""
    ahead = 0
    if upstream:
        ahead_result = run_git("rev-list", "--count", f"{upstream}..HEAD")
        if ahead_result.returncode == 0 and ahead_result.stdout.strip().isdigit():
            ahead = int(ahead_result.stdout.strip())
    elif last_commit:
        count_result = run_git("rev-list", "--count", "HEAD")
        if count_result.returncode == 0 and count_result.stdout.strip().isdigit():
            ahead = int(count_result.stdout.strip())
    remote_result = run_git("remote", "get-url", "origin")
    return {
        "changes": parse_git_status(status_result.stdout),
        "branch": branch,
        "last_commit": last_commit,
        "upstream": upstream,
        "ahead": ahead,
        "remote_url": remote_result.stdout.strip() if remote_result.returncode == 0 else ""
    }


def format_unstage_log(result: subprocess.CompletedProcess, count: int) -> str:
    """git rm --cachedの表示を、実ファイル削除と誤解しない文脈付きで返す。"""
    raw_log = git_log_text(result, "Gitから追加の出力はありません。")
    return (
        f"安全な操作: {count}件をステージング対象から外しました。\n"
        "作業フォルダ内のファイルは削除していません。\n\n"
        "--- Gitの原文（インデックス操作） ---\n"
        f"{raw_log}"
    )


def format_stage_log(
    result: subprocess.CompletedProcess,
    paths: list[str],
    deleted_paths: list[str]
) -> str:
    """通常ステージと実ファイル削除のステージを明確に区別する。"""
    raw_log = git_log_text(result, "Gitから追加の出力はありません。")
    if deleted_paths:
        summary = (
            "注意: 実際に削除済みのファイルをステージしました。\n"
            f"削除対象: {', '.join(deleted_paths)}"
        )
    else:
        summary = f"安全な操作: {len(paths)}件の変更をステージング対象へ追加しました。"
    return f"{summary}\n\n--- Gitの原文 ---\n{raw_log}"


def ensure_ssh_directory() -> None:
    """永続SSHディレクトリを安全な権限で用意する。"""
    os.makedirs(SSH_DIR, mode=0o700, exist_ok=True)
    os.chmod(SSH_DIR, 0o700)


def get_ssh_status_payload() -> dict:
    """SSH鍵の有無と公開鍵だけを返す。秘密鍵は返さない。"""
    public_key = ""
    if os.path.isfile(SSH_PUBLIC_KEY):
        public_key = read_text_file(SSH_PUBLIC_KEY).strip()
    return {
        "configured": bool(public_key and os.path.isfile(SSH_PRIVATE_KEY)),
        "public_key": public_key,
        "key_path": "~/.ssh/id_ed25519",
        "instructions": (
            "1. 「SSH鍵を生成」を押します。\n"
            "2. 表示された公開鍵をコピーします。\n"
            "3. GitHubの Settings > SSH and GPG keys > New SSH key を開きます。\n"
            "4. Key欄へ公開鍵を貼り付けて Add SSH key を押します。\n"
            "5. GitHubリポジトリURLを git@github.com:USER/REPOSITORY.git に変更します。\n"
            "6. 「GitHub SSH接続を確認」を押します。\n\n"
            "内部で使用する確認用コマンド:\n"
            "ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519 -N \"\"\n"
            "cat ~/.ssh/id_ed25519.pub\n"
            "ssh -T git@github.com"
        )
    }


def get_visible_project_files() -> list[str]:
    """Codexへ渡すため、GUIで扱う表示可能なファイル一覧を返す。"""
    files = []
    for root, dirs, filenames in os.walk(ROOT_DIR):
        dirs[:] = [d for d in dirs if d not in EXCLUDED_DIRS and not d.startswith(".")]
        for filename in filenames:
            rel_path = os.path.relpath(os.path.join(root, filename), ROOT_DIR)
            if filename in EXCLUDED_FILES or is_hidden_or_excluded(rel_path):
                continue
            files.append(rel_path.replace(os.sep, "/"))
    return sorted(files)


def build_codex_prompt(request: CodexChatRequest) -> str:
    """GUIからの短い指示に、現在位置と編集方針を補ってCodexへ渡す。"""
    visible_files = get_visible_project_files()
    file_list = "\n".join(f"- {path}" for path in visible_files[:250])
    if len(visible_files) > 250:
        file_list += f"\n- ... and {len(visible_files) - 250} more files"

    current_file = request.current_file or "(none)"
    cursor_line = request.cursor_line or 1
    return f"""You are editing a local Web LaTeX Editor project for the user.

User instruction:
{request.message.strip()}

Context:
- Project root: {ROOT_DIR}
- Current file in the GUI: {current_file}
- Cursor line in the GUI: {cursor_line}
- Visible project files:
{file_list or "- (no visible files)"}

Behavior:
- Make the requested file edits directly when the request is clear.
- Prefer editing the user's LaTeX, BibTeX, Markdown, image references, or document files.
- Do not edit tool implementation files such as server.py, static/, Dockerfile, or README.md unless the user explicitly asks to change the editor itself.
- Keep changes focused and avoid unrelated formatting churn.
- If the request is ambiguous or cannot be completed, explain the blocker instead of guessing dangerously.
- Reply in Japanese unless the user asks for another language.
"""


ANSI_ESCAPE_RE = re.compile(r"\x1b\[[0-9;]*m")
CODEX_LOGIN_URL_RE = re.compile(r"https://auth\.openai\.com/oauth/authorize\?\S+")


def strip_ansi(text: str) -> str:
    """Codex CLIの色付き出力をGUI表示しやすい文字列へ戻す。"""
    return ANSI_ESCAPE_RE.sub("", text)


def require_codex_available() -> str:
    codex_path = shutil.which("codex")
    if codex_path is None:
        raise HTTPException(
            status_code=503,
            detail=(
                "コンテナ内でcodexコマンドが見つかりません。"
                "Dockerイメージを再ビルドしてください。"
            )
        )
    return codex_path


def get_codex_login_status() -> dict:
    """Codex CLIのログイン状態と、進行中の通常ログイン情報を返す。"""
    codex_path = require_codex_available()
    result = subprocess.run(
        [codex_path, "login", "status"],
        cwd=ROOT_DIR,
        capture_output=True,
        text=True,
        timeout=15
    )
    output = strip_ansi("\n".join(part.strip() for part in (result.stdout, result.stderr) if part and part.strip()))
    with codex_login_lock:
        process = codex_login_state.get("process")
        if process is not None and process.poll() is None:
            login_status = "pending"
        elif codex_login_state.get("status") == "pending":
            login_status = "finished"
        else:
            login_status = codex_login_state.get("status", "idle")
        return {
            "logged_in": result.returncode == 0,
            "status_text": output or ("Logged in" if result.returncode == 0 else "Not logged in"),
            "login_status": login_status,
            "login_url": codex_login_state.get("url", ""),
            "login_output": "\n".join(codex_login_state.get("lines", [])[-20:])
        }


def read_codex_login_output(process: subprocess.Popen) -> None:
    """codex login の出力を保存し、ブラウザログインURLを抽出する。"""
    assert process.stdout is not None
    for raw_line in process.stdout:
        line = strip_ansi(raw_line.rstrip())
        with codex_login_lock:
            codex_login_state["lines"].append(line)
            url_match = CODEX_LOGIN_URL_RE.search(line)
            if url_match:
                codex_login_state["url"] = url_match.group(0)
    process.wait()
    with codex_login_lock:
        if codex_login_state.get("process") is process:
            codex_login_state["status"] = "complete" if process.returncode == 0 else "ended"


def proxy_socket(client: socket.socket) -> None:
    """ホストlocalhost:1455から来たOAuth callbackをCodex CLIのローカルサーバーへ中継する。"""
    upstream = None
    try:
        upstream = socket.create_connection(("127.0.0.1", 1455), timeout=10)
        sockets = [client, upstream]
        while True:
            readable, _, _ = select.select(sockets, [], [], 30)
            if not readable:
                break
            for sock in readable:
                data = sock.recv(65536)
                if not data:
                    return
                target = upstream if sock is client else client
                target.sendall(data)
    except OSError:
        try:
            client.sendall(
                b"HTTP/1.1 503 Service Unavailable\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n"
                b"Codex login server is not ready. Please retry Login from the editor."
            )
        except OSError:
            pass
    finally:
        client.close()
        if upstream is not None:
            upstream.close()


def run_codex_login_relay() -> None:
    """Docker公開用の0.0.0.0:1456で待ち受け、Codex CLIの127.0.0.1:1455へ転送する。"""
    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind(("0.0.0.0", 1456))
    server.listen(20)
    while True:
        client, _ = server.accept()
        threading.Thread(target=proxy_socket, args=(client,), daemon=True).start()


def ensure_codex_login_relay() -> None:
    """通常ログインのlocalhost callbackをDocker越しに通すリレーを一度だけ起動する。"""
    global codex_login_relay_started
    if codex_login_relay_started:
        return
    codex_login_relay_started = True
    threading.Thread(target=run_codex_login_relay, daemon=True).start()


def start_codex_browser_login() -> dict:
    """GUIから使える通常ブラウザログインを開始する。"""
    codex_path = require_codex_available()
    ensure_codex_login_relay()
    with codex_login_lock:
        process = codex_login_state.get("process")
        if process is not None and process.poll() is None:
            already_running = True
        else:
            already_running = False
    if already_running:
        return get_codex_login_status()

    with codex_login_lock:
        codex_login_state.update({
            "process": None,
            "lines": [],
            "url": "",
            "status": "pending"
        })
        process = subprocess.Popen(
            [codex_path, "--sandbox", "danger-full-access", "login"],
            cwd=ROOT_DIR,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1
        )
        codex_login_state["process"] = process
        threading.Thread(target=read_codex_login_output, args=(process,), daemon=True).start()

    for _ in range(40):
        with codex_login_lock:
            if codex_login_state.get("url"):
                break
            if process.poll() is not None:
                break
        threading.Event().wait(0.1)
    return get_codex_login_status()


def sse_payload(event: str, data: dict) -> str:
    """Server-Sent Events形式でJSONを1件返す。"""
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def stream_codex_chat(request: CodexChatRequest):
    """Codex CLIの出力をGUIへ逐次流し、完了時にファイル再読込を促す。"""
    if not request.message.strip():
        yield sse_payload("error", {"message": "指示を入力してください。"})
        return
    codex_path = require_codex_available()
    if not codex_lock.acquire(blocking=False):
        yield sse_payload("error", {"message": "Codexが別の指示を処理中です。完了してから再実行してください。"})
        return
    process = None
    try:
        yield sse_payload("status", {"message": "Codexを起動しています..."})
        process = subprocess.Popen(
            [
                codex_path,
                "exec",
                "--cd", ROOT_DIR,
                "--sandbox", "danger-full-access",
                "--skip-git-repo-check",
                "--color", "never",
                "-"
            ],
            cwd=ROOT_DIR,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1
        )
        assert process.stdin is not None
        assert process.stdout is not None
        process.stdin.write(build_codex_prompt(request))
        process.stdin.close()

        output_lines = []
        for raw_line in process.stdout:
            line = strip_ansi(raw_line.rstrip())
            output_lines.append(line)
            if line:
                yield sse_payload("log", {"message": line})
        return_code = process.wait(timeout=10)
        output = "\n".join(output_lines)
        if return_code != 0:
            if "401 Unauthorized" in output or "Missing bearer or basic authentication" in output:
                yield sse_payload("auth_required", {
                    "message": "Codex CLIが未ログインです。Loginボタンから認証してください。"
                })
            else:
                yield sse_payload("error", {"message": output or "Codexの実行に失敗しました。"})
            return
        yield sse_payload("done", {
            "message": "Codexの処理が完了しました。",
            "files": get_visible_project_files()
        })
    except Exception as exc:
        yield sse_payload("error", {"message": str(exc)})
    finally:
        if process is not None and process.poll() is None:
            process.kill()
        sync_root_owned_in_dir(ROOT_DIR, recursive=True)
        codex_lock.release()


def run_codex_chat(request: CodexChatRequest) -> dict:
    """Codex CLIを単発実行し、編集結果の最終メッセージを返す。"""
    if not request.message.strip():
        raise HTTPException(status_code=400, detail="指示を入力してください。")
    codex_path = require_codex_available()
    if not codex_lock.acquire(blocking=False):
        raise HTTPException(status_code=409, detail="Codexが別の指示を処理中です。完了してから再実行してください。")
    try:
        result = subprocess.run(
            [
                codex_path,
                "exec",
                "--cd", ROOT_DIR,
                "--sandbox", "danger-full-access",
                "--skip-git-repo-check",
                "--color", "never",
                "-"
            ],
            input=build_codex_prompt(request),
            cwd=ROOT_DIR,
            capture_output=True,
            text=True,
            timeout=CODEX_TIMEOUT_SECONDS
        )
    except subprocess.TimeoutExpired:
        raise HTTPException(status_code=504, detail="Codexの処理がタイムアウトしました。指示を小さく分けてください。")
    finally:
        sync_root_owned_in_dir(ROOT_DIR, recursive=True)
        codex_lock.release()

    output = "\n".join(part.strip() for part in (result.stdout, result.stderr) if part and part.strip())
    if result.returncode != 0:
        if "401 Unauthorized" in output or "Missing bearer or basic authentication" in output:
            raise HTTPException(
                status_code=401,
                detail=(
                    "Codex CLIが未ログインです。GUIのLoginボタンから認証してから再度送信してください。"
                )
            )
        raise HTTPException(status_code=500, detail=output or "Codexの実行に失敗しました。")
    return {
        "status": "success",
        "message": output or "Codexの処理が完了しました。",
        "files": get_visible_project_files()
    }


def run_tool_updater(*args: str, timeout: int = 90) -> subprocess.CompletedProcess:
    """公開upstream専用のbareリポジトリを操作する。"""
    return subprocess.run(
        ["git", "--git-dir", TOOL_UPDATE_GIT_DIR, *args],
        capture_output=True,
        text=True,
        timeout=timeout
    )


def read_applied_tool_commit() -> str:
    """前回GUIアップデートで適用したupstreamコミットを読む。"""
    try:
        with open(TOOL_UPDATE_APPLIED_COMMIT_FILE, "r", encoding="utf-8") as f:
            return f.read().strip()
    except FileNotFoundError:
        return ""


def write_applied_tool_commit(commit: str) -> None:
    """次回の後退チェック用に適用済みupstreamコミットを保存する。"""
    os.makedirs(TOOL_UPDATE_DATA_DIR, exist_ok=True)
    with open(TOOL_UPDATE_APPLIED_COMMIT_FILE, "w", encoding="utf-8") as f:
        f.write(commit.strip() + "\n")


def fetch_tool_upstream() -> str:
    """認証不要の公開upstreamから既定ブランチの最新状態を取得する。"""
    ensure_git_available()
    os.makedirs(TOOL_UPDATE_DATA_DIR, exist_ok=True)
    if not os.path.isdir(TOOL_UPDATE_GIT_DIR):
        init_result = subprocess.run(
            ["git", "init", "--bare", TOOL_UPDATE_GIT_DIR],
            capture_output=True,
            text=True
        )
        if init_result.returncode != 0:
            raise HTTPException(
                status_code=500,
                detail=git_log_text(init_result, "アップデート領域を初期化できませんでした。")
            )
    remote_result = run_tool_updater("remote", "get-url", "upstream")
    remote_action = ("set-url", "upstream", TOOL_UPSTREAM_URL) if remote_result.returncode == 0 else (
        "add", "upstream", TOOL_UPSTREAM_URL
    )
    set_remote_result = run_tool_updater("remote", *remote_action)
    if set_remote_result.returncode != 0:
        raise HTTPException(
            status_code=500,
            detail=git_log_text(set_remote_result, "upstreamを設定できませんでした。")
        )
    try:
        fetch_result = run_tool_updater("fetch", "--depth=100", "upstream", "HEAD")
    except subprocess.TimeoutExpired:
        raise HTTPException(status_code=504, detail="アップデート確認が90秒以内に完了しませんでした。")
    if fetch_result.returncode != 0:
        raise HTTPException(
            status_code=502,
            detail=git_log_text(fetch_result, "公開upstreamを取得できませんでした。")
        )
    commit_result = run_tool_updater("rev-parse", "FETCH_HEAD")
    if commit_result.returncode != 0:
        raise HTTPException(status_code=500, detail="取得したバージョンを確認できませんでした。")
    return commit_result.stdout.strip()


def get_tool_commit_subject(commit: str = "FETCH_HEAD") -> str:
    """アップデート内容として表示するコミット件名を返す。"""
    result = run_tool_updater("log", "-1", "--pretty=format:%h %s", commit)
    return result.stdout.strip() if result.returncode == 0 else ""


def get_tool_commit_messages(applied_commit: str, target_commit: str) -> list[str]:
    """前回適用済みから今回取得した版までのコミット文を返す。"""
    if applied_commit:
        range_spec = f"{applied_commit}..{target_commit}"
        result = run_tool_updater("log", "--pretty=format:%h %s", "--reverse", range_spec)
        if result.returncode == 0 and result.stdout.strip():
            return result.stdout.strip().splitlines()
    subject = get_tool_commit_subject(target_commit)
    return [subject] if subject else []


def get_tool_update_safety(applied_commit: str, target_commit: str) -> dict:
    """保存済み適用コミットより古い版や別履歴への更新を拒否する情報を返す。"""
    if not applied_commit:
        return {
            "safe_to_apply": True,
            "is_downgrade": False,
            "message": "適用済みコミット記録がないため、今回の適用後から後退チェックを開始します。"
        }
    if applied_commit == target_commit:
        return {
            "safe_to_apply": True,
            "is_downgrade": False,
            "message": "取得先は前回適用済みコミットと同じです。"
        }
    ancestor_result = run_tool_updater("merge-base", "--is-ancestor", applied_commit, target_commit)
    if ancestor_result.returncode == 0:
        return {
            "safe_to_apply": True,
            "is_downgrade": False,
            "message": "取得先は前回適用済みコミットより新しい履歴です。"
        }
    reverse_result = run_tool_updater("merge-base", "--is-ancestor", target_commit, applied_commit)
    if reverse_result.returncode == 0:
        return {
            "safe_to_apply": False,
            "is_downgrade": True,
            "message": "取得先が前回適用済みコミットより古いため、ダウングレード防止で停止しました。"
        }
    return {
        "safe_to_apply": False,
        "is_downgrade": False,
        "message": "取得先と前回適用済みコミットの履歴関係を確認できないため、自動更新を停止しました。"
    }


def is_tool_update_path(path: str) -> bool:
    """upstreamから上書きしてよいツール本体ファイルだけを許可する。"""
    normalized = path.replace("\\", "/")
    while normalized.startswith("./"):
        normalized = normalized[2:]
    return normalized in TOOL_UPDATE_FILES or normalized.startswith(TOOL_UPDATE_DIRECTORIES)


def read_tool_archive() -> dict[str, tuple[bytes, int]]:
    """FETCH_HEADから安全な通常ファイルだけを読み出す。"""
    archive_result = subprocess.run(
        ["git", "--git-dir", TOOL_UPDATE_GIT_DIR, "archive", "--format=tar", "FETCH_HEAD"],
        capture_output=True
    )
    if archive_result.returncode != 0:
        detail = archive_result.stderr.decode("utf-8", errors="replace").strip()
        raise HTTPException(status_code=500, detail=detail or "更新ファイルを展開できませんでした。")
    files = {}
    with tarfile.open(fileobj=io.BytesIO(archive_result.stdout), mode="r:") as archive:
        for member in archive.getmembers():
            path = member.name.replace("\\", "/")
            if not member.isfile() or not is_tool_update_path(path):
                continue
            source = archive.extractfile(member)
            if source is None:
                continue
            files[path] = (source.read(), member.mode & 0o777)
    return files


def get_tool_update_payload() -> dict:
    """ローカルのツールファイルと公開upstreamを内容比較する。"""
    commit = fetch_tool_upstream()
    applied_commit = read_applied_tool_commit()
    safety = get_tool_update_safety(applied_commit, commit)
    archive_files = read_tool_archive()
    changes = []
    for path, (content, _) in archive_files.items():
        local_path = resolve_project_path(path)
        if not os.path.isfile(local_path):
            changes.append(path)
            continue
        with open(local_path, "rb") as local_file:
            if local_file.read() != content:
                changes.append(path)
    sorted_changes = sorted(changes)
    docker_changes = [path for path in sorted_changes if path in DOCKER_REBUILD_FILES]
    return {
        "update_available": bool(sorted_changes),
        "commit": commit,
        "applied_commit": applied_commit,
        "safe_to_apply": safety["safe_to_apply"],
        "is_downgrade": safety["is_downgrade"],
        "safety_message": safety["message"],
        "commit_messages": get_tool_commit_messages(applied_commit, commit),
        "changes": sorted_changes,
        "docker_changes": docker_changes,
        "rebuild_required": bool(docker_changes),
        "upstream": TOOL_UPSTREAM_URL,
        "preserved": ["documents/", "main.tex", "main.pdf"]
    }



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


INCLUDEGRAPHICS_RE = re.compile(
    r"\\includegraphics\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}",
    re.IGNORECASE
)
TEX_INPUT_RE = re.compile(r"\\(?:input|include)\s*\{([^}]+)\}", re.IGNORECASE)


def find_unsized_jpeg_includes(tex_full_path: str, visited: set[str] | None = None) -> list[str]:
    """JPEGをサイズ指定なしで挿入している箇所を警告する。"""
    visited = visited or set()
    tex_full_path = os.path.abspath(tex_full_path)
    if tex_full_path in visited:
        return []
    visited.add(tex_full_path)
    try:
        content = read_text_file(tex_full_path)
    except Exception:
        return []
    warnings = []
    tex_dir = os.path.dirname(tex_full_path)
    for line_number, line in enumerate(content.splitlines(), start=1):
        stripped = line.lstrip()
        if stripped.startswith("%"):
            continue
        for input_match in TEX_INPUT_RE.finditer(line):
            input_path = input_match.group(1).strip()
            if not input_path.endswith(".tex"):
                input_path += ".tex"
            input_full_path = os.path.abspath(os.path.join(tex_dir, input_path))
            if os.path.commonpath([ROOT_DIR, input_full_path]) == ROOT_DIR:
                warnings.extend(find_unsized_jpeg_includes(input_full_path, visited))
        for match in INCLUDEGRAPHICS_RE.finditer(line):
            image_path = match.group(1).strip()
            if not re.search(r"\.jpe?g$", image_path, re.IGNORECASE):
                continue
            command = match.group(0)
            has_options = "[" in command.split("{", 1)[0]
            if not has_options:
                warnings.append(
                    f"{os.path.basename(tex_full_path)}:{line_number}: JPEG画像がサイズ指定なしで挿入されています。\n"
                    "JPEGはテンプレートやLaTeXエンジンによって大きく表示される場合があります。\n"
                    f"例: \\includegraphics[width=\\linewidth,height=0.75\\textheight,keepaspectratio]{{{image_path}}}"
                )
    return warnings


SYNCTEX_RECORD_RE = re.compile(r"^[hvxgk\$\[\(](\d+),(\d+)")


def resolve_synctex_page(target_full_path: str, source_full_path: str, target_line: int) -> int:
    """生成された .synctex.gz / .synctex を直接解析し、編集行に対応するページ番号を返す。"""
    if target_line <= 0:
        return 1
    base = target_full_path.rsplit(".", 1)[0]
    synctex_gz = base + ".synctex.gz"
    synctex_plain = base + ".synctex"
    if os.path.isfile(synctex_gz):
        opener = lambda p: gzip.open(p, "rt", encoding="utf-8", errors="replace")
        synctex_path = synctex_gz
    elif os.path.isfile(synctex_plain):
        opener = lambda p: open(p, "r", encoding="utf-8", errors="replace")
        synctex_path = synctex_plain
    else:
        return 1

    target_dir = os.path.dirname(target_full_path) or ROOT_DIR
    norm_source = os.path.normpath(os.path.abspath(source_full_path))
    real_source = os.path.realpath(norm_source)
    rel_source = os.path.normpath(os.path.relpath(norm_source, target_dir))

    matched_tags: set[str] = set()
    best_before: tuple[int, int] | None = None  # (line_no, page) where line_no <= target_line
    best_after: tuple[int, int] | None = None   # (line_no, page) where line_no > target_line
    cur_page = 0

    try:
        with opener(synctex_path) as f:
            for raw in f:
                if raw.startswith("Input:"):
                    parts = raw.strip().split(":", 2)
                    if len(parts) != 3:
                        continue
                    tag, raw_path = parts[1], parts[2]
                    cand = os.path.normpath(raw_path if os.path.isabs(raw_path) else os.path.join(target_dir, raw_path))
                    if (
                        cand == norm_source
                        or os.path.realpath(cand) == real_source
                        or os.path.normpath(os.path.relpath(cand, target_dir)) == rel_source
                    ):
                        matched_tags.add(tag)
                elif raw.startswith("{") and raw[1:].strip().isdigit():
                    cur_page = int(raw[1:].strip())
                elif cur_page > 0 and matched_tags and len(raw) > 3 and raw[0] in "hvxgk$[(" :
                    m = SYNCTEX_RECORD_RE.match(raw)
                    if not m:
                        continue
                    tag = m.group(1)
                    if tag not in matched_tags:
                        continue
                    lno = int(m.group(2))
                    if lno <= target_line:
                        if best_before is None or lno >= best_before[0]:
                            best_before = (lno, cur_page)
                    else:
                        if best_after is None or lno < best_after[0]:
                            best_after = (lno, cur_page)
    except Exception:
        return 1

    if best_before is not None:
        return best_before[1]
    if best_after is not None:
        return best_after[1]
    return 1


COMPILE_TIMEOUT_SECONDS = 120


def detect_compile_engine(latexmkrc_path: str) -> str:
    """使用される latexmkrc から TeX エンジン名を返す。"""
    if os.path.basename(latexmkrc_path) == ".latexmkrc.platex":
        return "uplatex + dvipdfmx"
    return "lualatex"


def extract_compile_warnings(
    stdout: str,
    stderr: str,
    tex_log: str,
    extra_warnings: list[str] | None = None
) -> list[str]:
    """警告メッセージ（Overfull/Underfull・フォント代替・ICCプロファイル等）を抽出する。"""
    warnings: list[str] = list(extra_warnings or [])
    seen = set(warnings)

    def add_warning(msg: str) -> None:
        cleaned = msg.strip()
        if cleaned and cleaned not in seen:
            seen.add(cleaned)
            warnings.append(cleaned)

    combined = "\n".join(part for part in (tex_log, stdout, stderr) if part)
    warning_patterns = (
        re.compile(r"^(Overfull \\[hv]box .+)$"),
        re.compile(r"^(Underfull \\[hv]box .+)$"),
        re.compile(r"^(LaTeX(?: Font)? Warning: .+)$"),
        re.compile(r"^(Package [^\s]+ Warning: .+)$"),
        re.compile(r"^(Class [^\s]+ Warning: .+)$"),
        re.compile(r"^(dvipdfmx:warning: .+)$", re.IGNORECASE),
        re.compile(r"^(Warning--.+)$"),
    )
    for line in combined.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        for pat in warning_patterns:
            m = pat.match(stripped)
            if m:
                add_warning(m.group(1))
                break
        if len(warnings) >= 40:
            break
    return warnings


def extract_compile_error_summary(
    stdout: str,
    stderr: str,
    tex_log: str,
    bib_log: str,
    *,
    timed_out: bool = False,
    timeout_seconds: int = COMPILE_TIMEOUT_SECONDS,
    pdf_error: str = ""
) -> list[str]:
    """コンパイル失敗時の主な原因行を要約して返す。"""
    summary: list[str] = []
    seen: set[str] = set()

    def add_err(msg: str) -> None:
        cleaned = msg.strip()
        if cleaned and cleaned not in seen:
            seen.add(cleaned)
            summary.append(cleaned)

    if timed_out:
        add_err(f"コンパイルがタイムアウトしました（上限 {timeout_seconds} 秒）。")
    if pdf_error:
        add_err(pdf_error)

    # latexmk / stderr / biblog / tex_log の順で原因行を抽出
    for text in (stderr, stdout, bib_log, tex_log):
        if not text:
            continue
        lines = text.splitlines()
        for idx, raw_line in enumerate(lines):
            line = raw_line.strip()
            if not line:
                continue
            if (
                line.startswith("! ")
                or "LaTeX Error:" in line
                or "dvipdfmx:fatal:" in line
                or "Fatal error occurred" in line
                or "Rule '" in line and "failed" in line
                or "Latexmk: Errors" in line
                or "I couldn't open" in line
                or "I found no \\" in line
                or "ERROR -" in line
                or re.search(r"error message[s]?\b", line, re.IGNORECASE)
                or re.search(r"File `[^']+' not found", line)
            ):
                add_err(line)
                # 直後に行番号 (l.123 ...) があれば併記
                if idx + 1 < len(lines):
                    nxt = lines[idx + 1].strip()
                    if re.match(r"^l\.\d+", nxt):
                        add_err(nxt)
            if len(summary) >= 12:
                return summary
    return summary


def format_combined_compile_log(
    *,
    status: str,
    returncode: int | None,
    engine: str,
    latexmkrc_name: str,
    cwd: str,
    cmd_str: str,
    duration_sec: float,
    stdout: str,
    stderr: str,
    tex_log: str,
    bib_log: str,
    pdf_status_text: str,
    error_summary: list[str]
) -> str:
    """latexmk・stderr・BibTeX・TeXログを上書きせず統合フォーマットする。"""
    exit_label = (
        str(returncode)
        if returncode is not None
        else ("timeout" if status == "timeout" else "pre-check")
    )
    sections = [
        f"Status: {status}",
        f"Exit code: {exit_label}",
        f"Engine: {engine} (rc: {latexmkrc_name})",
        f"Working directory: {cwd}",
        f"Command: {cmd_str}",
        f"Duration: {duration_sec:.2f}s",
        f"PDF: {pdf_status_text}",
    ]
    if error_summary:
        sections.append("\n===== Error Summary =====\n" + "\n".join(error_summary))
    sections.append("\n===== latexmk stdout =====\n" + (stdout.strip() or "(empty)"))
    sections.append("\n===== latexmk stderr =====\n" + (stderr.strip() or "(empty)"))
    if bib_log.strip():
        sections.append("\n===== BibTeX / Biber log (.blg) =====\n" + bib_log.strip())
    if tex_log.strip():
        sections.append("\n===== TeX log (.log) =====\n" + tex_log.strip())
    return "\n".join(sections)


BIB_RESOURCE_RE = re.compile(r"\\(?:bibliography|addbibresource)\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}")
BIB_ENTRY_RE = re.compile(r"^\s*@([a-zA-Z]+)\s*[{(]\s*([^,\s]+)\s*,")
BIB_NON_ENTRY_TYPES = {"comment", "preamble", "string"}


def collect_referenced_bib_files(
    tex_full_path: str,
    base_dir: str | None = None,
    visited: set[str] | None = None
) -> list[str]:
    """対象 .tex および \\input/\\include 先から参照される .bib ファイル一覧を収集する。"""
    visited = visited if visited is not None else set()
    tex_full_path = os.path.abspath(tex_full_path)
    if tex_full_path in visited or not os.path.isfile(tex_full_path):
        return []
    visited.add(tex_full_path)

    root_tex_dir = base_dir or os.path.dirname(tex_full_path) or ROOT_DIR
    tex_dir = os.path.dirname(tex_full_path) or ROOT_DIR
    bib_files: list[str] = []
    seen_bibs: set[str] = set()

    try:
        content = read_text_file(tex_full_path)
    except Exception:
        return []

    for raw_line in content.splitlines():
        # コメント部分を除外（エスケープされた \% は残す）
        line = re.sub(r"(?<!\\)%.*$", "", raw_line).strip()
        if not line:
            continue

        for input_match in TEX_INPUT_RE.finditer(line):
            input_path = input_match.group(1).strip()
            if not input_path:
                continue
            if not input_path.endswith(".tex"):
                input_path += ".tex"
            for candidate_dir in (root_tex_dir, tex_dir):
                candidate = os.path.abspath(os.path.join(candidate_dir, input_path))
                try:
                    if os.path.commonpath([ROOT_DIR, candidate]) == ROOT_DIR and os.path.isfile(candidate):
                        for nested_bib in collect_referenced_bib_files(candidate, root_tex_dir, visited):
                            if nested_bib not in seen_bibs:
                                seen_bibs.add(nested_bib)
                                bib_files.append(nested_bib)
                        break
                except ValueError:
                    continue

        for bib_match in BIB_RESOURCE_RE.finditer(line):
            raw_list = bib_match.group(1)
            for item in raw_list.split(","):
                name = item.strip()
                if not name:
                    continue
                if not name.lower().endswith(".bib"):
                    name += ".bib"
                for candidate_dir in (root_tex_dir, tex_dir):
                    candidate = os.path.abspath(os.path.join(candidate_dir, name))
                    try:
                        if os.path.commonpath([ROOT_DIR, candidate]) == ROOT_DIR and os.path.isfile(candidate):
                            if candidate not in seen_bibs:
                                seen_bibs.add(candidate)
                                bib_files.append(candidate)
                            break
                    except ValueError:
                        continue

    return bib_files


def find_duplicate_bib_entries(tex_full_path: str) -> list[dict]:
    """参照されている .bib ファイル内の重複引用キーを行番号付きで検出する。"""
    bib_files = collect_referenced_bib_files(tex_full_path)
    if not bib_files:
        return []

    target_dir = os.path.dirname(os.path.abspath(tex_full_path)) or ROOT_DIR
    entries: dict[str, list[tuple[str, int, str]]] = {}

    for bib_path in bib_files:
        rel_display = os.path.relpath(bib_path, target_dir).replace(os.sep, "/")
        try:
            content = read_text_file(bib_path)
        except Exception:
            continue
        for line_no, line in enumerate(content.splitlines(), start=1):
            m = BIB_ENTRY_RE.match(line)
            if not m:
                continue
            entry_type = m.group(1).lower()
            if entry_type in BIB_NON_ENTRY_TYPES:
                continue
            raw_key = m.group(2)
            entries.setdefault(raw_key.lower(), []).append((rel_display, line_no, raw_key))

    duplicates: list[dict] = []
    for key_lower, occs in entries.items():
        if len(occs) <= 1:
            continue
        display_key = occs[0][2]
        unique_files = list(dict.fromkeys(f for f, _, _ in occs))
        if len(unique_files) == 1:
            lines_str = ", ".join(str(line_no) for _, line_no, _ in occs)
            message = f'{unique_files[0]}: 引用キー "{display_key}" が重複定義されています（行 {lines_str}）'
        else:
            locs_str = ", ".join(f"{fname}:{line_no}行目" for fname, line_no, _ in occs)
            message = f'引用キー "{display_key}" が複数ファイルで重複定義されています（{locs_str}）'
        duplicates.append({
            "key": display_key,
            "normalized_key": key_lower,
            "locations": [{"file": fname, "line": line_no} for fname, line_no, _ in occs],
            "message": message,
        })
    return duplicates


def _snapshot_pdf(pdf_full_path: str) -> tuple[bool, int, int]:
    """PDFの存在・更新時刻(ns)・サイズを取得する。"""
    try:
        st = os.stat(pdf_full_path)
        return (True, st.st_mtime_ns, st.st_size)
    except OSError:
        return (False, 0, 0)


@app.post("/api/compile")
def compile_latex(request: CompileRequest = Body(...)):
    """Compile specific tex file using latexmk with full logging and timeout protection."""
    target_file = request.filename
    if not target_file.endswith('.tex'):
        raise HTTPException(status_code=400, detail="Only .tex files can be compiled")
    target_full_path = resolve_project_path(target_file)
    if not os.path.isfile(target_full_path):
        raise HTTPException(status_code=404, detail=f"TeX file not found: {target_file}")

    target_dir = os.path.dirname(target_full_path) or ROOT_DIR
    base_rel = target_file.rsplit('.', 1)[0]
    pdf_path = base_rel + '.pdf'
    log_path = base_rel + '.log'
    blg_path = base_rel + '.blg'
    pdf_full_path = resolve_project_path(pdf_path)
    log_full_path = resolve_project_path(log_path)
    blg_full_path = resolve_project_path(blg_path)

    before_exists, before_mtime_ns, before_size = _snapshot_pdf(pdf_full_path)

    latexmkrc_path = select_latexmkrc(target_full_path)
    latexmkrc_name = os.path.basename(latexmkrc_path) if os.path.exists(latexmkrc_path) else "(default)"
    engine = detect_compile_engine(latexmkrc_path)

    # コンパイル前チェック: .bib ファイル内の重複引用キーを検出
    bib_duplicates = find_duplicate_bib_entries(target_full_path)
    if bib_duplicates:
        dup_messages = [item["message"] for item in bib_duplicates]
        pdf_status_text = (
            f"stale previous PDF retained ({pdf_path}, {before_size} bytes)"
            if before_exists else "not generated"
        )
        combined_logs = format_combined_compile_log(
            status="error",
            returncode=None,
            engine=engine,
            latexmkrc_name=latexmkrc_name,
            cwd=target_dir,
            cmd_str="(pre-compile check: skipped latexmk due to duplicate .bib keys)",
            duration_sec=0.0,
            stdout="",
            stderr="\n".join(dup_messages),
            tex_log="",
            bib_log="",
            pdf_status_text=pdf_status_text,
            error_summary=dup_messages,
        )
        return {
            "status": "error",
            "returncode": None,
            "timed_out": False,
            "engine": engine,
            "latexmkrc": latexmkrc_name,
            "command": "(pre-compile check)",
            "cwd": target_dir,
            "duration_sec": 0.0,
            "warnings": [],
            "warning_count": 0,
            "has_warnings": False,
            "error_summary": dup_messages,
            "bib_duplicates": bib_duplicates,
            "stdout": "",
            "stderr": "\n".join(dup_messages),
            "tex_log": "",
            "bib_log": "",
            "logs": combined_logs,
            "pdf_info": {
                "path": pdf_path,
                "exists": before_exists,
                "size": before_size,
                "rebuilt": False,
                "up_to_date": False,
                "previous_pdf_exists": before_exists,
            },
        }

    cmd = ["latexmk"]
    if engine == "uplatex + dvipdfmx":
        cmd.append("-pdfdvi")
    cmd.extend(["-synctex=1", "-cd", "-interaction=nonstopmode"])
    if request.force:
        cmd.append("-g")
    if os.path.exists(latexmkrc_path):
        cmd.extend(["-r", latexmkrc_path])
    cmd.append(target_file)
    cmd_str = shlex.join(cmd)

    timeout_sec = COMPILE_TIMEOUT_SECONDS
    if request.timeout is not None:
        timeout_sec = max(1, min(int(request.timeout), 300))

    start_time = time.monotonic()
    timed_out = False
    returncode: int | None = None
    stdout_bytes = b""
    stderr_bytes = b""

    proc: subprocess.Popen | None = None
    try:
        proc = subprocess.Popen(
            cmd,
            cwd=ROOT_DIR,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            start_new_session=True,
        )
        try:
            stdout_bytes, stderr_bytes = proc.communicate(timeout=timeout_sec)
            returncode = proc.returncode
        except subprocess.TimeoutExpired as exc:
            timed_out = True
            stdout_bytes = exc.stdout or b""
            stderr_bytes = exc.stderr or b""
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except OSError:
                try:
                    proc.kill()
                except OSError:
                    pass
            try:
                rem_out, rem_err = proc.communicate(timeout=5)
                if rem_out:
                    stdout_bytes += rem_out
                if rem_err:
                    stderr_bytes += rem_err
            except Exception:
                pass
    finally:
        sync_root_owned_in_dir(target_dir, recursive=False)

    duration_sec = round(time.monotonic() - start_time, 3)
    stdout = stdout_bytes.decode("utf-8", errors="replace")
    stderr = stderr_bytes.decode("utf-8", errors="replace")
    tex_log = read_text_file(log_full_path) if os.path.isfile(log_full_path) else ""

    up_to_date = ("All targets" in stdout and "are up-to-date" in stdout) or ("Nothing to do" in stdout)
    has_unresolved_refs = bool(re.search(
        r"Citation `[^']+' .* undefined|There were undefined references|Rerun to get",
        tex_log
    ))

    # up-to-date 判定でも .log に未解決の引用・参照が残っている場合は -g で強制再実行して解決する
    if not timed_out and returncode == 0 and up_to_date and has_unresolved_refs and "-g" not in cmd:
        force_cmd = list(cmd)
        insert_idx = force_cmd.index("-interaction=nonstopmode") + 1
        force_cmd.insert(insert_idx, "-g")
        cmd = force_cmd
        cmd_str = shlex.join(cmd)
        retry_start = time.monotonic()
        try:
            proc2 = subprocess.Popen(
                cmd,
                cwd=ROOT_DIR,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                start_new_session=True,
            )
            try:
                out2, err2 = proc2.communicate(timeout=timeout_sec)
                returncode = proc2.returncode
                stdout_bytes = out2
                stderr_bytes = err2
            except subprocess.TimeoutExpired as exc:
                timed_out = True
                stdout_bytes = exc.stdout or b""
                stderr_bytes = exc.stderr or b""
                try:
                    os.killpg(proc2.pid, signal.SIGKILL)
                except OSError:
                    pass
        finally:
            sync_root_owned_in_dir(target_dir, recursive=False)
        duration_sec = round(duration_sec + (time.monotonic() - retry_start), 3)
        stdout = stdout_bytes.decode("utf-8", errors="replace")
        stderr = stderr_bytes.decode("utf-8", errors="replace")
        tex_log = read_text_file(log_full_path) if os.path.isfile(log_full_path) else ""
        up_to_date = ("All targets" in stdout and "are up-to-date" in stdout) or ("Nothing to do" in stdout)

    bib_log = read_text_file(blg_full_path) if os.path.isfile(blg_full_path) else ""

    after_exists, after_mtime_ns, after_size = _snapshot_pdf(pdf_full_path)
    pdf_rebuilt = after_exists and (not before_exists or after_mtime_ns != before_mtime_ns or after_size != before_size)

    jpeg_warnings = find_unsized_jpeg_includes(target_full_path)
    warnings = extract_compile_warnings(stdout, stderr, tex_log, extra_warnings=jpeg_warnings)

    pdf_error = ""
    if not timed_out and returncode == 0:
        if not after_exists:
            pdf_error = f"latexmk は終了コード 0 で完了しましたが、PDF ({pdf_path}) が見つかりません。"
        elif after_size == 0:
            pdf_error = f"生成された PDF ({pdf_path}) のサイズが 0 バイトです。"
        elif before_exists and not pdf_rebuilt and not up_to_date:
            pdf_error = f"PDF ({pdf_path}) が新しく更新されていません（過去のPDFが残っている可能性があります）。"

    if timed_out:
        status = "timeout"
    elif returncode == 0 and not pdf_error:
        status = "success"
    else:
        status = "error"

    if status == "success":
        if up_to_date and not pdf_rebuilt:
            pdf_status_text = f"up-to-date ({pdf_path}, {after_size} bytes)"
        else:
            pdf_status_text = f"generated ({pdf_path}, {after_size} bytes)"
    elif after_exists:
        pdf_status_text = f"stale previous PDF retained ({pdf_path}, {after_size} bytes)"
    else:
        pdf_status_text = "not generated"

    error_summary = [] if status == "success" else extract_compile_error_summary(
        stdout,
        stderr,
        tex_log,
        bib_log,
        timed_out=timed_out,
        timeout_seconds=timeout_sec,
        pdf_error=pdf_error,
    )

    combined_logs = format_combined_compile_log(
        status=status,
        returncode=returncode,
        engine=engine,
        latexmkrc_name=latexmkrc_name,
        cwd=target_dir,
        cmd_str=cmd_str,
        duration_sec=duration_sec,
        stdout=stdout,
        stderr=stderr,
        tex_log=tex_log,
        bib_log=bib_log,
        pdf_status_text=pdf_status_text,
        error_summary=error_summary,
    )

    page = 1
    if status == "success" and request.line > 0:
        source_file = request.source_filename or target_file
        source_full_path = resolve_project_path(source_file)
        page = resolve_synctex_page(target_full_path, source_full_path, request.line)

    response = {
        "status": status,
        "returncode": returncode,
        "timed_out": timed_out,
        "engine": engine,
        "latexmkrc": latexmkrc_name,
        "command": cmd_str,
        "cwd": target_dir,
        "duration_sec": duration_sec,
        "warnings": warnings,
        "warning_count": len(warnings),
        "has_warnings": bool(warnings),
        "error_summary": error_summary,
        "stdout": stdout,
        "stderr": stderr,
        "tex_log": tex_log,
        "bib_log": bib_log,
        "logs": combined_logs,
        "pdf_info": {
            "path": pdf_path,
            "exists": after_exists,
            "size": after_size,
            "rebuilt": pdf_rebuilt,
            "up_to_date": up_to_date,
            "previous_pdf_exists": before_exists and after_exists,
        },
    }
    if status == "success":
        response["pdf_path"] = pdf_path
        response["page"] = page
    return response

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
    """選択中Gitリポジトリの設定と利用状態を返す。"""
    ensure_git_available()
    repo_rel = get_git_repo_relpath()
    repo_dir = get_git_repo_dir()
    os.makedirs(repo_dir, exist_ok=True)
    sync_owner(repo_dir, include_parents=True)
    is_repository = is_documents_repository(repo_dir)
    name, email, remote_url = "", "", ""
    if is_repository:
        name = run_git("config", "user.name", repo_dir=repo_dir).stdout.strip()
        email = run_git("config", "user.email", repo_dir=repo_dir).stdout.strip()
        remote_url = run_git("remote", "get-url", "origin", repo_dir=repo_dir).stdout.strip()
    return {
        "name": name,
        "email": email,
        "remote_url": remote_url,
        "is_repository": is_repository,
        "git_available": True,
        "repository_path": repo_rel,
        "available_directories": list_git_candidate_directories()
    }


@app.post("/api/git/repository")
def select_git_repository(req: GitRepositoryRequest):
    """Git操作の対象ディレクトリを切り替える。"""
    ensure_git_available()
    repo_rel = set_git_repo_relpath(req.repository_path)
    repo_dir = resolve_project_path(repo_rel)
    os.makedirs(repo_dir, exist_ok=True)
    sync_owner(repo_dir, include_parents=True)
    return get_git_config()


@app.post("/api/git/config")
def set_git_config(req: GitConfigRequest):
    """選択中ディレクトリをGitリポジトリとして初期化・設定する。"""
    ensure_git_available()
    repo_rel = set_git_repo_relpath(req.repository_path) if req.repository_path.strip() else get_git_repo_relpath()
    repo_dir = resolve_project_path(repo_rel)
    name = req.name.strip()
    email = req.email.strip()
    remote_url = req.remote_url.strip()
    if not name:
        raise HTTPException(status_code=400, detail="User name is required")
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise HTTPException(status_code=400, detail="Valid email address is required")
    if remote_url and not re.fullmatch(
        r"(https://github\.com/[^/\s]+/[^/\s]+(?:\.git)?|git@github\.com:[^/\s]+/[^/\s]+(?:\.git)?)",
        remote_url
    ):
        raise HTTPException(status_code=400, detail="GitHub repository URL is invalid")
    try:
        os.makedirs(repo_dir, exist_ok=True)
        sync_owner(repo_dir, include_parents=True)
        if not is_documents_repository(repo_dir):
            run_git("init", check=True, repo_dir=repo_dir)
        run_git("config", "user.name", name, check=True, repo_dir=repo_dir)
        run_git("config", "user.email", email, check=True, repo_dir=repo_dir)
        current_remote = run_git("remote", "get-url", "origin", repo_dir=repo_dir)
        if remote_url:
            action = "set-url" if current_remote.returncode == 0 else "add"
            run_git("remote", action, "origin", remote_url, check=True, repo_dir=repo_dir)
        return {
            "status": "success",
            "repository_path": repo_rel,
            "available_directories": list_git_candidate_directories()
        }
    except subprocess.CalledProcessError as e:
        detail = (e.stderr or e.stdout or str(e)).strip()
        raise HTTPException(status_code=500, detail=detail)


@app.get("/api/git/status")
def get_git_status():
    """Source Control画面用のGit状態を返す。"""
    return get_git_status_payload()


def format_git_diff_for_editor(raw_diff: str, full_path: str) -> str:
    """Gitメタ情報を除き、実際のファイル内容差分だけを返す。"""
    content_lines = []
    inside_hunk = False
    for line in raw_diff.replace("\r\n", "\n").split("\n"):
        if line.startswith("@@"):
            if content_lines and content_lines[-1] != "":
                content_lines.append("")
            inside_hunk = True
            continue
        if not inside_hunk or line.startswith("\\ No newline at end of file"):
            continue
        content_lines.append(line)

    while content_lines and content_lines[-1] == "":
        content_lines.pop()
    if content_lines:
        return "\n".join(content_lines)
    if "new file mode" in raw_diff and os.path.isfile(full_path) and os.path.getsize(full_path) == 0:
        return "新規の空ファイルです。内容差分はありません。"
    if "deleted file mode" in raw_diff:
        return "空ファイルが削除されています。内容差分はありません。"
    if "Binary files" in raw_diff:
        return "バイナリファイルが変更されています。内容差分は表示できません。"
    return "内容差分はありません。"


@app.get("/api/git/diff")
def get_git_diff(path: str):
    """選択ファイルのHEADとの差分をエディタ表示用に返す。"""
    require_documents_repository()
    normalized_path = validate_git_paths([path])[0]
    has_head = run_git("rev-parse", "--verify", "HEAD").returncode == 0
    if has_head:
        result = run_git(
            "diff", "--no-ext-diff", "--no-color", "HEAD", "--", normalized_path
        )
    else:
        result = run_git(
            "diff", "--cached", "--no-ext-diff", "--no-color", "--", normalized_path
        )
    if result.returncode not in (0, 1):
        raise HTTPException(status_code=500, detail=git_log_text(result, "Git diff failed"))
    diff = result.stdout
    repo_dir = get_git_repo_dir()
    full_path = os.path.join(repo_dir, normalized_path)
    if not diff and os.path.isfile(full_path):
        untracked_result = subprocess.run(
            [
                "git", "-c", f"safe.directory={repo_dir}",
                "diff", "--no-index", "--no-color", "--", "/dev/null", normalized_path
            ],
            cwd=repo_dir,
            capture_output=True,
            text=True
        )
        if untracked_result.returncode in (0, 1):
            diff = untracked_result.stdout
    return {
        "path": normalized_path,
        "diff": format_git_diff_for_editor(diff, full_path),
        "git_log": diff,
        "read_only": True
    }


@app.post("/api/git/stage")
def stage_git_paths(request: GitPathsRequest):
    """選択された変更だけをステージする。"""
    require_documents_repository()
    paths = validate_git_paths(request.paths)
    repo_dir = get_git_repo_dir()
    deleted_paths = [
        path for path in paths
        if not os.path.exists(os.path.join(repo_dir, path))
    ]
    result = run_git("add", "--", *paths)
    if result.returncode != 0:
        raise HTTPException(status_code=500, detail=git_log_text(result, "git add failed"))
    return {
        "status": "success",
        "log": format_stage_log(result, paths, deleted_paths),
        "git": get_git_status_payload()
    }


@app.post("/api/git/unstage")
def unstage_git_paths(request: GitPathsRequest):
    """選択された変更をステージから外す。"""
    require_documents_repository()
    paths = validate_git_paths(request.paths)
    has_head = run_git("rev-parse", "--verify", "HEAD").returncode == 0
    args = ("restore", "--staged", "--", *paths) if has_head else ("rm", "--cached", "--", *paths)
    result = run_git(*args)
    if result.returncode != 0:
        raise HTTPException(status_code=500, detail=git_log_text(result, "unstage failed"))
    return {
        "status": "success",
        "log": format_unstage_log(result, len(paths)),
        "git": get_git_status_payload()
    }


@app.post("/api/git/commit")
def commit_git_changes(request: GitCommitRequest):
    """ステージ済みの変更をコミットする。"""
    require_documents_repository()
    message = request.message.strip()
    if not message:
        raise HTTPException(status_code=400, detail="コミットメッセージを入力してください。")
    staged_result = run_git("diff", "--cached", "--quiet")
    if staged_result.returncode == 0:
        raise HTTPException(status_code=409, detail="ステージ済みの変更がありません。")
    if staged_result.returncode != 1:
        raise HTTPException(status_code=500, detail=git_log_text(staged_result, "Git diff failed"))
    result = run_git("commit", "-m", message)
    if result.returncode != 0:
        raise HTTPException(status_code=500, detail=git_log_text(result, "git commit failed"))
    return {
        "status": "success",
        "log": git_log_text(result, "コミットしました。"),
        "git": get_git_status_payload()
    }


@app.post("/api/git/push")
def push_git_changes():
    """現在のブランチをoriginへpushする。SSH鍵は永続領域から利用する。"""
    require_documents_repository()
    remote_result = run_git("remote", "get-url", "origin")
    if remote_result.returncode != 0:
        raise HTTPException(status_code=409, detail="GitHubリポジトリURLを先に設定してください。")
    head_result = run_git("rev-parse", "--verify", "HEAD")
    if head_result.returncode != 0:
        raise HTTPException(status_code=409, detail="pushするコミットがありません。")
    branch_result = run_git("symbolic-ref", "--quiet", "--short", "HEAD")
    if branch_result.returncode != 0:
        raise HTTPException(status_code=409, detail="現在のブランチを特定できません。")
    branch = branch_result.stdout.strip()
    upstream_result = run_git(
        "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"
    )
    args = ("push",) if upstream_result.returncode == 0 else (
        "push", "--set-upstream", "origin", f"HEAD:{branch}"
    )
    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"
    try:
        result = run_git(*args, env=env, timeout=120)
    except subprocess.TimeoutExpired:
        raise HTTPException(status_code=504, detail="Git pushが120秒以内に完了しませんでした。")
    if result.returncode != 0:
        raise HTTPException(status_code=500, detail=git_log_text(result, "git push failed"))
    return {
        "status": "success",
        "log": git_log_text(result, "pushしました。"),
        "git": get_git_status_payload()
    }


@app.post("/api/git/pull")
def pull_git_changes():
    """作業内容を壊さないfast-forward限定でoriginからpullする。"""
    require_documents_repository()
    remote_result = run_git("remote", "get-url", "origin")
    if remote_result.returncode != 0:
        raise HTTPException(status_code=409, detail="GitHubリポジトリURLを先に設定してください。")
    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"
    try:
        result = run_git("pull", "--ff-only", env=env, timeout=120)
    except subprocess.TimeoutExpired:
        raise HTTPException(status_code=504, detail="Git pullが120秒以内に完了しませんでした。")
    if result.returncode != 0:
        raise HTTPException(status_code=500, detail=git_log_text(result, "git pull failed"))
    return {
        "status": "success",
        "log": git_log_text(result, "最新状態を取得しました。"),
        "git": get_git_status_payload()
    }


@app.get("/api/git/ssh")
def get_git_ssh_status():
    """永続SSH鍵の設定状況を返す。"""
    ensure_ssh_directory()
    return get_ssh_status_payload()


@app.post("/api/git/ssh/generate")
def generate_git_ssh_key():
    """GitHub用ed25519鍵を生成する。既存鍵は上書きしない。"""
    ensure_git_available()
    ensure_ssh_directory()
    if os.path.exists(SSH_PRIVATE_KEY) or os.path.exists(SSH_PUBLIC_KEY):
        raise HTTPException(status_code=409, detail="SSH鍵は既に存在します。既存鍵を使用してください。")
    email_result = run_git("config", "user.email") if is_documents_repository() else None
    comment = (
        email_result.stdout.strip()
        if email_result is not None and email_result.returncode == 0 and email_result.stdout.strip()
        else "latex-local-editor"
    )
    result = subprocess.run(
        [
            "ssh-keygen", "-t", "ed25519", "-C", comment,
            "-f", SSH_PRIVATE_KEY, "-N", ""
        ],
        capture_output=True,
        text=True
    )
    if result.returncode != 0:
        raise HTTPException(status_code=500, detail=git_log_text(result, "SSH鍵を生成できませんでした。"))
    os.chmod(SSH_PRIVATE_KEY, 0o600)
    os.chmod(SSH_PUBLIC_KEY, 0o644)
    return {
        "status": "success",
        "log": git_log_text(result, "SSH鍵を生成しました。秘密鍵は永続ボリュームに保存しました。"),
        "ssh": get_ssh_status_payload()
    }


@app.post("/api/git/ssh/test")
def test_git_ssh_connection():
    """GitHubへSSH認証できるか確認し、ホスト鍵をknown_hostsへ保存する。"""
    ensure_ssh_directory()
    if not os.path.isfile(SSH_PRIVATE_KEY):
        raise HTTPException(status_code=409, detail="先にSSH鍵を生成してください。")
    try:
        result = subprocess.run(
            [
                "ssh", "-T",
                "-o", "BatchMode=yes",
                "-o", "StrictHostKeyChecking=accept-new",
                "-o", "ConnectTimeout=15",
                "git@github.com"
            ],
            capture_output=True,
            text=True,
            timeout=20
        )
    except subprocess.TimeoutExpired:
        raise HTTPException(status_code=504, detail="GitHub SSH接続が20秒以内に完了しませんでした。")
    log = git_log_text(result, "GitHubから応答がありませんでした。")
    if "successfully authenticated" not in log:
        raise HTTPException(status_code=500, detail=log)
    return {"status": "success", "log": log, "ssh": get_ssh_status_payload()}


class PrintPresetRequest(BaseModel):
    name: str
    host: str
    port: int = 9100


class PrintTestRequest(BaseModel):
    host: str
    port: int = 9100


class PrintSendRequest(BaseModel):
    pdf_path: str
    host: str
    port: int = 9100
    copies: int = 1


def _validate_printer_target(host: str, port: int) -> tuple[str, int]:
    cleaned_host = (host or "").strip()
    if not cleaned_host or not re.fullmatch(r"[A-Za-z0-9._:-]+", cleaned_host):
        raise HTTPException(status_code=400, detail="プリンタのIPアドレスまたはホスト名が不正です。")
    if not (1 <= int(port) <= 65535):
        raise HTTPException(status_code=400, detail="ポート番号は 1〜65535 の範囲で指定してください。")
    return cleaned_host, int(port)


def _load_printer_presets() -> list[dict]:
    try:
        with open(PRINTER_PRESETS_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, list):
            return data
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        pass
    return []


def _save_printer_presets(presets: list[dict]) -> None:
    os.makedirs(TOOL_UPDATE_DATA_DIR, exist_ok=True)
    with open(PRINTER_PRESETS_FILE, "w", encoding="utf-8") as f:
        json.dump(presets, f, ensure_ascii=False, indent=2)


@app.get("/api/print/presets")
def get_print_presets():
    """保存済みのプリンタプリセット一覧を返す。"""
    return {"presets": _load_printer_presets()}


@app.post("/api/print/presets")
def save_print_preset(req: PrintPresetRequest):
    """プリンタプリセットを追加または同名更新する。"""
    name = (req.name or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="プリセット名を入力してください。")
    host, port = _validate_printer_target(req.host, req.port)
    presets = _load_printer_presets()
    existing = next((p for p in presets if p.get("name") == name), None)
    if existing:
        existing["host"] = host
        existing["port"] = port
        saved = existing
    else:
        saved = {
            "id": uuid.uuid4().hex[:10],
            "name": name,
            "host": host,
            "port": port,
        }
        presets.append(saved)
    _save_printer_presets(presets)
    return {"status": "success", "preset": saved, "presets": presets}


@app.delete("/api/print/presets/{preset_id}")
def delete_print_preset(preset_id: str):
    """指定IDのプリンタプリセットを削除する。"""
    presets = _load_printer_presets()
    new_presets = [p for p in presets if p.get("id") != preset_id]
    if len(new_presets) == len(presets):
        raise HTTPException(status_code=404, detail="プリセットが見つかりません。")
    _save_printer_presets(new_presets)
    return {"status": "success", "presets": new_presets}


@app.post("/api/print/test")
def test_printer_connection(req: PrintTestRequest):
    """指定プリンタのポート（既定9100）へTCP到達確認を行う。"""
    host, port = _validate_printer_target(req.host, req.port)
    try:
        with socket.create_connection((host, port), timeout=3):
            pass
        return {
            "status": "success",
            "reachable": True,
            "message": f"{host}:{port} へ接続できました。"
        }
    except OSError as e:
        raise HTTPException(
            status_code=502,
            detail=f"{host}:{port} に接続できませんでした（同一ネットワーク・IP・電源を確認してください）: {e}"
        )


@app.post("/api/print/send")
def send_pdf_to_printer(req: PrintSendRequest):
    """PDFファイルをプリンタのRawソケット（ポート9100）へ直接送信して印刷する。"""
    host, port = _validate_printer_target(req.host, req.port)
    copies = int(req.copies)
    if not (1 <= copies <= 20):
        raise HTTPException(status_code=400, detail="部数は 1〜20 の範囲で指定してください。")
    if not req.pdf_path or not req.pdf_path.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="印刷対象は .pdf ファイルである必要があります。")
    pdf_full_path = resolve_project_path(req.pdf_path)
    if not os.path.isfile(pdf_full_path):
        raise HTTPException(status_code=404, detail=f"PDFファイルが見つかりません: {req.pdf_path}")

    with open(pdf_full_path, "rb") as f:
        pdf_bytes = f.read()
    if not pdf_bytes:
        raise HTTPException(status_code=400, detail="PDFファイルが空のため印刷できません。")

    try:
        for _ in range(copies):
            with socket.create_connection((host, port), timeout=5) as sock:
                sock.settimeout(30)
                sock.sendall(pdf_bytes)
        return {
            "status": "success",
            "message": f"{os.path.basename(pdf_full_path)} を {host}:{port} へ送信しました（{copies}部・{len(pdf_bytes):,} bytes）。",
            "bytes_sent": len(pdf_bytes) * copies,
            "copies": copies,
        }
    except OSError as e:
        raise HTTPException(
            status_code=502,
            detail=f"{host}:{port} への送信に失敗しました: {e}"
        )


@app.get("/api/tailscale/status")
def get_tailscale_status(request: Request):
    """ホスト側の Tailscale 接続・公開状態と現在のアクセス経路を返す。"""
    status_file = os.path.join(ROOT_DIR, ".tailscale_status.json")
    payload = {
        "state": "unknown",
        "installed": None,
        "logged_in": False,
        "serve_enabled": False,
        "backend_state": "",
        "tailscale_ip": "",
        "https_url": "",
        "os": "",
        "checked_at": "",
        "via_tailscale": False,
    }
    if os.path.isfile(status_file):
        try:
            with open(status_file, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict):
                payload.update(data)
        except Exception:
            pass

    host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").strip()
    hostname = host.split(":", 1)[0].lower()
    is_ts_host = hostname.endswith(".ts.net") or bool(re.fullmatch(r"100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+", hostname))
    if is_ts_host:
        payload["via_tailscale"] = True
        payload["installed"] = True
        payload["logged_in"] = True
        if hostname.endswith(".ts.net"):
            payload["serve_enabled"] = True
            if not payload.get("https_url"):
                payload["https_url"] = f"https://{hostname}"
            payload["state"] = "ready"
        else:
            if not payload.get("tailscale_ip"):
                payload["tailscale_ip"] = hostname
            if payload.get("state") in ("unknown", "not_installed", "logged_out"):
                payload["state"] = "logged_in_no_serve"

    return payload


@app.get("/api/tool-update/check")
def check_tool_update():
    """公開upstreamとの差分を確認する。GitHubの書き込み権限は不要。"""
    return get_tool_update_payload()


@app.post("/api/tool-update/apply")
def apply_tool_update():
    """文書を除くツール本体ファイルだけを公開upstream版へ更新する。"""
    payload = get_tool_update_payload()
    if not payload["safe_to_apply"]:
        raise HTTPException(status_code=409, detail=payload["safety_message"])
    if not payload["update_available"]:
        write_applied_tool_commit(payload["commit"])
        return {
            "status": "success",
            "log": "既に最新版です。",
            **payload
        }
    archive_files = read_tool_archive()
    update_paths = [path for path in payload["changes"] if path in archive_files]
    # server.pyは最後に置換し、自動リロードによる応答中断を避ける。
    update_paths.sort(key=lambda path: path == "server.py")
    for path in update_paths:
        content, mode = archive_files[path]
        destination = resolve_project_path(path)
        os.makedirs(os.path.dirname(destination), exist_ok=True)
        with tempfile.NamedTemporaryFile(
            mode="wb", dir=os.path.dirname(destination), delete=False
        ) as temporary:
            temporary.write(content)
            temporary_path = temporary.name
        os.chmod(temporary_path, mode or 0o644)
        os.replace(temporary_path, destination)
        sync_owner(destination, include_parents=True)
    write_applied_tool_commit(payload["commit"])
    docker_changes = [path for path in update_paths if path in DOCKER_REBUILD_FILES]
    rebuild_required = bool(docker_changes)
    server_reloaded = "server.py" in update_paths
    if rebuild_required:
        next_step_message = (
            f"Docker関連ファイル（{', '.join(docker_changes)}）が更新されました。\n"
            "反映するには再起動してください（再ビルドは自動判定されます）:\n"
            "  - Ubuntu/Linux: ./start.sh を実行\n"
            "  - Windows: start.bat を実行"
        )
    else:
        next_step_message = "Docker関連の変更はありません。画面を再読み込みして最新版を反映します。"
    return {
        "status": "success",
        "log": (
            f"{len(update_paths)}件のツールファイルを更新しました。\n"
            f"適用コミット: {payload['commit']}\n"
            f"アップデート内容:\n" + "\n".join(payload["commit_messages"]) + "\n"
            "documents/、main.tex、main.pdfは変更していません。\n"
            + next_step_message
        ),
        "commit": payload["commit"],
        "changes": update_paths,
        "docker_changes": docker_changes,
        "rebuild_required": rebuild_required,
        "restart_required": rebuild_required,
        "server_reloaded": server_reloaded
    }


@app.post("/api/codex/chat")
def codex_chat(request: CodexChatRequest = Body(...)):
    """GUIのチャット指示をCodex CLIへ渡し、必要なファイル編集を実行する。"""
    return run_codex_chat(request)


@app.post("/api/codex/chat-stream")
def codex_chat_stream(request: CodexChatRequest = Body(...)):
    """Codex CLIの実行ログを逐次GUIへ返す。"""
    return StreamingResponse(stream_codex_chat(request), media_type="text/event-stream")


@app.get("/api/codex/login/status")
def codex_login_status():
    """Codex CLIのログイン状態を返す。"""
    return get_codex_login_status()


@app.post("/api/codex/login/start")
def codex_login_start():
    """GUIから使えるCodex通常ブラウザログインを開始する。"""
    return start_codex_browser_login()


@app.post("/api/git/undo-commit")
def undo_last_git_commit():
    """未pushの直前コミットだけを取り消し、変更はステージ済みで保持する。"""
    require_documents_repository()
    head_result = run_git("rev-parse", "--verify", "HEAD")
    if head_result.returncode != 0:
        raise HTTPException(status_code=409, detail="取り消せるコミットがありません。")
    upstream_result = run_git(
        "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"
    )
    if upstream_result.returncode == 0:
        ahead_result = run_git("rev-list", "--count", f"{upstream_result.stdout.strip()}..HEAD")
        if ahead_result.returncode != 0 or ahead_result.stdout.strip() == "0":
            raise HTTPException(
                status_code=409,
                detail="push済みコミットは安全のため自動で取り消しません。"
            )
    parent_result = run_git("rev-parse", "--verify", "HEAD^")
    if parent_result.returncode == 0:
        result = run_git("reset", "--soft", "HEAD^")
    else:
        result = run_git("update-ref", "-d", "HEAD")
    if result.returncode != 0:
        raise HTTPException(status_code=500, detail=git_log_text(result, "commit undo failed"))
    return {
        "status": "success",
        "log": "直前コミットを取り消しました。変更内容はステージ済みで保持しています。",
        "git": get_git_status_payload()
    }



BIBCITE_RE = re.compile(r"\\bibcite\{([^}]+)\}\{([^}]+)\}")


@app.get("/api/citation-numbers")
def get_citation_numbers(filename: str = ""):
    """コンパイル済み .aux ファイルから引用キー -> 番号マップを返す。"""
    candidate_aux_files: list[str] = []
    if filename and filename.endswith(".tex"):
        try:
            tex_full = resolve_project_path(filename)
            own_aux = tex_full.rsplit(".", 1)[0] + ".aux"
            if os.path.isfile(own_aux):
                candidate_aux_files.append(own_aux)
            tex_dir = os.path.dirname(tex_full) or ROOT_DIR
            if os.path.isdir(tex_dir):
                for name in sorted(os.listdir(tex_dir)):
                    if name.endswith(".aux"):
                        p = os.path.join(tex_dir, name)
                        if p not in candidate_aux_files:
                            candidate_aux_files.append(p)
        except HTTPException:
            pass

    numbers: dict[str, str] = {}
    for aux_path in candidate_aux_files:
        try:
            content = read_text_file(aux_path)
        except Exception:
            continue
        for m in BIBCITE_RE.finditer(content):
            key = m.group(1).strip()
            num = m.group(2).strip()
            if key and key not in numbers:
                numbers[key] = num
    return {"numbers": numbers}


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
