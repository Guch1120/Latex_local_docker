let editor;
let currentFilePath = null;
let mainFilePath = localStorage.getItem('latex_main_file') || null;
let isCompiling = false;
let searchMarks = [];
let searchMatches = [];
let currentSearchIndex = -1;
let resizer, editorContainer, previewContainer;
let contextDirectory = ".";
let contextTargetPath = null;
let contextTargetType = null;
let uploadDirectory = null;
let selectedTreePath = null;
let selectedTreeType = null;
let gitIsRepository = false;
let gitDiffHighlightedLines = [];
let editorAutoScrollTimer = null;
let editorAutoScrollPointerY = 0;
let isCodexRunning = false;
let codexLoginUrl = "";
let codexLoginPollTimer = null;
const expandedFolderStorageKey = 'latex_expanded_folders';
const lastFileStorageKey = 'latex_last_open_file';
const openTabsStorageKey = 'latex_open_tabs';
let expandedFolders = loadExpandedFolders();
let openTabs = loadOpenTabs();

document.addEventListener('DOMContentLoaded', () => {
    updateMainFileLabel();
    restoreSidebarState();
    document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 's') {
            e.preventDefault();
            saveFile();
        }
        if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
            e.preventDefault();
            toggleSearchPanel(true);
        }
        if ((e.ctrlKey || e.metaKey) && e.key === 'b') {
            e.preventDefault();
            toggleSidebar();
        }
    });
    document.addEventListener('click', hideFileContextMenu);
    document.addEventListener('scroll', hideFileContextMenu, true);
    initFileContextMenu();
    const codexInput = document.getElementById('codex-input');
    if (codexInput) {
        codexInput.addEventListener('keydown', (event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                event.preventDefault();
                sendCodexMessage();
            }
        });
    }

    loadFiles();
    refreshCodexLoginStatus();
    checkToolUpdateOnStartup();
    refreshTailscaleStatus();
    initMobileSupport();
    registerPwaServiceWorker();
    initUiLanguage();
    initFeatureTooltips();
});

function initFileContextMenu() {
    const filesTab = document.getElementById('files-tab');
    if (!filesTab) return;
    filesTab.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();

        const item = event.target.closest('.file-item');
        if (!item) {
            showFileContextMenu(event.clientX, event.clientY, { directory: "." });
            return;
        }

        const path = item.dataset.path;
        const type = item.dataset.type;
        if (!path || !type) return;
        const directory = type === "directory"
            ? path
            : (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ".");
        if (type === "file") {
            currentFilePath = path;
            selectFileTreeItem(path, "file");
        }
        showFileContextMenu(event.clientX, event.clientY, {
            directory,
            targetPath: path,
            targetType: type
        });
    });
}

function restoreSidebarState() {
    const collapsed = localStorage.getItem('latex_sidebar_collapsed') === 'true';
    document.body.classList.toggle('sidebar-collapsed', collapsed);
}

function toggleSidebar() {
    const collapsed = !document.body.classList.contains('sidebar-collapsed');
    document.body.classList.toggle('sidebar-collapsed', collapsed);
    localStorage.setItem('latex_sidebar_collapsed', String(collapsed));
    setTimeout(() => {
        if (editor) editor.refresh();
    }, 220);
}

function loadExpandedFolders() {
    try {
        const stored = JSON.parse(localStorage.getItem(expandedFolderStorageKey) || '[]');
        if (Array.isArray(stored)) {
            return new Set(stored.filter(path => typeof path === 'string'));
        }
    } catch (e) {
        console.warn('Failed to restore expanded folders:', e);
    }
    return new Set();
}

function saveExpandedFolders() {
    localStorage.setItem(expandedFolderStorageKey, JSON.stringify([...expandedFolders]));
}

function setFolderExpanded(path, isExpanded) {
    if (isExpanded) {
        expandedFolders.add(path);
    } else {
        expandedFolders.delete(path);
    }
    saveExpandedFolders();
}

function loadOpenTabs() {
    try {
        const stored = JSON.parse(localStorage.getItem(openTabsStorageKey) || '[]');
        if (Array.isArray(stored)) {
            return stored.filter(path => typeof path === 'string');
        }
    } catch (e) {
        console.warn('Failed to restore open tabs:', e);
    }
    return [];
}

function saveOpenTabs() {
    localStorage.setItem(openTabsStorageKey, JSON.stringify(openTabs));
}

function rememberOpenFile(path) {
    localStorage.setItem(lastFileStorageKey, path);
    if (!openTabs.includes(path)) {
        openTabs.push(path);
    }
    saveOpenTabs();
    renderOpenTabs();
}

const FILE_VIEW_STATE_STORAGE_KEY = 'latex_editor_file_view_state_v1';
let fileViewStateMap = {};
try {
    fileViewStateMap = JSON.parse(localStorage.getItem(FILE_VIEW_STATE_STORAGE_KEY) || '{}') || {};
} catch (_) {
    fileViewStateMap = {};
}
let viewStateSaveTimer = null;

function persistFileViewStateMap() {
    try {
        localStorage.setItem(FILE_VIEW_STATE_STORAGE_KEY, JSON.stringify(fileViewStateMap));
    } catch (_) {
        // ignore storage quota errors
    }
}

function saveCurrentFileViewState() {
    if (!editor || !currentFilePath || editor.getOption('readOnly')) return;
    const cursor = editor.getCursor();
    const scroll = editor.getScrollInfo();
    fileViewStateMap[currentFilePath] = {
        line: cursor.line,
        ch: cursor.ch,
        left: scroll.left,
        top: scroll.top
    };
    persistFileViewStateMap();
}

function scheduleSaveFileViewState() {
    clearTimeout(viewStateSaveTimer);
    viewStateSaveTimer = setTimeout(saveCurrentFileViewState, 250);
}

function restoreFileViewState(path) {
    if (!editor || !path) return;
    const state = fileViewStateMap[path];
    if (!state) return;
    const lastLine = Math.max(0, editor.lineCount() - 1);
    const line = Math.min(Math.max(0, Number(state.line) || 0), lastLine);
    const lineText = editor.getLine(line) || '';
    const ch = Math.min(Math.max(0, Number(state.ch) || 0), lineText.length);
    const left = Number(state.left) || 0;
    const top = Number(state.top) || 0;

    editor.setCursor({ line, ch });
    editor.scrollTo(left, top);
    requestAnimationFrame(() => {
        if (currentFilePath === path && editor) {
            editor.scrollTo(left, top);
        }
    });
}

function toggleLatexComment(cm) {
    const target = cm || editor;
    if (!target || target.getOption('readOnly')) return;
    const doc = target.getDoc();
    const selections = doc.listSelections();
    if (!selections || !selections.length) return;

    target.operation(() => {
        const processedLines = new Set();
        selections.forEach((sel) => {
            const fromLine = Math.min(sel.anchor.line, sel.head.line);
            let toLine = Math.max(sel.anchor.line, sel.head.line);
            const isRange = sel.anchor.line !== sel.head.line || sel.anchor.ch !== sel.head.ch;
            if (isRange && toLine > fromLine) {
                const endPos = sel.anchor.line > sel.head.line ? sel.anchor : sel.head;
                if (endPos.ch === 0) toLine -= 1;
            }

            const lines = [];
            for (let l = fromLine; l <= toLine; l++) {
                if (!processedLines.has(l)) {
                    processedLines.add(l);
                    lines.push(l);
                }
            }
            if (!lines.length) return;

            const nonEmpty = lines.filter((l) => (doc.getLine(l) || '').trim().length > 0);
            const targetLines = nonEmpty.length ? nonEmpty : lines;
            const allCommented = targetLines.every((l) => /^\s*%/.test(doc.getLine(l) || ''));

            if (allCommented) {
                lines.forEach((l) => {
                    const text = doc.getLine(l) || '';
                    const match = text.match(/^(\s*)%( ?)/);
                    if (match) {
                        const startCh = match[1].length;
                        const removeLen = 1 + match[2].length;
                        doc.replaceRange('', { line: l, ch: startCh }, { line: l, ch: startCh + removeLen });
                    }
                });
            } else {
                let minIndent = Infinity;
                targetLines.forEach((l) => {
                    const text = doc.getLine(l) || '';
                    const indentMatch = text.match(/^(\s*)/);
                    minIndent = Math.min(minIndent, indentMatch ? indentMatch[1].length : 0);
                });
                if (!Number.isFinite(minIndent)) minIndent = 0;

                lines.forEach((l) => {
                    const text = doc.getLine(l) || '';
                    if (text.trim().length === 0 && nonEmpty.length > 0) return;
                    const posCh = Math.min(minIndent, text.length);
                    doc.replaceRange('% ', { line: l, ch: posCh });
                });
            }
        });
    });
}

window.onload = () => {
    editorContainer = document.querySelector('.editor-container');
    previewContainer = document.querySelector('.preview-container');
    resizer = document.getElementById('resizer');

    initResizer();
    editor = CodeMirror.fromTextArea(document.getElementById('code-editor'), {
        mode: "stex",
        theme: "nord",
        lineNumbers: true,
        lineWrapping: true,
        extraKeys: {
            "Ctrl-S": function () { saveFile(); },
            "Cmd-S": function () { saveFile(); },
            "Ctrl-F": function () { toggleSearchPanel(true); },
            "Cmd-F": function () { toggleSearchPanel(true); },
            "Ctrl-/": function (cm) { toggleLatexComment(cm); },
            "Cmd-/": function (cm) { toggleLatexComment(cm); },
            "Shift-Ctrl-/": function (cm) { toggleLatexComment(cm); },
            "Shift-Cmd-/": function (cm) { toggleLatexComment(cm); },
            "Ctrl-Enter": function () { compileLatex(); },
            "Cmd-Enter": function () { compileLatex(); },
            "Shift-Ctrl-B": function () { compileLatex(); },
            "Shift-Cmd-B": function () { compileLatex(); }
        }
    });
    editor.getWrapperElement().addEventListener('keydown', (event) => {
        if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
        if (event.code === 'Slash' || event.key === '/' || event.key === '?') {
            event.preventDefault();
            toggleLatexComment(editor);
        }
    });
    document.addEventListener('keydown', (event) => {
        if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && (event.key === 'B' || event.key === 'b')) {
            event.preventDefault();
            compileLatex();
        }
    });
    editor.on('cursorActivity', () => {
        scheduleSaveFileViewState();
        scheduleInlineCitationRefresh();
    });
    editor.on('scroll', scheduleSaveFileViewState);
    window.addEventListener('beforeunload', saveCurrentFileViewState);
    let autoSaveTimeout;

    editor.on('change', () => {
        if (!currentFilePath) return;
        updateOutline();
        scheduleLatexBlockDecorations();
        if (isMarkdownFile(currentFilePath)) {
            renderMarkdownPreview(editor.getValue());
        }
        markCompileStale();
        const btn = document.getElementById('save-btn');
        if (!btn.innerHTML.includes('*')) {
            btn.innerHTML = `<i class="far fa-save"></i> ${t('btnSaveDirty')}`;
            btn.style.backgroundColor = 'var(--error)';
        }
        syncMobileSaveButton(true);
        if (document.getElementById('auto-save-check').checked) {
            clearTimeout(autoSaveTimeout);
            autoSaveTimeout = setTimeout(() => {
                if (!editor.isClean()) {
                    saveFile(true);
                }
            }, 1000);
        }

    });
    const editorWrapper = editor.getWrapperElement();
    initEditorSelectionAutoScroll(editorWrapper);
    editorWrapper.addEventListener('dragover', (event) => {
        if (event.dataTransfer.types.includes('application/x-latex-image-path')) {
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
        }
    });
    editorWrapper.addEventListener('drop', (event) => {
        const imagePath = event.dataTransfer.getData('application/x-latex-image-path');
        if (!imagePath) return;
        event.preventDefault();
        insertExistingImage(imagePath);
    });
    editorWrapper.addEventListener('focusout', () => {
        if (document.getElementById('auto-save-check').checked && !editor.isClean()) {
            saveFile(true);
        }
    });
    renderOpenTabs();
    restoreLastOpenFile();
};

function initEditorSelectionAutoScroll(editorWrapper) {
    const stopAutoScroll = () => {
        if (editorAutoScrollTimer) {
            clearInterval(editorAutoScrollTimer);
            editorAutoScrollTimer = null;
        }
    };

    editorWrapper.addEventListener('mousedown', (event) => {
        if (event.button !== 0) return;
        editorAutoScrollPointerY = event.clientY;
        stopAutoScroll();
        editorAutoScrollTimer = setInterval(() => {
            if (!editor || !editorAutoScrollTimer) return;
            const wrapperRect = editorWrapper.getBoundingClientRect();
            const edgeSize = 54;
            const maxStep = 26;
            let delta = 0;
            if (editorAutoScrollPointerY < wrapperRect.top + edgeSize) {
                delta = -Math.ceil((wrapperRect.top + edgeSize - editorAutoScrollPointerY) / edgeSize * maxStep);
            } else if (editorAutoScrollPointerY > wrapperRect.bottom - edgeSize) {
                delta = Math.ceil((editorAutoScrollPointerY - (wrapperRect.bottom - edgeSize)) / edgeSize * maxStep);
            }
            if (delta) {
                const scrollInfo = editor.getScrollInfo();
                editor.scrollTo(scrollInfo.left, scrollInfo.top + delta);
            }
        }, 24);
    });
    document.addEventListener('mousemove', (event) => {
        editorAutoScrollPointerY = event.clientY;
    });
    document.addEventListener('mouseup', stopAutoScroll);
    window.addEventListener('blur', stopAutoScroll);
}

function getSelectedCreationDirectory(baseDir = null) {
    if (baseDir !== null) return baseDir || ".";
    if (selectedTreeType === "directory" && selectedTreePath) return selectedTreePath;
    if (selectedTreeType === "file" && selectedTreePath) {
        return selectedTreePath.includes('/')
            ? selectedTreePath.slice(0, selectedTreePath.lastIndexOf('/'))
            : ".";
    }
    if (currentFilePath && currentFilePath.includes('/')) {
        return currentFilePath.slice(0, currentFilePath.lastIndexOf('/'));
    }
    return ".";
}

function pathInDirectory(directory, name) {
    const trimmedName = (name || "").trim().replace(/^\/+/, "");
    if (!trimmedName) return "";
    return directory === "." ? trimmedName : `${directory}/${trimmedName}`;
}

function updateMainFileLabel() {
    const label = document.getElementById('main-file-label');
    const mobileLabel = document.getElementById('mobile-main-file-label');
    const text = mainFilePath ? `(${mainFilePath.split('/').pop()})` : t('mainNone');
    if (label) {
        label.textContent = text;
        if (mainFilePath) label.title = mainFilePath;
    }
    if (mobileLabel) {
        mobileLabel.textContent = text;
    }
}

function setAsMainFile() {
    if (!currentFilePath) {
        alert("まずファイルを開いてください。");
        return;
    }
    if (!currentFilePath.endsWith('.tex')) {
        alert("メインのコンパイル対象として設定できるのは .tex ファイルのみです。");
        return;
    }
    mainFilePath = currentFilePath;
    localStorage.setItem('latex_main_file', mainFilePath);
    updateMainFileLabel();
    const compileMainCheck = document.getElementById('compile-main-check');
    if (compileMainCheck) {
        compileMainCheck.checked = true;
    }
    loadFiles();
}

async function loadFiles() {
    const [filesRes, directoriesRes] = await Promise.all([
        fetch('/api/files'),
        fetch('/api/directories')
    ]);
    const files = await filesRes.json();
    const directories = await directoriesRes.json();
    const list = document.getElementById('file-list');
    list.innerHTML = '';

    const showAllFiles = document.getElementById('show-hidden-files').checked;
    const tree = {};
    directories.forEach(path => {
        const parts = path.split('/');
        let currentLevel = tree;
        parts.forEach(part => {
            if (!currentLevel[part]) currentLevel[part] = {};
            currentLevel = currentLevel[part];
        });
    });
    files.forEach(path => {
        const isHidden = path.startsWith('.') || path.includes('/.');
        if (!showAllFiles && (isHidden || !isProjectFile(path))) return;

        const parts = path.split('/');
        let currentLevel = tree;

        parts.forEach((part, index) => {
            if (!currentLevel[part]) {
                currentLevel[part] = index === parts.length - 1 ? null : {};
            }
            currentLevel = currentLevel[part];
        });
    });

    renderTree(tree, list, "");
}

function isProjectFile(path) {
    return /\.(tex|bib|md|markdown|pdf|png|jpe?g|gif|webp|svg)$/i.test(path);
}

function isMarkdownFile(path) {
    return /\.(md|markdown)$/i.test(path);
}

function isEditableFile(path) {
    return /\.(tex|bib|md|markdown)$/i.test(path);
}

function renderTree(node, container, prefix) {
    const items = Object.keys(node).sort((a, b) => {
        const aIsDir = node[a] !== null;
        const bIsDir = node[b] !== null;
        if (aIsDir && !bIsDir) return -1;
        if (!aIsDir && bIsDir) return 1;
        return a.localeCompare(b);
    });

    items.forEach(key => {
        const fullPath = prefix ? prefix + '/' + key : key;
        const isDir = node[key] !== null;

        const li = document.createElement('li');
        const contentDiv = document.createElement('div');
        contentDiv.className = 'file-item';

        if (isDir) {
            contentDiv.innerHTML = `<span class="caret"></span> <span class="icon"><i class="fas fa-folder"></i></span> <span class="file-item-label">${key}</span>`;
            contentDiv.dataset.path = fullPath;
            contentDiv.dataset.type = "directory";
            appendMobileMenuButton(contentDiv, fullPath, "directory");
            contentDiv.onclick = function () {
                selectFileTreeItem(fullPath, "directory");
                const caret = this.querySelector('.caret');
                caret.classList.toggle('caret-down');
                const ul = this.parentElement.querySelector('ul');
                const isExpanded = caret.classList.contains('caret-down');
                if (ul) {
                    ul.style.display = isExpanded ? 'block' : 'none';
                }
                setFolderExpanded(fullPath, isExpanded);
                const folderIcon = this.querySelector('.icon i');
                if (isExpanded) {
                    folderIcon.className = 'fas fa-folder-open';
                } else {
                    folderIcon.className = 'fas fa-folder';
                }
            };
            li.appendChild(contentDiv);
            const ul = document.createElement('ul');
            renderTree(node[key], ul, fullPath);
            if (expandedFolders.has(fullPath)) {
                ul.style.display = 'block';
                contentDiv.querySelector('.caret').classList.add('caret-down');
                contentDiv.querySelector('.icon i').className = 'fas fa-folder-open';
            }
            li.appendChild(ul);
        } else {
            let iconClass = 'far fa-file';
            let extraClass = '';
            if (key.endsWith('.tex')) {
                iconClass = 'far fa-file-alt';
                extraClass = 'tex-file';
            } else if (key.endsWith('.pdf')) {
                iconClass = 'far fa-file-pdf';
            } else if (key.endsWith('.bib')) {
                iconClass = 'fas fa-book';
                extraClass = 'bib-file';
            } else if (isMarkdownFile(key)) {
                iconClass = 'fab fa-markdown';
                extraClass = 'markdown-file';
            } else if (isImageFile(key)) {
                iconClass = 'far fa-file-image';
                extraClass = 'image-file';
            } else if (key.endsWith('.sty') || key.endsWith('.cls')) {
                iconClass = 'fas fa-cog';
            }
            let mainIndicator = '';
            if (fullPath === mainFilePath) {
                extraClass += ' main-file-node';
                mainIndicator = ' <span style="color:#f1c40f;">★</span>';
            }

            contentDiv.innerHTML = `<span class="icon"><i class="${iconClass}"></i></span> <span class="file-item-label">${key}${mainIndicator}</span>`;
            contentDiv.className = `file-item ${extraClass}`;
            contentDiv.dataset.path = fullPath;
            contentDiv.dataset.type = "file";
            appendMobileMenuButton(contentDiv, fullPath, "file");
            contentDiv.onclick = () => openFile(fullPath);
            if (isImageFile(fullPath)) {
                contentDiv.draggable = true;
                contentDiv.title = 'エディタへドラッグして画像を挿入';
                contentDiv.addEventListener('dragstart', (event) => {
                    event.dataTransfer.setData('application/x-latex-image-path', fullPath);
                    event.dataTransfer.effectAllowed = 'copy';
                });
            }
            li.appendChild(contentDiv);
        }
        container.appendChild(li);
    });
}
function expandToPath(path) {
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) {
        expandedFolders.add(parts.slice(0, i).join('/'));
    }
    saveExpandedFolders();
}

function selectFileTreeItem(path, type) {
    selectedTreePath = path;
    selectedTreeType = type;
    document.querySelectorAll('.file-item').forEach(div => {
        div.classList.toggle('active', div.dataset.path === path);
    });
}

function renderOpenTabs() {
    const tabsEl = document.getElementById('open-tabs');
    if (!tabsEl) return;
    tabsEl.innerHTML = '';

    openTabs.forEach(path => {
        const tab = document.createElement('button');
        tab.className = `open-tab${path === currentFilePath ? ' active' : ''}`;
        tab.title = path;
        tab.onclick = () => openFile(path);

        const icon = document.createElement('i');
        icon.className = getFileIconClass(path);
        const label = document.createElement('span');
        label.textContent = path.split('/').pop();

        const close = document.createElement('span');
        close.className = 'tab-close';
        close.textContent = '×';
        close.title = 'Close Tab';
        close.onclick = (event) => {
            event.stopPropagation();
            closeTab(path);
        };

        tab.appendChild(icon);
        tab.appendChild(label);
        tab.appendChild(close);
        tabsEl.appendChild(tab);
    });
}

function setEditorContent(content, { clean = true, clearHistory = true } = {}) {
    editor.setValue(content);
    if (clearHistory) {
        editor.clearHistory();
    }
    if (clean) {
        editor.markClean();
    }
}

function closeTab(path) {
    openTabs = openTabs.filter(tabPath => tabPath !== path);
    saveOpenTabs();
    if (currentFilePath === path) {
        currentFilePath = null;
        const nextPath = openTabs[openTabs.length - 1];
        if (nextPath) {
            openFile(nextPath);
            return;
        }
        localStorage.removeItem(lastFileStorageKey);
        setEditorContent('');
        document.getElementById('current-file').innerHTML = `<i class="far fa-file"></i> <span>${t('noFileSelected')}</span>`;
        document.getElementById('current-file').title = t('noFileSelected');
        updateMobileCurrentFile(null);
        setPreviewMode('pdf');
        document.getElementById('pdf-preview').src = '';
        resetSaveButton();
        setCompileButtonState('idle');
    }
    renderOpenTabs();
}

async function restoreLastOpenFile() {
    const lastPath = localStorage.getItem(lastFileStorageKey);
    if (!lastPath) return;
    try {
        const res = await fetch('/api/files');
        if (!res.ok) return;
        const files = await res.json();
        openTabs = openTabs.filter(path => files.includes(path));
        saveOpenTabs();
        renderOpenTabs();
        if (files.includes(lastPath)) {
            await loadFiles();
            await openFile(lastPath);
        } else {
            localStorage.removeItem(lastFileStorageKey);
        }
    } catch (e) {
        console.warn('Failed to restore last open file:', e);
    }
}

function getFileIconClass(path) {
    const lower = path.toLowerCase();
    if (lower.endsWith('.tex')) return 'far fa-file-alt';
    if (lower.endsWith('.pdf')) return 'far fa-file-pdf';
    if (lower.endsWith('.bib')) return 'fas fa-book';
    if (isMarkdownFile(lower)) return 'fab fa-markdown';
    if (isImageFile(lower)) return 'far fa-file-image';
    if (lower.endsWith('.sty') || lower.endsWith('.cls')) return 'fas fa-cog';
    return 'far fa-file';
}

function setPreviewMode(mode) {
    const pdfPreview = document.getElementById('pdf-preview');
    const mobilePdfViewer = document.getElementById('mobile-pdf-viewer');
    const markdownPreview = document.getElementById('markdown-preview');
    if (!pdfPreview || !markdownPreview) return;
    const isMarkdown = mode === 'markdown';
    pdfPreview.style.display = isMarkdown ? 'none' : '';
    if (mobilePdfViewer) {
        mobilePdfViewer.style.display = isMarkdown ? 'none' : '';
    }
    markdownPreview.style.display = isMarkdown ? 'block' : 'none';
}

function showPreviewPanel() {
    document.getElementById('preview-panel')?.classList.add('active');
    document.getElementById('codex-panel')?.classList.remove('active');
    document.getElementById('preview-mode-pdf-btn')?.classList.add('active');
    document.getElementById('preview-mode-codex-btn')?.classList.remove('active');
}

function showCodexPanel() {
    document.getElementById('preview-panel')?.classList.remove('active');
    document.getElementById('codex-panel')?.classList.add('active');
    document.getElementById('preview-mode-pdf-btn')?.classList.remove('active');
    document.getElementById('preview-mode-codex-btn')?.classList.add('active');
    if (isMobileViewport() && document.body.dataset.mobilePane !== 'codex') {
        setMobilePane('codex');
    }
    refreshCodexLoginStatus();
    document.getElementById('codex-input')?.focus();
}

function appendCodexMessage(role, text) {
    const messages = document.getElementById('codex-messages');
    if (!messages) return;
    const item = document.createElement('div');
    item.className = `codex-message ${role}`;
    item.textContent = text;
    messages.appendChild(item);
    messages.scrollTop = messages.scrollHeight;
}

function setCodexRunning(running) {
    isCodexRunning = running;
    const sendBtn = document.getElementById('codex-send-btn');
    const input = document.getElementById('codex-input');
    if (sendBtn) {
        sendBtn.disabled = running;
        sendBtn.innerHTML = running
            ? '<i class="fas fa-spinner"></i>'
            : '<i class="fas fa-paper-plane"></i>';
    }
    if (input) input.disabled = running;
}

function setCodexLoginUi(data) {
    const status = document.getElementById('codex-login-status');
    const loginPanel = document.getElementById('codex-login-panel');
    const loginBtn = document.getElementById('codex-login-btn');
    codexLoginUrl = data.login_url || codexLoginUrl || "";

    if (status) {
        if (data.logged_in) {
            status.textContent = 'Codex: logged in';
            status.className = 'codex-login-ok';
        } else if (data.login_status === 'pending') {
            status.textContent = 'Codex: login pending';
            status.className = 'codex-login-pending';
        } else {
            status.textContent = 'Codex: login required';
            status.className = 'codex-login-required';
        }
    }
    if (loginBtn) {
        loginBtn.style.display = data.logged_in ? 'none' : 'inline-flex';
    }
    if (loginPanel) {
        loginPanel.style.display = (!data.logged_in && codexLoginUrl) ? 'flex' : 'none';
    }
    if (data.login_status === 'pending' && !data.logged_in) {
        startCodexLoginPolling();
    } else {
        stopCodexLoginPolling();
    }
}

async function refreshCodexLoginStatus() {
    try {
        const res = await fetch('/api/codex/login/status');
        if (!res.ok) return;
        setCodexLoginUi(await res.json());
    } catch (error) {
        console.warn('Failed to refresh Codex login status:', error);
    }
}

function startCodexLoginPolling() {
    if (codexLoginPollTimer) return;
    codexLoginPollTimer = setInterval(refreshCodexLoginStatus, 3000);
}

function stopCodexLoginPolling() {
    if (!codexLoginPollTimer) return;
    clearInterval(codexLoginPollTimer);
    codexLoginPollTimer = null;
}

async function startCodexLogin() {
    showCodexPanel();
    appendCodexMessage('assistant', 'Codexログインを開始します。開いたタブでChatGPTにログインしてください。');
    const loginWindow = window.open('', '_blank');
    try {
        const res = await fetch('/api/codex/login/start', { method: 'POST' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || 'Codex login failed');
        setCodexLoginUi(data);
        if (data.login_url) {
            if (loginWindow) {
                loginWindow.opener = null;
                loginWindow.location.replace(data.login_url);
            } else {
                window.open(data.login_url, '_blank', 'noopener,noreferrer');
            }
        } else if (loginWindow) {
            loginWindow.close();
        }
        if (data.login_url) {
            appendCodexMessage('assistant', 'ログインページを開きました。認証後、Codex: logged in になるまで待ってください。');
        } else {
            appendCodexMessage('assistant', data.login_output || 'ログイン情報の取得を待っています。');
        }
    } catch (error) {
        if (loginWindow) loginWindow.close();
        appendCodexMessage('error', String(error.message || error));
    }
}

function openCodexLoginUrl() {
    if (!codexLoginUrl) {
        startCodexLogin();
        return;
    }
    window.open(codexLoginUrl, '_blank', 'noopener,noreferrer');
}

async function reloadCurrentFileFromDisk(pathToReload) {
    if (!pathToReload || !isEditableFile(pathToReload)) return;
    const res = await fetch(`/api/files/${encodeFilePath(pathToReload)}`);
    if (!res.ok) return;
    const data = await res.json();
    if (currentFilePath !== pathToReload) return;
    setEditorContent(data.content);
    if (isMarkdownFile(pathToReload)) {
        renderMarkdownPreview(data.content);
    } else {
        updateOutline();
        markCompileStale();
    }
    resetSaveButton();
}

function parseSseChunk(buffer, onEvent) {
    const parts = buffer.split('\n\n');
    const rest = parts.pop();
    parts.forEach(part => {
        let eventName = 'message';
        const dataLines = [];
        part.split('\n').forEach(line => {
            if (line.startsWith('event:')) {
                eventName = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trimStart());
            }
        });
        if (!dataLines.length) return;
        try {
            onEvent(eventName, JSON.parse(dataLines.join('\n')));
        } catch (error) {
            onEvent('log', { message: dataLines.join('\n') });
        }
    });
    return rest;
}

async function sendCodexMessage() {
    if (isCodexRunning) return;
    const input = document.getElementById('codex-input');
    const message = input?.value.trim();
    if (!message) return;

    showCodexPanel();
    appendCodexMessage('user', message);
    input.value = '';
    if (currentFilePath && isEditableFile(currentFilePath) && !editor.isClean()) {
        await saveFile(true);
    }

    setCodexRunning(true);
    const fileBeforeCodex = currentFilePath;
    const responseMessage = appendCodexStreamingMessage();
    try {
        const cursorLine = editor ? editor.getCursor().line + 1 : 1;
        const res = await fetch('/api/codex/chat-stream', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message,
                current_file: currentFilePath,
                cursor_line: cursorLine
            })
        });
        if (!res.ok) {
            const data = await res.json();
            throw new Error(data.detail || 'Codex request failed');
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let shouldReload = false;
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            buffer = parseSseChunk(buffer, (eventName, data) => {
                if (eventName === 'log' || eventName === 'status') {
                    appendCodexStreamingText(responseMessage, data.message);
                } else if (eventName === 'done') {
                    shouldReload = true;
                    appendCodexStreamingText(responseMessage, data.message || 'Codexの処理が完了しました。');
                } else if (eventName === 'auth_required') {
                    appendCodexStreamingText(responseMessage, data.message);
                    refreshCodexLoginStatus();
                } else if (eventName === 'error') {
                    appendCodexStreamingText(responseMessage, data.message);
                }
            });
        }
        if (shouldReload) {
            await loadFiles();
            await reloadCurrentFileFromDisk(fileBeforeCodex);
            await refreshCodexLoginStatus();
        }
    } catch (error) {
        appendCodexMessage('error', String(error.message || error));
    } finally {
        setCodexRunning(false);
        input?.focus();
    }
}

function appendCodexStreamingMessage() {
    const messages = document.getElementById('codex-messages');
    if (!messages) return null;
    const item = document.createElement('div');
    item.className = 'codex-message assistant codex-streaming';
    item.textContent = '';
    messages.appendChild(item);
    messages.scrollTop = messages.scrollHeight;
    return item;
}

function appendCodexStreamingText(item, text) {
    if (!item || !text) return;
    item.textContent += item.textContent ? `\n${text}` : text;
    const messages = document.getElementById('codex-messages');
    if (messages) messages.scrollTop = messages.scrollHeight;
}

function renderMarkdownPreview(markdown) {
    const preview = document.getElementById('markdown-preview');
    if (!preview) return;
    preview.innerHTML = markdownToHtml(markdown);
}

function markdownToHtml(markdown) {
    const lines = markdown.replace(/\r\n/g, '\n').split('\n');
    const html = [];
    let inCode = false;
    let inList = false;
    let paragraph = [];

    const flushParagraph = () => {
        if (!paragraph.length) return;
        html.push(`<p>${renderInlineMarkdown(paragraph.join(' '))}</p>`);
        paragraph = [];
    };
    const closeList = () => {
        if (!inList) return;
        html.push('</ul>');
        inList = false;
    };

    lines.forEach(line => {
        if (line.trim().startsWith('```')) {
            flushParagraph();
            closeList();
            if (inCode) {
                html.push('</code></pre>');
                inCode = false;
            } else {
                html.push('<pre><code>');
                inCode = true;
            }
            return;
        }

        if (inCode) {
            html.push(escapeHtml(line) + '\n');
            return;
        }

        const trimmed = line.trim();
        if (!trimmed) {
            flushParagraph();
            closeList();
            return;
        }

        const heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
        if (heading) {
            flushParagraph();
            closeList();
            const level = heading[1].length;
            html.push(`<h${level}>${renderInlineMarkdown(heading[2])}</h${level}>`);
            return;
        }

        const listItem = trimmed.match(/^[-*]\s+(.+)$/);
        if (listItem) {
            flushParagraph();
            if (!inList) {
                html.push('<ul>');
                inList = true;
            }
            html.push(`<li>${renderInlineMarkdown(listItem[1])}</li>`);
            return;
        }

        paragraph.push(trimmed);
    });

    flushParagraph();
    closeList();
    if (inCode) {
        html.push('</code></pre>');
    }
    return html.join('\n');
}

function renderInlineMarkdown(text) {
    return escapeHtml(text)
        .replace(/`([^`]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
}

function escapeHtml(text) {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

async function openFile(path) {
    saveCurrentFileViewState();
    clearGitDiffHighlighting();
    if (currentFilePath === path) {
        renderOpenTabs();
        return;
    }

    if (isImageFile(path)) {
        editor.setOption('readOnly', true);
        editor.setOption('mode', 'text/plain');
        setEditorContent("--- Image Preview ---");
        currentFilePath = path;
        const currentFileEl = document.getElementById('current-file');
        currentFileEl.innerHTML = `<i class="far fa-file-image"></i> <span>${path}</span>`;
        currentFileEl.title = path;
        updateMobileCurrentFile(path);

        setPreviewMode('pdf');
        setPdfPreviewSource(`/api/raw/${encodeFilePath(path)}?t=${new Date().getTime()}`, { type: 'image' });
        rememberOpenFile(path);
        updateActiveFileInTree(path);
        updateButtonStates(path);
        resetSaveButton();
        setCompileButtonState('idle');
        if (isMobileViewport()) setMobilePane('pdf');
        return;
    }

    if (path.endsWith('.pdf')) {
        editor.setOption('readOnly', true);
        editor.setOption('mode', 'text/plain');
        setEditorContent("--- PDF Preview ---");
        currentFilePath = path;
        const currentFileEl = document.getElementById('current-file');
        currentFileEl.innerHTML = `<i class="far fa-file-pdf"></i> <span>${path}</span>`;
        currentFileEl.title = path;
        updateMobileCurrentFile(path);

        setPreviewMode('pdf');
        setPdfPreviewSource(`/pdf?file=${encodeURIComponent(path)}&t=${new Date().getTime()}`, { type: 'pdf' });
        rememberOpenFile(path);
        updateButtonStates(path);
        updateActiveFileInTree(path);
        resetSaveButton();
        setCompileButtonState('idle');
        if (isMobileViewport()) setMobilePane('pdf');

        return;
    }

    const res = await fetch(`/api/files/${encodeFilePath(path)}`);
    if (res.ok) {
        const data = await res.json();
        editor.setOption('readOnly', false);
        editor.setOption('mode', path.endsWith('.bib') ? 'text/plain' : (isMarkdownFile(path) ? 'markdown' : 'stex'));
        setEditorContent(data.content);
        currentFilePath = path;
        restoreFileViewState(path);
        scheduleLatexBlockDecorations(true);
        loadCitationNumbersAndRefresh();
        const currentFileEl = document.getElementById('current-file');
        currentFileEl.innerHTML = `<i class="${getFileIconClass(path)}"></i> <span>${path}</span>`;
        currentFileEl.title = path;
        updateMobileCurrentFile(path);
        if (isMarkdownFile(path)) {
            setPreviewMode('markdown');
            renderMarkdownPreview(data.content);
        } else {
            setPreviewMode('pdf');
        }
        rememberOpenFile(path);
        updateActiveFileInTree(path);
        resetSaveButton();
        setCompileButtonState(path.endsWith('.tex') ? 'idle' : 'idle');

        updateButtonStates(path);
        if (isMobileViewport() && document.body.dataset.mobilePane === 'files') {
            setMobilePane('editor');
        }
    } else {
        alert('Failed to load file');
    }
}

function updateActiveFileInTree(path) {
    selectedTreePath = path;
    selectedTreeType = "file";
    document.querySelectorAll('.file-item').forEach(div => {
        div.classList.remove('active');
        if (div.dataset.path === path) {
            div.classList.add('active');
            let parentUl = div.parentElement.parentElement;
            while (parentUl && parentUl.tagName === 'UL' && parentUl.id !== 'file-list') {
                parentUl.style.display = 'block';
                if (parentUl.parentElement && parentUl.parentElement.querySelector('.caret')) {
                    parentUl.parentElement.querySelector('.caret').classList.add('caret-down');
                    const folderItem = parentUl.parentElement.querySelector('.file-item');
                    const folderIcon = parentUl.parentElement.querySelector('.icon i');
                    if (folderItem?.dataset.path) {
                        expandedFolders.add(folderItem.dataset.path);
                    }
                    if (folderIcon) {
                        folderIcon.className = 'fas fa-folder-open';
                    }
                }
                parentUl = parentUl.parentElement.parentElement;
            }
            saveExpandedFolders();
        }
    });
}

function resetSaveButton() {
    const btn = document.getElementById('save-btn');
    btn.innerHTML = `<i class="far fa-save"></i> ${t('btnSave')}`;
    btn.style.backgroundColor = 'var(--primary)';
    btn.style.color = 'white';
    syncMobileSaveButton(false);
}

function showFileContextMenu(x, y, options = {}) {
    const menu = document.getElementById('file-context-menu');
    if (!menu) return;
    contextDirectory = options.directory || ".";
    contextTargetPath = options.targetPath || null;
    contextTargetType = options.targetType || null;
    menu.querySelectorAll('[data-needs-file]').forEach(button => {
        const enabled = contextTargetType === "file";
        button.disabled = !enabled;
        button.style.display = enabled ? 'flex' : 'none';
    });
    menu.querySelectorAll('[data-needs-target]').forEach(button => {
        const enabled = Boolean(contextTargetPath);
        button.disabled = !enabled;
        button.style.display = enabled ? 'flex' : 'none';
    });
    menu.style.display = 'block';

    const rect = menu.getBoundingClientRect();
    const nextX = Math.min(x, window.innerWidth - rect.width - 8);
    const nextY = Math.min(y, window.innerHeight - rect.height - 8);
    menu.style.left = `${Math.max(8, nextX)}px`;
    menu.style.top = `${Math.max(8, nextY)}px`;
}

function hideFileContextMenu() {
    const menu = document.getElementById('file-context-menu');
    if (menu) menu.style.display = 'none';
}

function isImageFile(path) {
    return /\.(png|jpg|jpeg|gif|webp|svg)$/i.test(path);
}

function updateButtonStates(path) {
    const actionButtons = Array.from(document.querySelectorAll('.toolbar-group button'));
    const refBtn = actionButtons.find(btn => btn.getAttribute('data-tip') === 'addRef' || btn.innerText.includes('+Ref'));
    const setMainBtn = document.getElementById('set-main-btn');
    const alwaysEnabledIds = new Set([
        'codex-toggle-btn',
        'info-guide-btn',
        'lang-toggle-btn',
        'build-log-toggle-btn',
        'save-btn'
    ]);
    const alwaysEnabledTips = new Set(['search', 'git', 'update', 'guide', 'langToggle', 'codex']);
    const isAlwaysEnabled = (btn) =>
        alwaysEnabledIds.has(btn.id) || alwaysEnabledTips.has(btn.getAttribute('data-tip') || '');
    if (path.endsWith('.bib')) {
        actionButtons.forEach(btn => {
            if (isAlwaysEnabled(btn)) {
                btn.disabled = false;
                btn.style.opacity = '1';
                btn.style.cursor = 'pointer';
                btn.title = btn.getAttribute('data-original-title') || btn.title;
                return;
            }
            if (btn === refBtn) {
                btn.disabled = false;
                btn.style.opacity = '1';
                btn.style.cursor = 'pointer';
                btn.title = "参考文献エントリを追加します";
            } else {
                if (!btn.getAttribute('data-original-title')) {
                    btn.setAttribute('data-original-title', btn.title);
                }
                btn.disabled = true;
                btn.style.opacity = '0.4';
                btn.style.cursor = 'not-allowed';
                btn.title = ".bibファイルでは使用できません";
            }
        });
        if (setMainBtn) {
            setMainBtn.disabled = true;
            setMainBtn.style.opacity = '0.4';
            setMainBtn.style.cursor = 'not-allowed';
            setMainBtn.title = ".bibファイルはメインに設定できません";
        }
    } else if (path.endsWith('.pdf') || isImageFile(path)) {
        actionButtons.forEach(btn => {
            if (isAlwaysEnabled(btn)) {
                btn.disabled = false;
                btn.style.opacity = '1';
                btn.style.cursor = 'pointer';
                btn.title = btn.getAttribute('data-original-title') || btn.title;
                return;
            }
            if (!btn.getAttribute('data-original-title')) {
                btn.setAttribute('data-original-title', btn.title);
            }
            btn.disabled = true;
            btn.style.opacity = '0.4';
            btn.style.cursor = 'not-allowed';
            btn.title = "プレビューファイルでは使用できません";
        });
        if (setMainBtn) {
            setMainBtn.disabled = true;
            setMainBtn.style.opacity = '0.4';
            setMainBtn.style.cursor = 'not-allowed';
            setMainBtn.title = "プレビューファイルはメインに設定できません";
        }
    } else if (isMarkdownFile(path)) {
        actionButtons.forEach(btn => {
            const isAllowed = btn.id === 'save-btn' || btn.innerText.includes('Search') || isAlwaysEnabled(btn);
            if (!btn.getAttribute('data-original-title')) {
                btn.setAttribute('data-original-title', btn.title);
            }
            btn.disabled = !isAllowed;
            btn.style.opacity = isAllowed ? '1' : '0.4';
            btn.style.cursor = isAllowed ? 'pointer' : 'not-allowed';
            btn.title = isAllowed ? (btn.getAttribute('data-original-title') || btn.title) : "Markdownファイルでは使用できません";
        });
        if (setMainBtn) {
            setMainBtn.disabled = true;
            setMainBtn.style.opacity = '0.4';
            setMainBtn.style.cursor = 'not-allowed';
            setMainBtn.title = "Markdownファイルはメインに設定できません";
        }
    }
    else {
        actionButtons.forEach(btn => {
            if (btn === refBtn) {
                const enabled = path.endsWith('.tex');
                btn.disabled = !enabled;
                btn.style.opacity = enabled ? '1' : '0.4';
                btn.style.cursor = enabled ? 'pointer' : 'not-allowed';
                btn.title = enabled
                    ? "BibTeXまたは直接記述で引用を追加します"
                    : ".texまたは.bibファイルで使用できます";
            } else {
                btn.disabled = false;
                btn.style.opacity = '1';
                btn.style.cursor = 'pointer';
                btn.title = btn.getAttribute('data-original-title') || btn.title;
            }
        });

        if (setMainBtn) {
            if (path.endsWith('.tex')) {
                setMainBtn.disabled = false;
                setMainBtn.style.opacity = '1';
                setMainBtn.style.cursor = 'pointer';
                setMainBtn.title = "このファイルをメインのコンパイル対象に設定します";
            } else {
                setMainBtn.disabled = true;
                setMainBtn.style.opacity = '0.4';
                setMainBtn.style.cursor = 'not-allowed';
                setMainBtn.title = ".texファイル以外はメインに設定できません";
            }
        }
    }
}

function initResizer() {
    let isResizing = false;

    resizer.addEventListener('mousedown', (e) => {
        isResizing = true;
        document.body.style.cursor = 'col-resize';
        document.getElementById('pdf-preview').style.pointerEvents = 'none';
        if (editor) editor.refresh();
        document.addEventListener('mousemove', handleMouseMove);
        document.addEventListener('mouseup', stopResizing);
    });

    function handleMouseMove(e) {
        if (!isResizing) return;

        const sidebarWidth = document.querySelector('.sidebar').offsetWidth;
        const availableWidth = document.querySelector('.container').offsetWidth - sidebarWidth - resizer.offsetWidth;
        const minEditorWidth = availableWidth < 680 ? 260 : 360;
        const minPreviewWidth = availableWidth < 680 ? 220 : 320;
        const nextEditorWidth = Math.min(Math.max(e.clientX - sidebarWidth, minEditorWidth), availableWidth - minPreviewWidth);
        const nextPreviewWidth = availableWidth - nextEditorWidth;

        editorContainer.style.flex = `0 0 ${nextEditorWidth}px`;
        previewContainer.style.flex = `0 0 ${nextPreviewWidth}px`;
        if (editor) editor.refresh();
    }

    function stopResizing() {
        isResizing = false;
        document.body.style.cursor = 'default';
        document.getElementById('pdf-preview').style.pointerEvents = 'auto';
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', stopResizing);
        if (editor) editor.refresh();
    }
}

async function saveFile(silent = false) {
    if (!currentFilePath) return;
    if (!isEditableFile(currentFilePath)) {
        console.warn(`Skipping save for non-editable file: ${currentFilePath}`);
        return;
    }
    const content = editor.getValue();
    const res = await fetch(`/api/files/${encodeFilePath(currentFilePath)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: currentFilePath, content: content })
    });
    if (res.ok) {
        editor.markClean();
        if (currentFilePath.endsWith('.tex') && document.getElementById('auto-compile-check').checked && !isCompiling) {
            compileLatex();
        }

        if (!silent) {
            console.log('Saved manually');
            const btn = document.getElementById('save-btn');
            btn.innerHTML = `<i class="fas fa-check"></i> ${t('btnSaved')}`;
            btn.style.backgroundColor = 'var(--success)';
            syncMobileSaveButton(false);
            setTimeout(() => {
                btn.innerHTML = `<i class="far fa-save"></i> ${t('btnSave')}`;
                btn.style.backgroundColor = 'var(--primary)';
            }, 1000);
        } else {
            const btn = document.getElementById('save-btn');
            if (btn.innerHTML.includes('*')) {
                btn.innerHTML = `<i class="far fa-save"></i> ${t('btnSave')}`;
                btn.style.backgroundColor = 'var(--primary)';
            }
            syncMobileSaveButton(false);
        }
    } else {
        if (!silent) alert('Failed to save');
    }
}

let lastCompileResult = null;
let pendingCompileAfterCurrent = false;

function renderCompileResultPanel(data) {
    lastCompileResult = data;
    const summaryEl = document.getElementById('compile-summary');
    const detailsEl = document.getElementById('compile-details');
    const logContent = document.getElementById('log-content');
    const badgeEl = document.getElementById('build-log-badge');

    const status = data.status || 'error';
    const warnCount = Number(data.warning_count || (Array.isArray(data.warnings) ? data.warnings.length : 0));
    const exitText = data.timed_out ? 'timeout' : (data.returncode !== undefined && data.returncode !== null ? data.returncode : '-');
    const durationText = typeof data.duration_sec === 'number' ? `${data.duration_sec.toFixed(2)}s` : '-';
    const engineText = data.engine || '-';
    const rcText = data.latexmkrc || '-';

    if (badgeEl) {
        if (status === 'timeout') badgeEl.textContent = 'ログ (Timeout)';
        else if (status !== 'success') badgeEl.textContent = 'ログ (Error)';
        else if (warnCount > 0) badgeEl.textContent = `ログ (警告 ${warnCount})`;
        else badgeEl.textContent = 'ログ (OK)';
    }

    if (summaryEl) {
        let badgeCls = 'ok';
        let badgeLabel = 'コンパイル成功';
        if (status === 'timeout') {
            badgeCls = 'err';
            badgeLabel = 'タイムアウト';
        } else if (status !== 'success') {
            badgeCls = 'err';
            badgeLabel = 'コンパイル失敗';
        } else if (warnCount > 0) {
            badgeCls = 'warn';
            badgeLabel = `警告付き成功 (${warnCount}件)`;
        }

        const pdfInfo = data.pdf_info || {};
        let pdfChip = '';
        if (status === 'success') {
            pdfChip = pdfInfo.up_to_date && !pdfInfo.rebuilt
                ? `PDF: 最新 (${pdfInfo.size || 0}B)`
                : `PDF: 生成済み (${pdfInfo.size || 0}B)`;
        } else if (pdfInfo.previous_pdf_exists) {
            pdfChip = 'PDF: 前回の結果を保持';
        } else {
            pdfChip = 'PDF: 未生成';
        }

        let html = `
            <div class="compile-meta-row">
                <span class="compile-badge ${badgeCls}">${escapeHtml(badgeLabel)}</span>
                <span class="compile-meta-chip">終了コード: ${escapeHtml(String(exitText))}</span>
                <span class="compile-meta-chip">エンジン: ${escapeHtml(engineText)} (${escapeHtml(rcText)})</span>
                <span class="compile-meta-chip">時間: ${escapeHtml(durationText)}</span>
                <span class="compile-meta-chip">${escapeHtml(pdfChip)}</span>
            </div>
        `;
        if (Array.isArray(data.error_summary) && data.error_summary.length) {
            html += `<div class="compile-summary-block err"><strong>エラー概要</strong>\n${escapeHtml(data.error_summary.join('\n'))}</div>`;
        }
        if (Array.isArray(data.warnings) && data.warnings.length) {
            const previewWarnings = data.warnings.slice(0, 8).join('\n');
            const more = data.warnings.length > 8 ? `\n... 他 ${data.warnings.length - 8} 件` : '';
            html += `<div class="compile-summary-block warn"><strong>警告概要 (${data.warnings.length}件)</strong>\n${escapeHtml(previewWarnings + more)}</div>`;
        }
        summaryEl.innerHTML = html;
        summaryEl.style.display = 'block';
    }

    if (detailsEl) {
        const isError = status !== 'success';
        const latexmkText = [
            data.command ? `$ ${data.command}` : '',
            data.cwd ? `(cwd: ${data.cwd})` : '',
            '',
            '--- stdout ---',
            (data.stdout || '').trim() || '(empty)',
            '',
            '--- stderr ---',
            (data.stderr || '').trim() || '(empty)'
        ].join('\n');

        let detailsHtml = `
            <details ${isError ? 'open' : ''}>
                <summary>latexmk 実行ログ（コマンド / stdout / stderr）</summary>
                <pre>${escapeHtml(latexmkText)}</pre>
            </details>
        `;
        if (data.bib_log && data.bib_log.trim()) {
            detailsHtml += `
                <details ${isError ? 'open' : ''}>
                    <summary>BibTeX / Biber ログ (.blg)</summary>
                    <pre>${escapeHtml(data.bib_log.trim())}</pre>
                </details>
            `;
        }
        if (data.tex_log && data.tex_log.trim()) {
            detailsHtml += `
                <details>
                    <summary>TeX エンジンログ (.log)</summary>
                    <pre>${escapeHtml(data.tex_log.trim())}</pre>
                </details>
            `;
        }
        detailsEl.innerHTML = detailsHtml;
        detailsEl.style.display = 'flex';
    }

    if (logContent) {
        logContent.textContent = data.logs || '';
        logContent.style.display = 'none';
    }
}

function toggleBuildLogPanel() {
    const logContainer = document.getElementById('log-container');
    if (!logContainer) return;
    const isHidden = logContainer.style.display === 'none' || logContainer.style.display === '';
    logContainer.style.display = isHidden ? 'block' : 'none';
}

async function compileLatex(options = {}) {
    if (isCompiling) {
        pendingCompileAfterCurrent = true;
        return;
    }
    isCompiling = true;
    pendingCompileAfterCurrent = false;

    const btn = document.getElementById('compile-btn');
    const logArea = document.getElementById('log-content');
    const compileMain = document.getElementById('compile-main-check').checked;
    let targetFile = currentFilePath;
    if (compileMain && mainFilePath) {
        targetFile = mainFilePath;
    }

    if (!targetFile || !targetFile.endsWith('.tex')) {
        if (!targetFile) alert("Please open a file or set a Main File.");
        else console.warn(`Skipping compilation for non-tex file: ${targetFile}`);
        isCompiling = false;
        return;
    }
    if (currentFilePath && !editor.isClean()) {
        await saveFile(true);
    }

    const cursorLine = editor.getCursor().line + 1;
    const sourceFile = currentFilePath && currentFilePath.endsWith('.tex')
        ? currentFilePath
        : targetFile;

    setCompileButtonState('compiling');
    btn.disabled = true;
    if (logArea) logArea.textContent = 'Compiling...';

    try {
        const res = await fetch('/api/compile', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                filename: targetFile,
                source_filename: sourceFile,
                line: cursorLine,
                force: Boolean(options.force)
            })
        });
        const data = await res.json();

        btn.disabled = false;
        const tsGuide = document.getElementById('troubleshooting-guide');
        const logContainer = document.getElementById('log-container');
        const staleBanner = document.getElementById('stale-pdf-banner');

        renderCompileResultPanel(data);

        if (data.status === 'success') {
            setCompileButtonState('compiled');
            loadCitationNumbersAndRefresh();
            if (tsGuide) tsGuide.style.display = 'none';
            if (staleBanner) staleBanner.style.display = 'none';
            if (data.pdf_path) {
                const pageHash = data.page ? `#page=${data.page}` : '';
                const pdfUrl = `/pdf?file=${encodeURIComponent(data.pdf_path)}&t=${new Date().getTime()}${pageHash}`;
                setPdfPreviewSource(pdfUrl, { type: 'pdf', page: data.page || 1 });
                if (isMobileViewport() && document.body.dataset.mobilePane !== 'pdf') {
                    const badge = document.getElementById('mobile-pdf-badge');
                    if (badge) badge.style.display = 'block';
                }
            }
        } else {
            setCompileButtonState('error');
            if (tsGuide) tsGuide.style.display = 'block';
            if (logContainer) logContainer.style.display = 'block';
            if (staleBanner) {
                const hasPrev = Boolean(data.pdf_info && data.pdf_info.previous_pdf_exists);
                staleBanner.style.display = hasPrev ? 'flex' : 'none';
            }
        }
    } catch (e) {
        setCompileButtonState('error');
        btn.disabled = false;
        alert('Error compiling: ' + e);
    } finally {
        isCompiling = false;
        if (pendingCompileAfterCurrent) {
            pendingCompileAfterCurrent = false;
            setTimeout(() => compileLatex(), 150);
        }
    }
}

let currentCompileButtonState = 'idle';

function setCompileButtonState(state) {
    currentCompileButtonState = state || 'idle';
    const btn = document.getElementById('compile-btn');
    btn.classList.remove('compiling', 'compiled', 'compile-error', 'compile-stale');
    syncMobileCompileButton(state);

    if (state === 'compiling') {
        btn.classList.add('compiling');
        btn.innerHTML = `<i class="fas fa-spinner"></i> ${t('btnCompiling')}`;
        return;
    }

    if (state === 'compiled') {
        btn.classList.add('compiled');
        btn.innerHTML = `<i class="fas fa-check"></i> ${t('btnCompiled')}`;
        setTimeout(() => {
            if (!isCompiling) {
                currentCompileButtonState = 'idle';
                btn.classList.remove('compiled');
                btn.innerHTML = `<i class="fas fa-play"></i> ${t('btnCompile')}`;
            }
        }, 1600);
        return;
    }

    if (state === 'error') {
        btn.classList.add('compile-error');
        btn.innerHTML = `<i class="fas fa-exclamation-triangle"></i> ${t('btnCompileFailed')}`;
        return;
    }

    btn.innerHTML = `<i class="fas fa-play"></i> ${t('btnCompile')}`;
}

function markCompileStale() {
    if (isCompiling || !currentFilePath || !currentFilePath.endsWith('.tex')) return;
    currentCompileButtonState = 'stale';
    const btn = document.getElementById('compile-btn');
    btn.classList.remove('compiled', 'compile-error');
    btn.classList.add('compile-stale');
    btn.innerHTML = `<i class="fas fa-play"></i> ${t('btnCompileDirty')}`;
    syncMobileCompileButton('stale');
}

function encodeFilePath(path) {
    return path.split('/').map(part => encodeURIComponent(part)).join('/');
}



function toggleLogs() {
    const logContainer = document.getElementById('log-container');
    logContainer.style.display = 'none';
}

async function copyLogs() {
    const text = (lastCompileResult && lastCompileResult.logs)
        || document.getElementById('log-content')?.textContent
        || '';
    if (!text) return;
    try {
        await navigator.clipboard.writeText(text);
    } catch (e) {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
    }
}

function toggleSearchPanel(forceOpen = false) {
    const panel = document.getElementById('search-panel');
    const shouldOpen = forceOpen || panel.style.display === 'none' || panel.style.display === '';
    panel.style.display = shouldOpen ? 'flex' : 'none';
    if (shouldOpen) {
        document.getElementById('search-input').focus();
        runSearch();
    } else {
        clearSearchMarks();
    }
}

function runSearch() {
    clearSearchMarks();
    searchMatches = [];
    currentSearchIndex = -1;

    const query = document.getElementById('search-input').value;
    if (!query) {
        updateSearchStatus();
        return;
    }

    const text = editor.getValue();
    let start = 0;
    while (true) {
        const index = text.indexOf(query, start);
        if (index === -1) break;
        const from = editor.posFromIndex(index);
        const to = editor.posFromIndex(index + query.length);
        searchMatches.push({ from, to });
        searchMarks.push(editor.markText(from, to, { className: 'search-match' }));
        start = index + query.length;
    }

    if (searchMatches.length) {
        currentSearchIndex = 0;
        highlightCurrentSearch();
    }
    updateSearchStatus();
}

function clearSearchMarks() {
    searchMarks.forEach(mark => mark.clear());
    searchMarks = [];
}

function highlightCurrentSearch() {
    searchMarks.forEach((mark, index) => {
        mark.clear();
        const match = searchMatches[index];
        searchMarks[index] = editor.markText(match.from, match.to, {
            className: index === currentSearchIndex ? 'search-match current' : 'search-match'
        });
    });

    const match = searchMatches[currentSearchIndex];
    if (match) {
        editor.setSelection(match.from, match.to);
        editor.scrollIntoView(match.from, 80);
    }
    updateSearchStatus();
}

function updateSearchStatus() {
    const total = searchMatches.length;
    const current = total ? currentSearchIndex + 1 : 0;
    document.getElementById('search-status').textContent = `${current}/${total}`;
}

function findNext() {
    if (!searchMatches.length) return;
    currentSearchIndex = (currentSearchIndex + 1) % searchMatches.length;
    highlightCurrentSearch();
}

function findPrevious() {
    if (!searchMatches.length) return;
    currentSearchIndex = (currentSearchIndex - 1 + searchMatches.length) % searchMatches.length;
    highlightCurrentSearch();
}

function replaceCurrent() {
    if (!searchMatches.length || currentSearchIndex < 0) return;
    const replacement = document.getElementById('replace-input').value;
    const match = searchMatches[currentSearchIndex];
    editor.replaceRange(replacement, match.from, match.to);
    runSearch();
}

function replaceAll() {
    const query = document.getElementById('search-input').value;
    if (!query) return;
    const replacement = document.getElementById('replace-input').value;
    editor.setValue(editor.getValue().split(query).join(replacement));
    runSearch();
}

function triggerUpload(baseDir = null) {
    uploadDirectory = baseDir;
    document.getElementById('file-upload').click();
}

async function createFilePrompt(baseDir = null) {
    const targetDir = getSelectedCreationDirectory(baseDir);
    const filename = prompt(`作成するファイル名 (${targetDir})`, "new.tex");
    const path = pathInDirectory(targetDir, filename);
    if (!path) return;

    const res = await fetch('/api/create-file', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: path, content: "" })
    });

    if (res.ok) {
        const data = await res.json();
        await loadFiles();
        openFile(data.path);
    } else {
        const err = await res.json();
        alert('File creation failed: ' + err.detail);
    }
}

function createFileInContext() {
    hideFileContextMenu();
    createFilePrompt(contextDirectory);
}

async function createDirectoryPrompt(baseDir = null) {
    const targetDir = getSelectedCreationDirectory(baseDir);
    const folderName = prompt(`作成するフォルダ名 (${targetDir})`, "new-folder");
    const path = pathInDirectory(targetDir, folderName);
    if (!path) return;

    const res = await fetch('/api/create-directory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path })
    });
    if (res.ok) {
        const data = await res.json();
        expandToPath(data.path);
        expandedFolders.add(data.path);
        saveExpandedFolders();
        await loadFiles();
    } else {
        const err = await res.json();
        alert('Folder creation failed: ' + err.detail);
    }
}

function createDirectoryInContext() {
    hideFileContextMenu();
    createDirectoryPrompt(contextDirectory);
}

async function deleteCurrentFile(path = currentFilePath) {
    if (!path) {
        alert("削除するファイルを選択してください。");
        return;
    }
    if (!confirm(`${path} を削除しますか？`)) return;

    const res = await fetch(`/api/files/${encodeFilePath(path)}`, {
        method: 'DELETE'
    });

    if (res.ok) {
        if (selectedTreePath === path) {
            selectedTreePath = null;
            selectedTreeType = null;
        }
        openTabs = openTabs.filter(tabPath => tabPath !== path);
        saveOpenTabs();
        if (localStorage.getItem(lastFileStorageKey) === path) {
            localStorage.removeItem(lastFileStorageKey);
        }
        if (currentFilePath === path) {
            currentFilePath = null;
            setEditorContent('');
            document.getElementById('current-file').innerHTML = '<i class="far fa-file"></i> <span>No file selected</span>';
            document.getElementById('current-file').title = 'No file selected';
            setPreviewMode('pdf');
            document.getElementById('pdf-preview').src = '';
            resetSaveButton();
            setCompileButtonState('idle');
        }
        renderOpenTabs();
        await loadFiles();
        updateOutline();
    } else {
        const err = await res.json();
        alert('Delete failed: ' + err.detail);
    }
}

async function deleteSelectedFileSystemItem() {
    if (selectedTreeType === "directory" && selectedTreePath) {
        contextTargetPath = selectedTreePath;
        contextTargetType = "directory";
        await deleteContextTarget();
        return;
    }
    await deleteCurrentFile(selectedTreePath || currentFilePath);
}

async function deleteContextTarget() {
    hideFileContextMenu();
    if (!contextTargetPath) return;
    if (contextTargetType === "file") {
        await deleteCurrentFile(contextTargetPath);
        return;
    }

    const path = contextTargetPath;
    if (!confirm(`${path} とフォルダ内のすべてのファイルを削除しますか？`)) return;
    const res = await fetch(`/api/directories/${encodeFilePath(path)}`, {
        method: 'DELETE'
    });
    if (!res.ok) {
        const err = await res.json();
        alert('Folder deletion failed: ' + err.detail);
        return;
    }
    openTabs = openTabs.filter(tabPath => !tabPath.startsWith(`${path}/`));
    saveOpenTabs();
    expandedFolders.delete(path);
    selectedTreePath = null;
    selectedTreeType = null;
    saveExpandedFolders();
    if (currentFilePath && currentFilePath.startsWith(`${path}/`)) {
        currentFilePath = null;
        setEditorContent('');
        document.getElementById('current-file').innerHTML = `<i class="far fa-file"></i> <span>${t('noFileSelected')}</span>`;
        document.getElementById('current-file').title = t('noFileSelected');
        updateMobileCurrentFile(null);
        document.getElementById('pdf-preview').src = '';
    }
    renderOpenTabs();
    await loadFiles();
}

async function renameCurrentFile() {
    hideFileContextMenu();
    if (!currentFilePath) {
        alert("リネームするファイルを選択してください。");
        return;
    }
    const newPath = prompt("新しいファイル名", currentFilePath);
    if (!newPath || newPath === currentFilePath) return;

    const res = await fetch('/api/rename-file', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ old_path: currentFilePath, new_path: newPath })
    });

    if (res.ok) {
        const data = await res.json();
        const renamedPath = data.path;
        if (mainFilePath === currentFilePath) {
            mainFilePath = renamedPath;
            localStorage.setItem('latex_main_file', mainFilePath);
            updateMainFileLabel();
        }
        openTabs = openTabs.map(path => path === currentFilePath ? renamedPath : path);
        saveOpenTabs();
        if (localStorage.getItem(lastFileStorageKey) === currentFilePath) {
            localStorage.setItem(lastFileStorageKey, renamedPath);
        }
        currentFilePath = null;
        await loadFiles();
        openFile(renamedPath);
    } else {
        const err = await res.json();
        alert('Rename failed: ' + err.detail);
    }
}

async function uploadFile(input) {
    const file = input.files[0];
    if (!file) {
        uploadDirectory = null;
        return;
    }

    const formData = new FormData();
    formData.append('file', file);
    let targetDir = uploadDirectory || ".";
    if (!uploadDirectory && currentFilePath && currentFilePath.includes('/')) {
        targetDir = currentFilePath.substring(0, currentFilePath.lastIndexOf('/'));
    }
    uploadDirectory = null;
    formData.append('directory', targetDir);

    const res = await fetch('/api/upload', {
        method: 'POST',
        body: formData
    });

    if (res.ok) {
        loadFiles();
        input.value = '';
        console.log(`Uploaded to ${targetDir}`);
    } else {
        let errMsg = 'Upload failed';
        try {
            const err = await res.json();
            errMsg += ': ' + err.detail;
        } catch (e) {
            errMsg += ': ' + res.statusText;
        }
        alert(errMsg);
    }
}

function triggerInsertImage() {
    if (!currentFilePath) {
        alert("Please open a file first.");
        return;
    }
    document.getElementById('image-insert').click();
}

function getCurrentFileDirectory() {
    if (!currentFilePath || !currentFilePath.includes('/')) return ".";
    return currentFilePath.slice(0, currentFilePath.lastIndexOf('/'));
}

function getImageDirectory() {
    const directory = getCurrentFileDirectory();
    return directory === "." ? "images" : `${directory}/images`;
}

function relativePath(fromDirectory, targetPath) {
    const fromParts = fromDirectory === "." ? [] : fromDirectory.split('/');
    const targetParts = targetPath.split('/');
    while (fromParts.length && targetParts.length && fromParts[0] === targetParts[0]) {
        fromParts.shift();
        targetParts.shift();
    }
    return [...fromParts.map(() => '..'), ...targetParts].join('/');
}

function escapeLatexCaption(text) {
    return String(text || '').replace(/([_&#%$])/g, '\\$1');
}

function escapeLatexCaptionPreservingCommands(text) {
    const tokens = [];
    const masked = String(text || '').replace(/\\(?:cite|ref|eqref|label)(?:\[[^\]]*\])?\{[^}]*\}/g, (match) => {
        const idx = tokens.push(match) - 1;
        return `\u0000CMD${idx}\u0000`;
    });
    const escaped = masked.replace(/(?<!\\)([_&#%$])/g, '\\$1');
    return escaped.replace(/\u0000CMD(\d+)\u0000/g, (_, i) => tokens[Number(i)]);
}

function sanitizeLatexLabel(name) {
    return String(name || '')
        .replace(/\.[^.]+$/, '')
        .replace(/[^a-zA-Z0-9_-]/g, '-')
        .replace(/^-+|-+$/g, '') || 'image';
}

async function resolveImagePathForLatex(imagePath) {
    if (!imagePath || !/\.svg$/i.test(imagePath)) return imagePath;
    try {
        const res = await fetch('/api/convert-svg', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: imagePath })
        });
        const data = await readResponseData(res);
        if (res.ok && data.pdf_path) {
            loadFiles();
            return data.pdf_path;
        }
        alert(data.detail || 'SVGからベクターPDFへの変換に失敗しました。');
    } catch (e) {
        alert('SVG変換エラー: ' + e.message);
    }
    return imagePath;
}

async function insertImageCode(imagePath, displayFilename = null) {
    if (!currentFilePath || !currentFilePath.endsWith('.tex')) {
        alert('画像を挿入するTeXファイルを開いてください。');
        return;
    }
    const resolvedPath = await resolveImagePathForLatex(imagePath);
    const texPath = relativePath(getCurrentFileDirectory(), resolvedPath);
    const filename = displayFilename || imagePath.split('/').pop();
    const captionText = escapeLatexCaption(filename);
    const label = sanitizeLatexLabel(filename);
    const texCode = `\\begin{figure}[htbp]\n    \\centering\n    \\includegraphics[width=\\linewidth,height=0.75\\textheight,keepaspectratio]{${texPath}}\n    \\caption{${captionText}}\n    \\label{fig:${label}}\n\\end{figure}\n`;
    editor.getDoc().replaceRange(texCode, editor.getDoc().getCursor());
    editor.focus();
}

async function showImageInsertModal() {
    if (!currentFilePath || !currentFilePath.endsWith('.tex')) {
        alert('画像を挿入するTeXファイルを開いてください。');
        return;
    }
    const modal = document.getElementById('image-insert-modal');
    const list = document.getElementById('existing-image-list');
    modal.style.display = 'block';
    list.textContent = '画像を読み込んでいます...';
    try {
        const res = await fetch('/api/files');
        const files = await res.json();
        const images = files.filter(isImageFile);
        list.innerHTML = '';
        if (!images.length) {
            list.textContent = '既存画像はありません。';
            return;
        }
        images.forEach(path => {
            const button = document.createElement('button');
            button.className = 'existing-image-item';
            button.textContent = path;
            button.onclick = () => insertExistingImage(path);
            list.appendChild(button);
        });
    } catch (e) {
        list.textContent = `画像一覧を取得できません: ${e.message}`;
    }
}

function insertExistingImage(path) {
    insertImageCode(path);
    closeModal('image-insert-modal');
}

async function insertImage(input) {
    const file = input.files[0];
    if (!file) return;
    const targetDir = getImageDirectory();

    const formData = new FormData();
    formData.append('file', file);
    formData.append('directory', targetDir);

    const res = await fetch('/api/upload', { method: 'POST', body: formData });

    if (res.ok) {
        const data = await res.json();
        loadFiles();
        if (data.svg_warning) {
            alert(data.svg_warning);
        }
        await insertImageCode(data.latex_path || data.path, data.filename);
        input.value = '';
        closeModal('image-insert-modal');
    } else {
        let errMsg = 'Image upload failed';
        try {
            const err = await res.json();
            errMsg += ': ' + err.detail;
        } catch (e) {
            errMsg += ': ' + res.statusText;
        }
        alert(errMsg);
    }
}

function triggerInsertSubsection() {
    if (!currentFilePath) {
        alert("Please open a file first.");
        return;
    }
    const doc = editor.getDoc();
    const cursor = doc.getCursor();
    const texCode = `\\subsection{}`;
    doc.replaceRange(texCode, cursor);
    doc.setCursor({ line: cursor.line, ch: cursor.ch + 12 });
    editor.focus();
}

function triggerInsertSideBySide() {
    if (!currentFilePath) {
        alert("Please open a file first.");
        return;
    }
    document.getElementById('side-by-side-insert').click();
}

async function insertSideBySide(input) {
    const files = input.files;
    if (!files || files.length < 2) {
        alert("Please select at least 2 images for side-by-side.");
        return;
    }
    const file1 = files[0];
    const file2 = files[1];

    const targetDir = getImageDirectory();
    const formData = new FormData();
    formData.append('file', file1);
    formData.append('directory', targetDir);
    const res1 = await fetch('/api/upload', { method: 'POST', body: formData });
    const data1 = await readResponseData(res1);
    if (!res1.ok) {
        alert(`Image upload failed: ${data1.detail || res1.statusText}`);
        return;
    }

    const formData2 = new FormData();
    formData2.append('file', file2);
    formData2.append('directory', targetDir);
    const res2 = await fetch('/api/upload', { method: 'POST', body: formData2 });
    const data2 = await readResponseData(res2);
    if (!res2.ok) {
        alert(`Image upload failed: ${data2.detail || res2.statusText}`);
        return;
    }

    loadFiles();

    const doc = editor.getDoc();
    const cursor = doc.getCursor();

    if (data1.svg_warning) alert(data1.svg_warning);
    if (data2.svg_warning) alert(data2.svg_warning);
    const file1Name = data1.filename || file1.name;
    const file2Name = data2.filename || file2.name;
    const file1Caption = escapeLatexCaption(file1Name);
    const file2Caption = escapeLatexCaption(file2Name);
    const file1Label = sanitizeLatexLabel(file1Name);
    const file2Label = sanitizeLatexLabel(file2Name);
    const file1Path = relativePath(getCurrentFileDirectory(), data1.latex_path || data1.path);
    const file2Path = relativePath(getCurrentFileDirectory(), data2.latex_path || data2.path);
    const texCode = `
\\begin{figure}[htbp]
  \\begin{minipage}[b]{0.45\\linewidth}
    \\centering
    \\includegraphics[width=\\linewidth,height=0.45\\textheight,keepaspectratio]{${file1Path}}
    \\caption{${file1Caption}}
    \\label{fig:${file1Label}}
  \\end{minipage}
  \\hfill
  \\begin{minipage}[b]{0.45\\linewidth}
    \\centering
    \\includegraphics[width=\\linewidth,height=0.45\\textheight,keepaspectratio]{${file2Path}}
    \\caption{${file2Caption}}
    \\label{fig:${file2Label}}
  \\end{minipage}
\\end{figure}
`;
    doc.replaceRange(texCode, cursor);
    input.value = '';
}
async function showCitationModal() {
    const modal = document.getElementById('citation-modal');
    modal.style.display = 'block';
    const list = document.getElementById('citation-list');
    list.innerHTML = 'Loading citations...';

    try {
        const res = await fetch('/api/citations');
        const citations = await res.json();
        list.innerHTML = '';

        if (citations.length === 0) {
            list.innerHTML = 'No citations found in .bib files.';
            return;
        }

        citations.forEach(cite => {
            const item = document.createElement('div');
            item.className = 'citation-item';
            item.innerHTML = `
                <div class="citation-key">\\cite{${cite.key}}</div>
                <div class="citation-meta">
                    <strong>${cite.title}</strong><br>
                    ${cite.author} ${cite.year ? `(${cite.year})` : ''} 
                    <span style="color: #999; font-size: 0.8em;">[${cite.file}]</span>
                </div>
            `;
            item.onclick = () => {
                insertText(`\\cite{${cite.key}}`);
                closeModal('citation-modal');
            };
            list.appendChild(item);
        });
    } catch (e) {
        list.innerHTML = 'Error loading citations: ' + e;
    }
}
function showModalTips(tipId) {
    document.querySelectorAll('.modal-tip').forEach(el => el.style.display = 'none');
    const tip = document.getElementById(tipId);
    if (tip) tip.style.display = 'block';
}

function showTableModal() {
    document.getElementById('modal-title').textContent = '表の挿入';
    document.getElementById('table-inputs').style.display = 'block';
    document.getElementById('list-inputs').style.display = 'none';
    document.getElementById('ref-inputs').style.display = 'none';
    document.getElementById('equation-inputs').style.display = 'none';
    showModalTips('tip-table');
    document.getElementById('input-modal').style.display = 'block';
    document.getElementById('modal-confirm-btn').onclick = insertTable;
}

function showEquationModal() {
    document.getElementById('modal-title').textContent = '数式の挿入';
    document.getElementById('table-inputs').style.display = 'none';
    document.getElementById('list-inputs').style.display = 'none';
    document.getElementById('ref-inputs').style.display = 'none';
    document.getElementById('equation-inputs').style.display = 'block';
    showModalTips('tip-equation-detail');

    document.getElementById('input-modal').style.display = 'block';
    document.getElementById('modal-confirm-btn').onclick = insertEquation;
    const typeSelect = document.getElementById('equation-type');
    typeSelect.selectedIndex = 0;
    typeSelect.onchange = updateEquationTip;
    updateEquationTip();
}

function showListModal() {
    document.getElementById('modal-title').textContent = 'リストの挿入';
    document.getElementById('table-inputs').style.display = 'none';
    document.getElementById('list-inputs').style.display = 'block';
    document.getElementById('ref-inputs').style.display = 'none';
    document.getElementById('equation-inputs').style.display = 'none';
    showModalTips('tip-list');
    document.getElementById('input-modal').style.display = 'block';
    document.getElementById('modal-confirm-btn').onclick = insertList;
}

async function showRefModal() {
    document.getElementById('modal-title').textContent = '引用の追加';
    document.getElementById('table-inputs').style.display = 'none';
    document.getElementById('list-inputs').style.display = 'none';
    document.getElementById('ref-inputs').style.display = 'block';
    document.getElementById('equation-inputs').style.display = 'none';
    showModalTips('tip-ref');
    document.getElementById('input-modal').style.display = 'block';

    document.getElementById('modal-confirm-btn').onclick = insertRef;
    const ids = ['ref-title', 'ref-author', 'ref-url', 'ref-key', 'ref-journal', 'ref-volume', 'ref-number', 'ref-pages', 'ref-year'];
    ids.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
    });
    document.getElementById('ref-type').value = 'article';
    const bibSelect = document.getElementById('ref-bib-file');
    bibSelect.innerHTML = '';
    try {
        const res = await fetch('/api/files');
        const files = await res.json();
        const bibFiles = files.filter(path => path.endsWith('.bib'));
        bibFiles.forEach(path => {
            const option = document.createElement('option');
            option.value = path;
            option.textContent = path;
            option.selected = path === currentFilePath;
            bibSelect.appendChild(option);
        });
        document.getElementById('ref-use-bib').checked = bibFiles.length > 0;
    } catch (e) {
        document.getElementById('ref-use-bib').checked = false;
    }
    updateRefStorageMode();
    updateRefFields();
}

function updateRefStorageMode() {
    const useBib = document.getElementById('ref-use-bib').checked;
    const bibSelect = document.getElementById('ref-bib-file');
    const hasBib = bibSelect.options.length > 0;
    document.getElementById('ref-bib-file-group').style.display = useBib ? 'flex' : 'none';
    document.getElementById('modal-title').textContent =
        useBib ? '引用の追加 (BibTeX)' : '引用の追加 (TeXへ直接記述)';
    const confirmButton = document.getElementById('modal-confirm-btn');
    confirmButton.disabled = useBib && !hasBib;
    if (useBib && !hasBib) {
        showModalTips('tip-ref');
        document.getElementById('tip-ref').innerHTML =
            '<strong>.bibファイルがありません。</strong> チェックを外してTeXへ直接記述するか、先に.bibファイルを作成してください。';
    } else {
        document.getElementById('tip-ref').innerHTML = useBib
            ? '<strong>BibTeX:</strong> 選択した.bibファイルの末尾へ文献エントリを追加します。'
            : '<strong>直接記述:</strong> 現在の.texへ <code>\\\\bibitem{key}</code> を挿入します。thebibliography環境内で使用してください。';
    }
}

function updateRefFields() {
    const type = document.getElementById('ref-type').value;
    document.getElementById('ref-article-fields').style.display = (type === 'article') ? 'block' : 'none';
    document.getElementById('ref-misc-fields').style.display = (type === 'misc') ? 'block' : 'none';
}

function showTableModal() {
    document.getElementById('modal-title').textContent = '表の挿入';
    document.getElementById('table-inputs').style.display = 'block';
    document.getElementById('list-inputs').style.display = 'none';
    document.getElementById('ref-inputs').style.display = 'none';
    document.getElementById('equation-inputs').style.display = 'none';
    showModalTips('tip-table');
    document.getElementById('input-modal').style.display = 'block';
    document.getElementById('modal-confirm-btn').onclick = insertTable;
}

function showSidebarTab(tabId) {
    document.querySelectorAll('.sidebar-tab-content').forEach(el => el.style.display = 'none');
    document.querySelectorAll('.tab-btn').forEach(el => el.classList.remove('active'));
    document.getElementById(tabId).style.display = 'block';
    document.getElementById(tabId + '-btn').classList.add('active');

    if (tabId === 'outline-tab') {
        updateOutline();
    }
}

function closeModal(id) {
    document.getElementById(id).style.display = 'none';
}

function insertText(text) {
    const doc = editor.getDoc();
    const cursor = doc.getCursor();
    doc.replaceRange(text, cursor);
    editor.focus();
}

function insertTable() {
    const rows = parseInt(document.getElementById('table-rows').value);
    const cols = parseInt(document.getElementById('table-cols').value);

    let tableCode = `\\begin{table}[htbp]\n  \\centering\n  \\caption{Table Caption}\n  \\label{tab:my_table}\n  \\begin{tabular}{${'c'.repeat(cols)}}\n    \\toprule\n`;
    tableCode += `    ${' & '.repeat(cols - 1)} \\\\ \\midrule\n`;
    for (let i = 0; i < rows - 1; i++) {
        tableCode += `    ${' & '.repeat(cols - 1)} \\\\\n`;
    }

    tableCode += `    \\bottomrule\n  \\end{tabular}\n\\end{table}\n`;

    insertText(tableCode);
    closeModal('input-modal');
}

function insertList() {
    const count = parseInt(document.getElementById('list-items').value);
    const type = document.getElementById('list-type').value;

    let listCode = `\\begin{${type}}\n`;
    for (let i = 0; i < count; i++) {
        listCode += `  \\item \n`;
    }
    listCode += `\\end{${type}}\n`;

    insertText(listCode);
    closeModal('input-modal');
}

async function insertRef() {
    const type = document.getElementById('ref-type').value;
    const title = document.getElementById('ref-title').value.trim();
    const author = document.getElementById('ref-author').value.trim();
    const year = document.getElementById('ref-year').value.trim();
    let key = document.getElementById('ref-key').value.trim();

    if (!title) {
        alert("タイトルは必須です。");
        return;
    }

    if (!key) {
        key = title.toLowerCase().replace(/[^a-z0-9]/g, '_').substring(0, 20);
    }

    let bibCode = "";
    if (type === 'article') {
        const journal = document.getElementById('ref-journal').value.trim();
        const volume = document.getElementById('ref-volume').value.trim();
        const number = document.getElementById('ref-number').value.trim();
        const pages = document.getElementById('ref-pages').value.trim();

        bibCode = `@article{${key},\n`;
        if (author) bibCode += `  author = {${author}},\n`;
        bibCode += `  title = {{${title}}},\n`;
        if (journal) bibCode += `  journal = {${journal}},\n`;
        if (year) bibCode += `  year = {${year}},\n`;
        if (volume) bibCode += `  volume = {${volume}},\n`;
        if (number) bibCode += `  number = {${number}},\n`;
        if (pages) bibCode += `  pages = {${pages}}\n`;
        bibCode += `}\n`;
    } else {
        const url = document.getElementById('ref-url').value.trim();
        bibCode = `@misc{${key},\n`;
        if (author) bibCode += `  author = {${author}},\n`;
        bibCode += `  title = {{${title}}},\n`;
        if (url) bibCode += `  howpublished = {\\url{${url}}},\n`;
        if (year) bibCode += `  year = {${year}},\n`;
        bibCode += `  note = {Accessed: ${new Date().toISOString().split('T')[0]}}\n`;
        bibCode += `}\n`;
    }

    const useBib = document.getElementById('ref-use-bib').checked;
    if (useBib) {
        const bibPath = document.getElementById('ref-bib-file').value;
        if (!bibPath) {
            alert(".bibファイルを選択してください。");
            return;
        }
        const readResponse = await fetch(`/api/files/${encodeFilePath(bibPath)}`);
        const readData = await readResponseData(readResponse);
        if (!readResponse.ok) {
            alert(`.bibファイルを読み込めません: ${readData.detail || readResponse.statusText}`);
            return;
        }
        const nextContent = `${readData.content.trimEnd()}\n\n${bibCode}`;
        const saveResponse = await fetch(`/api/files/${encodeFilePath(bibPath)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: bibPath, content: nextContent })
        });
        const saveData = await readResponseData(saveResponse);
        if (!saveResponse.ok) {
            alert(`.bibファイルへ保存できません: ${saveData.detail || saveResponse.statusText}`);
            return;
        }
        if (currentFilePath === bibPath) {
            setEditorContent(nextContent);
        }
    } else {
        if (!currentFilePath || !currentFilePath.endsWith('.tex')) {
            alert("直接記述する.texファイルを開いてください。");
            return;
        }
        const journal = document.getElementById('ref-journal').value.trim();
        const volume = document.getElementById('ref-volume').value.trim();
        const number = document.getElementById('ref-number').value.trim();
        const pages = document.getElementById('ref-pages').value.trim();
        const url = document.getElementById('ref-url').value.trim();
        const details = [
            author,
            `「${title}」`,
            journal ? `\\textit{${journal}}` : '',
            volume ? `vol. ${volume}` : '',
            number ? `no. ${number}` : '',
            pages ? `pp. ${pages}` : '',
            year,
            url ? `\\url{${url}}` : ''
        ].filter(Boolean).join(', ');
        const entry = `\\bibitem{${key}} ${details}.\n`;
        const documentText = editor.getValue();
        const endMarker = '\\end{thebibliography}';
        const bibliographyEnd = documentText.indexOf(endMarker);
        if (bibliographyEnd >= 0) {
            editor.getDoc().replaceRange(
                entry,
                editor.getDoc().posFromIndex(bibliographyEnd)
            );
        } else {
            insertText(
                `\\begin{thebibliography}{99}\n${entry}\\end{thebibliography}\n`
            );
        }
    }
    closeModal('input-modal');
}

function insertEquation() {
    const type = document.getElementById('equation-type').value;
    let code = "";

    switch (type) {
        case 'equation':
            code = `\\begin{equation}\n    \\label{eq:}\n    \n\\end{equation}\n`;
            break;
        case 'align':
            code = `\\begin{align}\n    &  =  \\\\\n    &  =  \n\\end{align}\n`;
            break;
        case 'cases':
            code = `\\[\nf(x) = \\begin{cases}\n    1 & \\text{if } x > 0 \\\\\n    0 & \\text{otherwise}\n\\end{cases}\n\\]\n`;
            break;
        case 'inline':
            code = `$ $`;
            break;
        case 'display':
            code = `\\[\n    \n\\]\n`;
            break;
        case 'trig':
            code = `\\[ \\sin(\\theta) + \\cos(\\theta) = 1 \\]`;
            break;
    }

    insertText(code);
    closeModal('input-modal');
}

function updateEquationTip() {
    const type = document.getElementById('equation-type').value;
    const tipDetail = document.getElementById('tip-equation-detail');

    tipDetail.style.display = 'block';

    let html = "";
    switch (type) {
        case 'equation':
            html = `
                <strong>外観概要:</strong> 1つの数式が中央に大きく表示され、右端に (1) 等の番号が付きます。本文から参照したい式に。<br>
                <strong>書き方例:</strong> <code>\\begin{equation} \\label{eq:1} y = ax + b \\end{equation}</code>
            `;
            break;
        case 'align':
            html = `
                <strong>外観概要:</strong> イコール <code>=</code> の位置で縦に整列した数式になります。計算過程を順に示したい時に。<br>
                <strong>書き方例:</strong> <code>\\begin{align} a &= b+c \\\\ &= d+e \\end{align}</code>
            `;
            break;
        case 'cases':
            html = `
                <strong>外観概要:</strong> 左側に大きな中括弧 <code>{</code> が付き、条件ごとの式を並べられます。関数の定義などに。<br>
                <strong>書き方例:</strong> <code>f(x) = \\begin{cases} 1 & x > 0 \\\\ 0 & x \\le 0 \\end{cases}</code>
            `;
            break;
        case 'inline':
            html = `
                <strong>外観概要:</strong> 文章の中に自然に埋め込まれます（改行されません）。<br>
                <strong>書き方例:</strong> <code>文中 $E=mc^2$ のように書く</code>
            `;
            break;
        case 'display':
            html = `
                <strong>外観概要:</strong> 文章とは別の行の中央に表示されます（番号は付きません）。<br>
                <strong>書き方例:</strong> <code>\\[ E=mc^2 \\]</code>
            `;
            break;
    }
    tipDetail.innerHTML = html;
}

let outlineDebounce;
function updateOutline() {
    clearTimeout(outlineDebounce);
    outlineDebounce = setTimeout(() => {
        const text = editor.getValue();
        const list = document.getElementById('outline-list');
        list.innerHTML = '';

        const regex = /\\(part|chapter|section|subsection|subsubsection)\*?\{([^}]+)\}/g;
        let match;

        while ((match = regex.exec(text)) !== null) {
            const type = match[1];
            const title = match[2];
            const index = match.index;
            const lineNo = text.substring(0, index).split('\n').length - 1;
            const level = (type === 'subsection') ? 2 : (type === 'subsubsection' ? 3 : 1);

            const item = document.createElement('li');
            item.className = `outline-item level-${level}`;
            item.textContent = title;
            item.title = title;
            item.onclick = () => {
                if (isMobileViewport()) setMobilePane('editor');
                editor.setCursor({ line: lineNo, ch: 0 });
                editor.focus();
                editor.scrollIntoView({ line: lineNo, ch: 0 }, 120);
            };
            list.appendChild(item);
        }

        if (list.innerHTML === '') {
            list.innerHTML = '<li class="outline-empty">No sections found</li>';
        }
    }, 500);
}

function insertNewPage() {
    insertText("\\newpage\n");
}

function populateGitRepoSelectors(currentPath, directories) {
    const dirs = Array.isArray(directories) ? directories : [];
    const repoPathInput = document.getElementById('git-repo-path');
    if (repoPathInput) repoPathInput.value = currentPath || 'documents';

    ['git-repo-select', 'git-active-repo-select'].forEach((id) => {
        const select = document.getElementById(id);
        if (!select) return;
        select.innerHTML = '';
        const seen = new Set();
        dirs.forEach((item) => {
            const p = typeof item === 'string' ? item : item.path;
            const isGit = typeof item === 'object' && item.is_git;
            if (!p || seen.has(p)) return;
            seen.add(p);
            const opt = document.createElement('option');
            opt.value = p;
            opt.textContent = isGit ? `${p}/ (Git管理済み)` : `${p}/`;
            select.appendChild(opt);
        });
        if (currentPath && !seen.has(currentPath)) {
            const opt = document.createElement('option');
            opt.value = currentPath;
            opt.textContent = `${currentPath}/`;
            select.appendChild(opt);
        }
        select.value = currentPath || 'documents';
    });
}

function onGitRepoSelectChange(value) {
    const repoPathInput = document.getElementById('git-repo-path');
    if (repoPathInput && value) repoPathInput.value = value;
}

async function applyGitConfigResponse(data) {
    gitIsRepository = Boolean(data.is_repository);
    populateGitRepoSelectors(data.repository_path || 'documents', data.available_directories || []);
    document.getElementById('git-user-name').value = data.name || '';
    document.getElementById('git-user-email').value = data.email || '';
    document.getElementById('git-remote-url').value = data.remote_url || '';
    document.getElementById('git-config-status').textContent =
        data.is_repository
            ? `${data.repository_path}/ はGitリポジトリとして設定済みです`
            : `${data.repository_path}/ を保存時に初期化します`;
    if (gitIsRepository) {
        showGitSourcePanel();
        await loadGitStatus();
    } else {
        showGitSetupPanel(false);
    }
}

async function changeGitRepository(repositoryPath) {
    const target = (repositoryPath || '').trim();
    if (!target) return;
    document.getElementById('git-config-status').textContent = `${target}/ に切り替えています...`;
    try {
        const res = await fetch('/api/git/repository', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ repository_path: target })
        });
        const data = await readResponseData(res);
        if (!res.ok) throw new Error(data.detail || '対象ディレクトリを切り替えられませんでした。');
        showGitLog(`Git対象ディレクトリを ${data.repository_path}/ に切り替えました。`);
        await applyGitConfigResponse(data);
    } catch (e) {
        document.getElementById('git-config-status').textContent = `エラー: ${e.message}`;
        showGitLog(`対象ディレクトリの切り替えに失敗しました。\n${e.message}`, true);
    }
}

async function switchGitRepositoryFromSetup() {
    const target = (document.getElementById('git-repo-path')?.value || '').trim();
    if (!target) {
        document.getElementById('git-config-status').textContent = '対象ディレクトリを入力してください。';
        return;
    }
    await changeGitRepository(target);
}

async function showGitConfigModal() {
    document.getElementById('git-config-modal').style.display = 'block';
    document.getElementById('git-config-status').textContent = '設定を読み込んでいます...';
    clearGitLog();
    try {
        const res = await fetch('/api/git/config');
        const data = await readResponseData(res);
        if (!res.ok) throw new Error(data.detail || '設定を読み込めませんでした。');
        await applyGitConfigResponse(data);
    } catch (e) {
        document.getElementById('git-config-status').textContent = `エラー: ${e.message}`;
        showGitSetupPanel(false);
        showGitLog(`Git設定の読み込みに失敗しました。\n${e.message}`, true);
    }
}

function showGitSetupPanel(allowCancel = true) {
    document.getElementById('git-setup-panel').style.display = 'flex';
    document.getElementById('git-setup-actions').style.display = 'block';
    document.getElementById('git-source-panel').style.display = 'none';
    document.getElementById('git-setup-cancel').style.display =
        allowCancel && gitIsRepository ? 'inline-block' : 'none';
}

function showGitSourcePanel() {
    if (!gitIsRepository) return;
    document.getElementById('git-setup-panel').style.display = 'none';
    document.getElementById('git-setup-actions').style.display = 'none';
    document.getElementById('git-source-panel').style.display = 'block';
    loadGitSshStatus();
}

async function saveGitConfig() {
    const repository_path = (document.getElementById('git-repo-path')?.value || '').trim();
    const name = document.getElementById('git-user-name').value.trim();
    const email = document.getElementById('git-user-email').value.trim();
    const remote_url = document.getElementById('git-remote-url').value.trim();
    const status = document.getElementById('git-config-status');
    status.textContent = '保存しています...';
    try {
        const res = await fetch('/api/git/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ repository_path, name, email, remote_url })
        });
        const data = await readResponseData(res);
        if (res.ok) {
            gitIsRepository = true;
            populateGitRepoSelectors(data.repository_path || repository_path || 'documents', data.available_directories || []);
            document.getElementById('git-config-status').textContent = `${data.repository_path}/ のGit設定を保存しました。`;
            showGitLog(`${data.repository_path}/ のGit設定を保存しました。`);
            showGitSourcePanel();
            await loadGitStatus();
        } else {
            status.textContent = `エラー: ${data.detail || '保存できませんでした。'}`;
            showGitLog(data.detail || 'Git設定を保存できませんでした。', true);
        }
    } catch (e) {
        status.textContent = `エラー: ${e.message}`;
        showGitLog(e.message, true);
    }
}

async function loadGitStatus() {
    const list = document.getElementById('git-change-list');
    list.textContent = '変更を読み込んでいます...';
    try {
        const res = await fetch('/api/git/status');
        const data = await readResponseData(res);
        if (!res.ok) throw new Error(data.detail || 'Git状態を取得できませんでした。');
        renderGitStatus(data);
    } catch (e) {
        list.textContent = '変更を取得できません。';
        showGitLog(`Git状態の取得に失敗しました。\n${e.message}`, true);
    }
}

function renderGitStatus(data) {
    document.getElementById('git-branch-label').textContent = `branch: ${data.branch || '(未作成)'}`;
    document.getElementById('git-sync-label').textContent = data.upstream
        ? `${data.upstream} より ${data.ahead} commit ahead`
        : (data.ahead ? `未push ${data.ahead} commit` : 'upstream未設定');
    document.getElementById('git-last-commit').textContent =
        data.last_commit ? `最新: ${data.last_commit}` : 'コミットはまだありません。';

    const list = document.getElementById('git-change-list');
    list.innerHTML = '';
    if (!data.changes || data.changes.length === 0) {
        list.textContent = '変更はありません。';
        return;
    }
    data.changes.forEach(change => {
        const label = document.createElement('label');
        label.className = 'git-change-item';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = 'git-change-checkbox';
        checkbox.value = change.path;

        const status = document.createElement('span');
        status.className = 'git-change-status';
        status.textContent = formatGitChangeStatus(change);

        const path = document.createElement('span');
        path.className = 'git-change-path';
        path.textContent = change.original_path
            ? `${change.original_path} → ${change.path}`
            : change.path;
        path.title = 'クリックしてGit差分をエディタに表示';
        path.onclick = (event) => {
            event.preventDefault();
            event.stopPropagation();
            previewGitDiff(change.path);
        };

        const state = document.createElement('span');
        state.className = change.staged ? 'git-state-staged' : 'git-state-unstaged';
        state.textContent = change.staged
            ? (change.unstaged ? 'staged + modified' : 'staged')
            : 'unstaged';

        label.append(checkbox, status, path, state);
        list.appendChild(label);
    });
}

async function previewGitDiff(path) {
    try {
        const res = await fetch(`/api/git/diff?path=${encodeURIComponent(path)}`);
        const data = await readResponseData(res);
        if (!res.ok) throw new Error(data.detail || 'Git差分を取得できませんでした。');
        currentFilePath = null;
        editor.setOption('readOnly', true);
        editor.setOption('mode', 'text/x-diff');
        setEditorContent(data.diff);
        applyGitDiffHighlighting(data.diff);
        const currentFile = document.getElementById('current-file');
        currentFile.innerHTML = `
            <i class="fas fa-code-branch"></i>
            <span>Git Diff: ${escapeHtml(data.path)}</span>
            <span class="git-diff-legend">
                <span class="git-diff-legend-deleted">削除</span>
                <span class="git-diff-legend-modified">変更</span>
                <span class="git-diff-legend-added">追加</span>
            </span>`;
        currentFile.title = `Git Diff: ${data.path}（読み取り専用）`;
        resetSaveButton();
        closeModal('git-config-modal');
        editor.focus();
    } catch (e) {
        showGitLog(`Git差分の取得に失敗しました。\n${e.message}`, true);
    }
}

function classifyGitDiffLines(diffText) {
    const lines = diffText.replace(/\r\n/g, '\n').split('\n');
    const classes = new Array(lines.length).fill(null);
    let index = 0;

    while (index < lines.length) {
        const line = lines[index];
        if (line.startsWith('@@')) {
            classes[index] = 'git-diff-hunk-line';
            index += 1;
            continue;
        }
        const isDeleted = line.startsWith('-') && !line.startsWith('---');
        const isAdded = line.startsWith('+') && !line.startsWith('+++');
        if (!isDeleted && !isAdded) {
            index += 1;
            continue;
        }

        const block = [];
        let hasDeleted = false;
        let hasAdded = false;
        while (index < lines.length) {
            const blockLine = lines[index];
            const deleted = blockLine.startsWith('-') && !blockLine.startsWith('---');
            const added = blockLine.startsWith('+') && !blockLine.startsWith('+++');
            if (!deleted && !added) break;
            block.push(index);
            hasDeleted = hasDeleted || deleted;
            hasAdded = hasAdded || added;
            index += 1;
        }

        const className = hasDeleted && hasAdded
            ? 'git-diff-modified-line'
            : (hasDeleted ? 'git-diff-deleted-line' : 'git-diff-added-line');
        block.forEach(lineIndex => {
            classes[lineIndex] = className;
        });
    }
    return classes;
}

function applyGitDiffHighlighting(diffText) {
    clearGitDiffHighlighting();
    classifyGitDiffLines(diffText).forEach((className, lineNumber) => {
        if (!className) return;
        const lineHandle = editor.getLineHandle(lineNumber);
        if (!lineHandle) return;
        editor.addLineClass(lineHandle, 'background', className);
        gitDiffHighlightedLines.push({ lineHandle, className });
    });
}

function clearGitDiffHighlighting() {
    if (!editor) return;
    gitDiffHighlightedLines.forEach(({ lineHandle, className }) => {
        editor.removeLineClass(lineHandle, 'background', className);
    });
    gitDiffHighlightedLines = [];
}

function formatGitChangeStatus(change) {
    const status = change.staged ? change.index_status : change.worktree_status;
    const labels = {
        '?': 'U',
        'A': 'A',
        'M': 'M',
        'D': 'D',
        'R': 'R',
        'C': 'C',
        'U': '!'
    };
    return labels[status] || status || '?';
}

function selectedGitPaths() {
    return Array.from(document.querySelectorAll('.git-change-checkbox:checked'))
        .map(checkbox => checkbox.value);
}

function setAllGitChangesSelected(selected) {
    document.querySelectorAll('.git-change-checkbox').forEach(checkbox => {
        checkbox.checked = selected;
    });
}

async function runGitJsonAction(url, body = {}) {
    try {
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        const data = await readResponseData(res);
        if (!res.ok) {
            showGitLog(data.detail || `${res.status} ${res.statusText}`, true);
            return null;
        }
        showGitLog(data.log || 'Git操作が完了しました。');
        if (data.git) renderGitStatus(data.git);
        return data;
    } catch (e) {
        showGitLog(`Git APIへの接続に失敗しました。\n${e.message}`, true);
        return null;
    }
}

async function stageSelectedGitFiles() {
    const paths = selectedGitPaths();
    if (!paths.length) {
        showGitLog('ステージするファイルを選択してください。', true);
        return;
    }
    await runGitJsonAction('/api/git/stage', { paths });
}

async function unstageSelectedGitFiles() {
    const paths = selectedGitPaths();
    if (!paths.length) {
        showGitLog('ステージ解除するファイルを選択してください。', true);
        return;
    }
    await runGitJsonAction('/api/git/unstage', { paths });
}

async function commitGitChanges() {
    const message = document.getElementById('git-commit-message').value.trim();
    const data = await runGitJsonAction('/api/git/commit', { message });
    if (data) document.getElementById('git-commit-message').value = '';
}

async function pushGitChanges() {
    return runGitJsonAction('/api/git/push');
}

async function pullGitChanges() {
    return runGitJsonAction('/api/git/pull');
}

async function undoLastGitCommit() {
    if (!confirm('直前の未pushコミットを取り消します。変更内容はステージ済みで残ります。続行しますか？')) {
        return;
    }
    await runGitJsonAction('/api/git/undo-commit');
}

function showGitLog(message, isError = false) {
    const container = document.getElementById('git-log-container');
    const content = document.getElementById('git-log-content');
    container.style.display = 'block';
    content.textContent = message || '';
    content.classList.toggle('git-log-error', isError);
    requestAnimationFrame(() => {
        container.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
}

function clearGitLog() {
    document.getElementById('git-log-container').style.display = 'none';
    document.getElementById('git-log-content').textContent = '';
}

async function copyGitLog() {
    const content = document.getElementById('git-log-content');
    const text = content.textContent;
    if (!text) return;
    try {
        await navigator.clipboard.writeText(text);
    } catch (e) {
        const range = document.createRange();
        range.selectNodeContents(content);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
    }
}

async function loadGitSshStatus() {
    try {
        const res = await fetch('/api/git/ssh');
        const data = await readResponseData(res);
        if (!res.ok) throw new Error(data.detail || 'SSH設定を取得できませんでした。');
        renderGitSshStatus(data);
    } catch (e) {
        showGitLog(`SSH設定の取得に失敗しました。\n${e.message}`, true);
    }
}

function renderGitSshStatus(data) {
    const hasKey = Boolean(data && data.public_key && data.public_key.trim());
    document.getElementById('git-ssh-instructions').textContent = data.instructions || '';
    document.getElementById('git-ssh-public-key').value = data.public_key || '';
    const details = document.getElementById('git-ssh-details');
    const summary = document.getElementById('git-ssh-summary');
    if (summary) {
        summary.textContent = hasKey
            ? 'GitHub SSH 設定・接続確認（公開鍵あり・クリックで展開）'
            : 'GitHub SSH 設定・接続確認（公開鍵未生成）';
    }
    if (details && !details.dataset.userToggled) {
        details.open = !hasKey;
    }
}

async function generateGitSshKey() {
    const data = await runGitJsonAction('/api/git/ssh/generate');
    if (data?.ssh) renderGitSshStatus(data.ssh);
}

async function testGitSshConnection() {
    const data = await runGitJsonAction('/api/git/ssh/test');
    if (data?.ssh) renderGitSshStatus(data.ssh);
}

async function copyGitSshPublicKey() {
    const publicKey = document.getElementById('git-ssh-public-key').value;
    if (!publicKey) {
        showGitLog('先にSSH鍵を生成してください。', true);
        return;
    }
    try {
        await navigator.clipboard.writeText(publicKey);
        showGitLog('SSH公開鍵をクリップボードへコピーしました。');
    } catch (e) {
        const field = document.getElementById('git-ssh-public-key');
        field.focus();
        field.select();
    }
}

function showToolUpdateModal() {
    document.getElementById('tool-update-modal').style.display = 'block';
    document.getElementById('tool-update-status').textContent =
        '「アップデートチェック」を押して公開配布元を確認してください。';
    document.getElementById('tool-update-apply-btn').style.display = 'none';
    document.getElementById('tool-update-changes').innerHTML = '';
    document.getElementById('tool-update-commits').innerHTML = '';
}

async function checkToolUpdate() {
    const status = document.getElementById('tool-update-status');
    const changes = document.getElementById('tool-update-changes');
    const commits = document.getElementById('tool-update-commits');
    status.textContent = '公開upstreamを確認しています...';
    changes.innerHTML = '';
    commits.innerHTML = '';
    try {
        const res = await fetch('/api/tool-update/check');
        const data = await readResponseData(res);
        if (!res.ok) throw new Error(data.detail || 'アップデートを確認できませんでした。');
        renderToolUpdateResult(data);
        return data;
    } catch (e) {
        status.textContent = 'アップデート確認に失敗しました。';
        showToolUpdateLog(e.message, true);
        return null;
    }
}

function renderToolUpdateResult(data) {
    const status = document.getElementById('tool-update-status');
    const changes = document.getElementById('tool-update-changes');
    const commits = document.getElementById('tool-update-commits');
    if (!data.safe_to_apply) {
        status.textContent = data.safety_message || '安全確認に失敗したためアップデートを停止しました。';
    } else if (data.update_available) {
        status.textContent = data.rebuild_required
            ? `${data.changes.length}件のアップデートがあります（Docker関連の変更を含むため、適用後に再ビルドが必要です）。`
            : `${data.changes.length}件のアップデートがあります。`;
    } else {
        status.textContent = '現在のツールは最新版です。';
    }
    if (Array.isArray(data.commit_messages) && data.commit_messages.length) {
        const title = document.createElement('strong');
        title.textContent = 'アップデート内容';
        commits.appendChild(title);
        data.commit_messages.forEach(message => {
            const item = document.createElement('div');
            item.textContent = message;
            commits.appendChild(item);
        });
    }
    if (Array.isArray(data.changes)) {
        data.changes.forEach(path => {
            const item = document.createElement('div');
            item.textContent = path;
            changes.appendChild(item);
        });
    }
    document.getElementById('tool-update-apply-btn').style.display =
        data.update_available && data.safe_to_apply ? 'inline-block' : 'none';
    const dockerNotice = data.rebuild_required
        ? `Docker再ビルド: 必要 (${(data.docker_changes || []).join(', ')})\n`
        : 'Docker再ビルド: 不要（適用後に自動リロードで反映）\n';
    showToolUpdateLog(
        `upstream: ${data.upstream}\n` +
        `前回適用: ${data.applied_commit || '(記録なし)'}\n` +
        `取得先: ${data.commit}\n` +
        `安全確認: ${data.safety_message}\n` +
        dockerNotice +
        `保持対象: ${data.preserved.join(', ')}`
    );
}

async function waitForServerAndReload() {
    await new Promise(resolve => setTimeout(resolve, 1000));
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
        try {
            const res = await fetch('/api/files', { cache: 'no-store' });
            if (res.ok) break;
        } catch (_) {
            // uvicorn リロード中は一時的に接続失敗するため待機
        }
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    window.location.reload();
}

async function applyToolUpdate() {
    if (!confirm('ツール本体を公開upstream版へ更新します。documents/と論文ファイルは変更しません。続行しますか？')) {
        return;
    }
    document.getElementById('tool-update-status').textContent = 'アップデートを適用しています...';
    try {
        const res = await fetch('/api/tool-update/apply', { method: 'POST' });
        const data = await readResponseData(res);
        if (!res.ok) throw new Error(data.detail || 'アップデートを適用できませんでした。');
        document.getElementById('tool-update-apply-btn').style.display = 'none';
        showToolUpdateLog(data.log || 'アップデートが完了しました。');
        if (data.rebuild_required) {
            const filesText = Array.isArray(data.docker_changes) && data.docker_changes.length
                ? `（${data.docker_changes.join(', ')}）`
                : '';
            document.getElementById('tool-update-status').textContent =
                `アップデートを適用しました。Docker関連ファイル${filesText}が更新されたため、Ubuntu/Linux は「./start.sh」、Windows は「start.bat」を実行して反映してください（再ビルドは自動判定されます）。スマホ接続を使う場合は下の「接続手順を見る」から設定できます。`;
        } else {
            document.getElementById('tool-update-status').textContent =
                'アップデートを適用しました。最新版を反映するため画面を再読み込みしています...';
            waitForServerAndReload();
        }
    } catch (e) {
        document.getElementById('tool-update-status').textContent = 'アップデートに失敗しました。';
        showToolUpdateLog(e.message, true);
    }
}

async function checkToolUpdateOnStartup() {
    try {
        const res = await fetch('/api/tool-update/check');
        const data = await readResponseData(res);
        if (!res.ok || !data.update_available) return;
        document.getElementById('tool-update-modal').style.display = 'block';
        renderToolUpdateResult(data);
    } catch (e) {
        console.warn('Startup update check failed:', e);
    }
}

function showToolUpdateLog(message, isError = false) {
    const container = document.getElementById('tool-update-log-container');
    const content = document.getElementById('tool-update-log-content');
    container.style.display = 'block';
    content.textContent = message || '';
    content.classList.toggle('git-log-error', isError);
}

async function copyToolUpdateLog() {
    const content = document.getElementById('tool-update-log-content');
    const text = content.textContent;
    if (!text) return;
    try {
        await navigator.clipboard.writeText(text);
    } catch (e) {
        const range = document.createRange();
        range.selectNodeContents(content);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
    }
}

async function readResponseData(response) {
    const text = await response.text();
    if (!text) return {};
    try {
        return JSON.parse(text);
    } catch (e) {
        return { detail: text };
    }
}

// ============================================================
// Mobile UI (No Horizontal Scroll), PDF.js Renderer & PWA Support
// ============================================================

const MOBILE_BREAKPOINT = 768;
let mobilePdfState = {
    url: '',
    type: 'pdf',
    targetPage: 1,
    zoomMultiplier: 1.0,
    totalPages: 0,
    renderToken: 0,
    needsRender: false
};

function isMobileViewport() {
    return window.innerWidth <= MOBILE_BREAKPOINT;
}

function registerPwaServiceWorker() {
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('/sw.js').catch((err) => {
            console.warn('Service Worker registration failed:', err);
        });
    }
}

function initMobileSupport() {
    if (typeof pdfjsLib !== 'undefined' && pdfjsLib.GlobalWorkerOptions) {
        pdfjsLib.GlobalWorkerOptions.workerSrc =
            'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    }

    const savedPane = sessionStorage.getItem('latex_mobile_pane') || 'editor';
    setMobilePane(savedPane, { skipFocus: true });
    syncMobileToolCheckboxes();

    ['auto-save-check', 'auto-compile-check', 'compile-main-check'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) {
            el.addEventListener('change', syncMobileToolCheckboxes);
        }
    });

    let resizeTimer = null;
    window.addEventListener('resize', () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
            if (editor) editor.refresh();
            if (isMobileViewport() && document.body.dataset.mobilePane === 'pdf' && mobilePdfState.url && mobilePdfState.type === 'pdf') {
                renderMobilePdf(mobilePdfState.url, mobilePdfState.targetPage);
            }
        }, 250);
    });

    const pdfScroll = document.getElementById('mobile-pdf-scroll');
    if (pdfScroll) {
        pdfScroll.addEventListener('scroll', updateMobilePdfVisiblePage, { passive: true });
    }
}

function updateMobileCurrentFile(path) {
    const el = document.getElementById('mobile-current-file');
    if (!el) return;
    if (!path) {
        el.innerHTML = `<i class="far fa-file"></i> <span>${t('noFileSelected')}</span>`;
        return;
    }
    const baseName = path.split('/').pop();
    el.innerHTML = `<i class="${getFileIconClass(path)}"></i> <span>${baseName}</span>`;
    el.title = path;
}

function toggleMobileToolsSheet() {
    const sheet = document.getElementById('mobile-tools-sheet');
    const btn = document.getElementById('mobile-tools-toggle-btn');
    if (!sheet) return;
    const isOpen = sheet.style.display !== 'none';
    sheet.style.display = isOpen ? 'none' : 'block';
    if (btn) btn.classList.toggle('active', !isOpen);
    if (!isOpen) syncMobileToolCheckboxes();
}

function closeMobileToolsSheet() {
    const sheet = document.getElementById('mobile-tools-sheet');
    const btn = document.getElementById('mobile-tools-toggle-btn');
    if (sheet) sheet.style.display = 'none';
    if (btn) btn.classList.remove('active');
}

function syncMobileToolCheckboxes() {
    const pairs = [
        ['auto-save-check', 'mobile-auto-save-check'],
        ['auto-compile-check', 'mobile-auto-compile-check'],
        ['compile-main-check', 'mobile-compile-main-check']
    ];
    pairs.forEach(([desktopId, mobileId]) => {
        const d = document.getElementById(desktopId);
        const m = document.getElementById(mobileId);
        if (d && m) m.checked = d.checked;
    });
}

function syncCheckboxFromMobile(desktopId, checked) {
    const d = document.getElementById(desktopId);
    if (d) d.checked = checked;
}

function toggleMobileLatexMore() {
    const extra = document.getElementById('mobile-latex-row-extra');
    const btn = document.getElementById('mobile-latex-more-btn');
    if (!extra) return;
    const isOpen = extra.style.display !== 'none';
    extra.style.display = isOpen ? 'none' : 'grid';
    if (btn) {
        btn.classList.toggle('active', !isOpen);
        btn.innerHTML = isOpen
            ? '<i class="fas fa-chevron-up"></i>'
            : '<i class="fas fa-chevron-down"></i>';
    }
}

function setMobilePane(pane, options = {}) {
    const validPanes = ['files', 'editor', 'pdf', 'codex'];
    const nextPane = validPanes.includes(pane) ? pane : 'editor';
    document.body.dataset.mobilePane = nextPane;
    sessionStorage.setItem('latex_mobile_pane', nextPane);
    closeMobileToolsSheet();

    document.querySelectorAll('.mobile-nav-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.mobilePane === nextPane);
    });

    if (nextPane === 'pdf') {
        showPreviewPanel();
        const badge = document.getElementById('mobile-pdf-badge');
        if (badge) badge.style.display = 'none';
        if (mobilePdfState.needsRender && mobilePdfState.url) {
            renderMobilePreviewAsset();
        }
    } else if (nextPane === 'codex') {
        document.getElementById('preview-panel')?.classList.remove('active');
        document.getElementById('codex-panel')?.classList.add('active');
        document.getElementById('preview-mode-pdf-btn')?.classList.remove('active');
        document.getElementById('preview-mode-codex-btn')?.classList.add('active');
        refreshCodexLoginStatus();
        if (!options.skipFocus) {
            document.getElementById('codex-input')?.focus();
        }
    } else if (nextPane === 'editor') {
        setTimeout(() => {
            if (editor) editor.refresh();
        }, 60);
    }
}

function appendMobileMenuButton(contentDiv, path, type) {
    const menuBtn = document.createElement('button');
    menuBtn.type = 'button';
    menuBtn.className = 'file-item-menu-btn';
    menuBtn.title = 'メニュー';
    menuBtn.innerHTML = '<i class="fas fa-ellipsis-v"></i>';
    menuBtn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const rect = menuBtn.getBoundingClientRect();
        const directory = type === 'directory'
            ? path
            : (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.');
        if (type === 'file') {
            selectFileTreeItem(path, 'file');
        }
        showFileContextMenu(Math.max(8, rect.left - 120), rect.bottom + 4, {
            directory,
            targetPath: path,
            targetType: type
        });
    });
    contentDiv.appendChild(menuBtn);
}

function syncMobileSaveButton(isDirty) {
    const mobileSave = document.getElementById('mobile-save-btn');
    if (!mobileSave) return;
    mobileSave.classList.toggle('is-dirty', Boolean(isDirty));
}

function syncMobileCompileButton(state) {
    const mobileCompile = document.getElementById('mobile-compile-btn');
    if (!mobileCompile) return;
    mobileCompile.classList.remove('compiling', 'compiled', 'compile-error', 'compile-stale');
    if (state === 'compiling') {
        mobileCompile.classList.add('compiling');
        mobileCompile.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
    } else if (state === 'compiled') {
        mobileCompile.classList.add('compiled');
        mobileCompile.innerHTML = '<i class="fas fa-check"></i>';
        setTimeout(() => {
            if (!isCompiling) {
                mobileCompile.classList.remove('compiled');
                mobileCompile.innerHTML = '<i class="fas fa-play"></i>';
            }
        }, 1600);
    } else if (state === 'error') {
        mobileCompile.classList.add('compile-error');
        mobileCompile.innerHTML = '<i class="fas fa-exclamation-triangle"></i>';
    } else if (state === 'stale') {
        mobileCompile.classList.add('compile-stale');
        mobileCompile.innerHTML = '<i class="fas fa-play"></i>';
    } else {
        mobileCompile.innerHTML = '<i class="fas fa-play"></i>';
    }
}

function insertLatexQuick(snippet, cursorBack = 0) {
    if (!editor || editor.getOption('readOnly')) return;
    const doc = editor.getDoc();
    const selection = doc.getSelection();

    const pairMap = {
        '{}': ['{', '}'],
        '$$': ['$', '$'],
        '[]': ['[', ']'],
        '()': ['(', ')']
    };
    if (selection && pairMap[snippet]) {
        const [openCh, closeCh] = pairMap[snippet];
        doc.replaceSelection(openCh + selection + closeCh, 'around');
        editor.focus();
        return;
    }

    doc.replaceSelection(snippet, 'end');
    if (cursorBack > 0) {
        const cursor = doc.getCursor();
        doc.setCursor({ line: cursor.line, ch: Math.max(0, cursor.ch - cursorBack) });
    }
    editor.focus();
}

function mobileEditorUndo() {
    if (!editor || editor.getOption('readOnly')) return;
    editor.undo();
    editor.focus();
}

function mobileEditorRedo() {
    if (!editor || editor.getOption('readOnly')) return;
    editor.redo();
    editor.focus();
}

function setPdfPreviewSource(url, options = {}) {
    const type = options.type || 'pdf';
    const page = Number(options.page) || 1;
    const preview = document.getElementById('pdf-preview');

    if (preview) {
        preview.src = url;
        if (preview.tagName === 'EMBED') {
            const parent = preview.parentElement;
            const newEmbed = preview.cloneNode();
            newEmbed.src = url;
            parent.replaceChild(newEmbed, preview);
        }
    }

    const openLink = document.getElementById('mobile-pdf-open-link');
    if (openLink) {
        openLink.href = url || '#';
    }

    mobilePdfState.url = url || '';
    mobilePdfState.type = type;
    mobilePdfState.targetPage = page;
    mobilePdfState.needsRender = true;

    if (isMobileViewport() && document.body.dataset.mobilePane === 'pdf') {
        renderMobilePreviewAsset();
    }
}

function renderMobilePreviewAsset() {
    const pagesEl = document.getElementById('mobile-pdf-pages');
    const emptyEl = document.getElementById('mobile-pdf-empty');
    const imgEl = document.getElementById('mobile-image-preview');
    const pageInfoEl = document.getElementById('mobile-pdf-page-info');
    if (!pagesEl || !emptyEl || !imgEl) return;

    mobilePdfState.needsRender = false;

    if (!mobilePdfState.url) {
        pagesEl.innerHTML = '';
        imgEl.style.display = 'none';
        emptyEl.style.display = 'block';
        if (pageInfoEl) pageInfoEl.textContent = '-';
        return;
    }

    emptyEl.style.display = 'none';

    if (mobilePdfState.type === 'image') {
        pagesEl.innerHTML = '';
        imgEl.src = mobilePdfState.url;
        imgEl.style.display = 'block';
        if (pageInfoEl) pageInfoEl.textContent = 'Image';
        return;
    }

    imgEl.style.display = 'none';
    renderMobilePdf(mobilePdfState.url, mobilePdfState.targetPage);
}

async function renderMobilePdf(url, targetPage = 1) {
    const pagesEl = document.getElementById('mobile-pdf-pages');
    const emptyEl = document.getElementById('mobile-pdf-empty');
    const pageInfoEl = document.getElementById('mobile-pdf-page-info');
    const scrollEl = document.getElementById('mobile-pdf-scroll');
    if (!pagesEl || !scrollEl) return;

    if (typeof pdfjsLib === 'undefined') {
        pagesEl.innerHTML = '';
        if (emptyEl) {
            emptyEl.innerHTML = `PDFビューアの読み込みに失敗しました。<a href="${url}" target="_blank" rel="noopener" style="color: var(--primary);">別タブでPDFを開く</a>`;
            emptyEl.style.display = 'block';
        }
        return;
    }

    const token = ++mobilePdfState.renderToken;
    const cleanUrl = url.split('#')[0];
    if (pageInfoEl) pageInfoEl.textContent = 'Loading...';

    try {
        const pdfjsAssetsBase = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174';
        const loadingTask = pdfjsLib.getDocument({
            url: cleanUrl,
            cMapUrl: `${pdfjsAssetsBase}/cmaps/`,
            cMapPacked: true,
            standardFontDataUrl: `${pdfjsAssetsBase}/standard_fonts/`,
            useSystemFonts: true
        });
        const pdf = await loadingTask.promise;
        if (token !== mobilePdfState.renderToken) return;

        mobilePdfState.totalPages = pdf.numPages;
        pagesEl.innerHTML = '';

        const containerWidth = Math.max(280, scrollEl.clientWidth - 16);
        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

        for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
            const page = await pdf.getPage(pageNum);
            if (token !== mobilePdfState.renderToken) return;

            const baseViewport = page.getViewport({ scale: 1 });
            const fitScale = containerWidth / baseViewport.width;
            const cssScale = fitScale * mobilePdfState.zoomMultiplier;
            const renderViewport = page.getViewport({ scale: cssScale * dpr });

            const wrapper = document.createElement('div');
            wrapper.className = 'mobile-pdf-page-wrapper';
            wrapper.dataset.pageNumber = String(pageNum);

            const canvas = document.createElement('canvas');
            canvas.width = Math.floor(renderViewport.width);
            canvas.height = Math.floor(renderViewport.height);
            canvas.style.width = `${Math.floor(baseViewport.width * cssScale)}px`;
            canvas.style.height = `${Math.floor(baseViewport.height * cssScale)}px`;

            wrapper.appendChild(canvas);
            pagesEl.appendChild(wrapper);

            const ctx = canvas.getContext('2d');
            await page.render({ canvasContext: ctx, viewport: renderViewport }).promise;
        }

        const clampedPage = Math.max(1, Math.min(targetPage, pdf.numPages));
        if (pageInfoEl) pageInfoEl.textContent = `${clampedPage} / ${pdf.numPages}`;
        updateMobileZoomLabel();

        const targetEl = pagesEl.querySelector(`[data-page-number="${clampedPage}"]`);
        if (targetEl) {
            targetEl.scrollIntoView({ behavior: 'auto', block: 'start' });
        }
    } catch (err) {
        if (token !== mobilePdfState.renderToken) return;
        console.error('Mobile PDF render error:', err);
        pagesEl.innerHTML = '';
        if (emptyEl) {
            emptyEl.innerHTML = `PDFを表示できませんでした。<a href="${cleanUrl}" target="_blank" rel="noopener" style="color: var(--primary);">別タブで開く</a>`;
            emptyEl.style.display = 'block';
        }
        if (pageInfoEl) pageInfoEl.textContent = 'Error';
    }
}

function updateMobilePdfVisiblePage() {
    const scrollEl = document.getElementById('mobile-pdf-scroll');
    const pageInfoEl = document.getElementById('mobile-pdf-page-info');
    if (!scrollEl || !pageInfoEl || !mobilePdfState.totalPages) return;

    const wrappers = scrollEl.querySelectorAll('.mobile-pdf-page-wrapper');
    if (!wrappers.length) return;

    const scrollTop = scrollEl.scrollTop + 40;
    let currentPage = 1;
    wrappers.forEach((wrapper) => {
        if (wrapper.offsetTop <= scrollTop) {
            currentPage = Number(wrapper.dataset.pageNumber) || currentPage;
        }
    });
    mobilePdfState.targetPage = currentPage;
    pageInfoEl.textContent = `${currentPage} / ${mobilePdfState.totalPages}`;
}

function updateMobileZoomLabel() {
    const label = document.getElementById('mobile-pdf-zoom-label');
    if (!label) return;
    label.textContent = Math.abs(mobilePdfState.zoomMultiplier - 1.0) < 0.05
        ? 'Fit'
        : `${Math.round(mobilePdfState.zoomMultiplier * 100)}%`;
}

function adjustMobilePdfZoom(delta) {
    mobilePdfState.zoomMultiplier = Math.max(0.6, Math.min(2.6, +(mobilePdfState.zoomMultiplier + delta).toFixed(2)));
    updateMobileZoomLabel();
    if (mobilePdfState.url && mobilePdfState.type === 'pdf') {
        renderMobilePdf(mobilePdfState.url, mobilePdfState.targetPage);
    }
}

function resetMobilePdfZoom() {
    mobilePdfState.zoomMultiplier = 1.0;
    updateMobileZoomLabel();
    if (mobilePdfState.url && mobilePdfState.type === 'pdf') {
        renderMobilePdf(mobilePdfState.url, mobilePdfState.targetPage);
    }
}

// ============================================================
// UI Language (JP default / EN toggle), Feature Tooltips & Guide
// ============================================================

const UI_LANG_STORAGE_KEY = 'latex_ui_lang';
let currentUiLang = localStorage.getItem(UI_LANG_STORAGE_KEY) || 'ja';
let currentGuideTab = 'quickstart';

const UI_STRINGS = {
    ja: {
        tabFiles: 'ファイル',
        tabOutline: '目次',
        filesHeading: 'ファイル',
        outlineHeading: '目次',
        showAllFiles: 'すべて表示',
        noFileSelected: 'ファイル未選択',
        mobileInsertSection: '挿入',
        mobileManageSection: '管理・設定',
        btnSubsec: '小節',
        btnImage: '画像',
        btnSide: '並列画像',
        btnCite: '引用',
        btnTable: '表',
        btnList: 'リスト',
        btnRef: '文献追加',
        btnEq: '数式',
        btnPage: '改ページ',
        btnGit: 'Git',
        btnUpdate: '更新',
        btnCodex: 'Codex',
        btnSearch: '検索',
        btnGuide: '使い方',
        btnSave: '保存',
        btnSaveDirty: '保存 *',
        btnSaved: '保存済',
        autoSave: '自動保存',
        autoCompile: '自動コンパイル',
        btnSetMain: 'メイン設定',
        mainNone: '(未設定)',
        btnCompile: 'コンパイル',
        btnCompileDirty: 'コンパイル *',
        btnCompiling: 'コンパイル中...',
        btnCompiled: '完了',
        btnCompileFailed: '失敗',
        searchPlaceholder: '検索',
        replacePlaceholder: '置換',
        btnPrev: '前へ',
        btnNext: '次へ',
        btnReplace: '置換',
        btnReplaceAll: 'すべて',
        btnClose: '閉じる',
        buildLogs: 'ビルドログ',
        tabPreview: 'プレビュー',
        tabCodex: 'Codex',
        mobileFiles: 'ファイル',
        mobileEditor: '編集',
        mobilePdf: 'PDF',
        mobileCodex: 'Codex',
        ctxNewFile: '新規ファイル',
        ctxNewFolder: '新規フォルダ',
        ctxUpload: 'アップロード',
        ctxRename: '名前変更',
        ctxDelete: '削除',
        langLabel: '日本語',
        guideModalTitle: '使い方ガイド',
        guideTabStart: '基本の流れ',
        guideTabButtons: 'ボタン一覧',
        guideTabMobile: 'スマホ接続',
        guideTabTips: 'ショートカット',
        guideSwitchLang: 'English に切り替え'
    },
    en: {
        tabFiles: 'Files',
        tabOutline: 'Outline',
        filesHeading: 'Files',
        outlineHeading: 'Outline',
        showAllFiles: 'Show All',
        noFileSelected: 'No file selected',
        mobileInsertSection: 'Insert',
        mobileManageSection: 'Manage & Settings',
        btnSubsec: '+Subsec',
        btnImage: 'Image',
        btnSide: 'Side',
        btnCite: 'Cite',
        btnTable: 'Table',
        btnList: 'List',
        btnRef: '+Ref',
        btnEq: 'Eq',
        btnPage: '+Page',
        btnGit: 'Git',
        btnUpdate: 'Update',
        btnCodex: 'Codex',
        btnSearch: 'Search',
        btnGuide: 'Guide',
        btnSave: 'Save',
        btnSaveDirty: 'Save *',
        btnSaved: 'Saved!',
        autoSave: 'Auto Save',
        autoCompile: 'Auto Compile',
        btnSetMain: 'Set Main',
        mainNone: '(None)',
        btnCompile: 'Compile',
        btnCompileDirty: 'Compile *',
        btnCompiling: 'Compiling...',
        btnCompiled: 'Compiled',
        btnCompileFailed: 'Failed',
        searchPlaceholder: 'Search',
        replacePlaceholder: 'Replace',
        btnPrev: 'Prev',
        btnNext: 'Next',
        btnReplace: 'Replace',
        btnReplaceAll: 'All',
        btnClose: 'Close',
        buildLogs: 'Build Logs',
        tabPreview: 'Preview',
        tabCodex: 'Codex',
        mobileFiles: 'Files',
        mobileEditor: 'Editor',
        mobilePdf: 'PDF',
        mobileCodex: 'Codex',
        ctxNewFile: 'New File',
        ctxNewFolder: 'New Folder',
        ctxUpload: 'Upload',
        ctxRename: 'Rename',
        ctxDelete: 'Delete',
        langLabel: 'EN',
        guideModalTitle: 'User Guide',
        guideTabStart: 'Quick Start',
        guideTabButtons: 'Buttons',
        guideTabMobile: 'Mobile (Tailscale)',
        guideTabTips: 'Shortcuts',
        guideSwitchLang: '日本語に切り替え'
    }
};

const FEATURE_TOOLTIPS = {
    ja: {
        sidebarToggle: ['サイドバー開閉 (Ctrl+B)', 'ファイル一覧や目次パネルを折りたたんで編集領域を広げます。'],
        tabFiles: ['ファイル一覧', 'プロジェクト内の .tex / 画像 / フォルダを表示・管理します。'],
        tabOutline: ['目次（アウトライン）', '開いている .tex の章・節を一覧表示し、クリックで該当行へジャンプします。'],
        newFile: ['新規ファイル作成', '選択中フォルダ（または直下）に新しい .tex などのファイルを作成します。'],
        newFolder: ['新規フォルダ作成', '論文や画像を整理するための新しいフォルダを作成します。'],
        uploadFile: ['ファイルアップロード', 'PC・スマホ内の画像やスタイルファイルをプロジェクトへ追加します。'],
        deleteItem: ['選択項目を削除', '現在選択しているファイルまたはフォルダを削除します。'],
        showAllFiles: ['すべてのファイルを表示', '通常非表示の補助ファイル（.aux / .log 等）も一覧に表示します。'],
        subsec: ['小節を挿入', 'カーソル位置に \\subsection{} テンプレートを挿入します。'],
        image: ['画像を挿入', '画像をアップロードまたは既存画像から選び、figure 環境を挿入します。'],
        sideBySide: ['並列画像を挿入', '2枚以上の画像を横並び（minipage / subfigure）で挿入します。'],
        cite: ['文献を引用', '.bib や文献一覧から選択して \\cite{} を挿入します。'],
        table: ['表を挿入', '行数・列数を指定して table / tabular 環境のひな形を作成します。'],
        list: ['リストを挿入', '箇条書き（itemize）や番号付きリスト（enumerate）を挿入します。'],
        addRef: ['参考文献を追加', '論文やWebサイトの情報を入力して .bib または thebibliography に追加します。'],
        equation: ['数式を挿入', 'equation / align などの数式環境を簡単に挿入します。'],
        newPage: ['改ページを挿入', 'カーソル位置に \\newpage を挿入します。'],
        git: ['Git 管理（documents/）', '論文用リポジトリの初期設定、差分確認、コミット、GitHub への push / pull を行います。'],
        update: ['ツール本体の更新確認', '配布元リポジトリからエディタ本体の最新版を確認・適用します（論文は上書きされません）。'],
        codex: ['Codex AI チャット', '現在開いているファイルとカーソル位置を共有して、AI に文章修正や LaTeX 編集を依頼できます。'],
        search: ['検索と置換 (Ctrl+F)', 'エディタ内の文字列を検索・一括置換します。'],
        tailscale: ['スマホ接続（Tailscale）状態', 'スマホからこのPCのエディタへアクセスできる状態かを一目で確認し、導入・設定手順を開きます。'],
        guide: ['使い方ガイド・チュートリアル', '基本の執筆手順、各ボタンの機能一覧、ショートカットキーを確認できます。'],
        langToggle: ['表示言語を切り替え', 'ボタンや説明の表示を「日本語 ⇔ English」で切り替えます。'],
        save: ['保存 (Ctrl+S)', '現在編集中のファイルを保存します。未保存時は赤く「*」が付きます。'],
        autoSave: ['自動保存', '入力を止めて約1秒後に自動でファイルを保存します。'],
        autoCompile: ['自動コンパイル', 'ファイル保存時に自動で PDF を再コンパイルします。'],
        setMain: ['メインファイルに設定', '現在開いている .tex をコンパイル対象（親ファイル）として固定します。'],
        compileMain: ['メインファイルをコンパイル', 'ON にすると、分割ファイル編集中でも常にメイン .tex をコンパイルします。'],
        compile: ['PDF コンパイル', 'latexmk を実行して PDF を生成し、カーソル位置のページをプレビューします。'],
        copyLogs: ['ログをコピー', 'コンパイルログをクリップボードへコピーします。'],
        closeLogs: ['ログを閉じる', 'ビルドログ表示欄を閉じます。'],
        previewTab: ['PDF プレビュー', 'コンパイルした PDF や Markdown のプレビューを表示します。'],
        codexTab: ['Codex チャット', '右側ペインを Codex AI とのチャット画面に切り替えます。']
    },
    en: {
        sidebarToggle: ['Toggle Sidebar (Ctrl+B)', 'Collapse or expand the file explorer and outline panel.'],
        tabFiles: ['Files', 'Browse and manage .tex files, images, and folders.'],
        tabOutline: ['Outline', 'List sections in the current .tex file and jump on click.'],
        newFile: ['New File', 'Create a new file in the selected folder or root.'],
        newFolder: ['New Folder', 'Create a new folder to organize documents or images.'],
        uploadFile: ['Upload File', 'Upload images or files from your device.'],
        deleteItem: ['Delete Selected', 'Delete the currently selected file or folder.'],
        showAllFiles: ['Show All Files', 'Also display auxiliary build files such as .aux and .log.'],
        subsec: ['Insert Subsection', 'Insert a \\subsection{} template at the cursor.'],
        image: ['Insert Image', 'Upload or choose an existing image and insert a figure block.'],
        sideBySide: ['Side-by-Side Images', 'Insert multiple images side by side.'],
        cite: ['Insert Citation', 'Pick an entry from your bibliography and insert \\cite{}.'],
        table: ['Insert Table', 'Generate a table / tabular template with chosen rows and columns.'],
        list: ['Insert List', 'Insert an itemized or numbered list template.'],
        addRef: ['Add Reference', 'Add a paper or website reference to .bib or thebibliography.'],
        equation: ['Insert Equation', 'Insert a LaTeX math environment template.'],
        newPage: ['Insert New Page', 'Insert \\newpage at the cursor position.'],
        git: ['Git Source Control', 'Configure SSH/remote, inspect diffs, commit, and push/pull documents/.'],
        update: ['Tool Update', 'Check and apply updates to the editor itself without overwriting your papers.'],
        codex: ['Codex AI Chat', 'Ask Codex AI to edit or polish your current LaTeX file.'],
        search: ['Search & Replace (Ctrl+F)', 'Find and replace text in the current file.'],
        tailscale: ['Phone Access (Tailscale) Status', 'See at a glance whether your phone can reach this editor, and open setup instructions.'],
        guide: ['User Guide & Tutorial', 'Open the step-by-step tutorial, button reference, and shortcuts.'],
        langToggle: ['Switch Language', 'Toggle UI labels and tooltips between Japanese and English.'],
        save: ['Save (Ctrl+S)', 'Save the current file. Turns red with "*" when unsaved.'],
        autoSave: ['Auto Save', 'Automatically save changes 1 second after typing stops.'],
        autoCompile: ['Auto Compile', 'Automatically recompile PDF right after saving.'],
        setMain: ['Set as Main File', 'Pin the current .tex file as the main compilation target.'],
        compileMain: ['Compile Main File', 'Always compile the pinned main .tex even when editing subfiles.'],
        compile: ['Compile PDF', 'Run latexmk and jump preview to the cursor page.'],
        copyLogs: ['Copy Logs', 'Copy build logs to clipboard.'],
        closeLogs: ['Close Logs', 'Hide the build log panel.'],
        previewTab: ['PDF Preview', 'Show compiled PDF or Markdown preview.'],
        codexTab: ['Codex Chat', 'Switch the right pane to the Codex AI chat panel.']
    }
};

function t(key) {
    const dict = UI_STRINGS[currentUiLang] || UI_STRINGS.ja;
    return dict[key] !== undefined ? dict[key] : (UI_STRINGS.ja[key] || key);
}

function initUiLanguage() {
    applyUiLanguage();
}

function toggleUiLanguage() {
    currentUiLang = currentUiLang === 'ja' ? 'en' : 'ja';
    localStorage.setItem(UI_LANG_STORAGE_KEY, currentUiLang);
    applyUiLanguage();
    renderTailscaleStatusButton();
}

function applyUiLanguage() {
    document.documentElement.lang = currentUiLang;

    document.querySelectorAll('[data-i18n]').forEach((el) => {
        const key = el.getAttribute('data-i18n');
        if (key) el.textContent = t(key);
    });

    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
        const key = el.getAttribute('data-i18n-placeholder');
        if (key) el.placeholder = t(key);
    });

    const langLabel = document.getElementById('lang-toggle-label');
    if (langLabel) langLabel.textContent = t('langLabel');

    const saveBtn = document.getElementById('save-btn');
    if (saveBtn) {
        const isDirty = editor ? !editor.isClean() : saveBtn.innerHTML.includes('*');
        saveBtn.innerHTML = `<i class="far fa-save"></i> ${isDirty ? t('btnSaveDirty') : t('btnSave')}`;
    }

    if (currentCompileButtonState === 'stale') {
        markCompileStale();
    } else {
        setCompileButtonState(currentCompileButtonState);
    }

    updateMainFileLabel();

    if (!currentFilePath) {
        const currentFileEl = document.getElementById('current-file');
        if (currentFileEl) {
            currentFileEl.innerHTML = `<i class="far fa-file"></i> <span>${t('noFileSelected')}</span>`;
            currentFileEl.title = t('noFileSelected');
        }
        updateMobileCurrentFile(null);
    }

    const guideModal = document.getElementById('guide-modal');
    if (guideModal && guideModal.style.display === 'block') {
        renderGuideContent();
    }
}

function initFeatureTooltips() {
    const tooltip = document.getElementById('feature-tooltip');
    const titleEl = document.getElementById('feature-tooltip-title');
    const descEl = document.getElementById('feature-tooltip-desc');
    if (!tooltip || !titleEl || !descEl) return;

    let activeTarget = null;
    let showTimer = null;

    const hideTooltip = () => {
        clearTimeout(showTimer);
        activeTarget = null;
        tooltip.classList.remove('visible');
        tooltip.setAttribute('aria-hidden', 'true');
    };

    const positionTooltip = (target) => {
        const rect = target.getBoundingClientRect();
        const pad = 8;
        tooltip.style.left = '0px';
        tooltip.style.top = '0px';
        const tipRect = tooltip.getBoundingClientRect();

        let left = rect.left + rect.width / 2 - tipRect.width / 2;
        left = Math.max(pad, Math.min(left, window.innerWidth - tipRect.width - pad));

        let top = rect.bottom + 8;
        if (top + tipRect.height + pad > window.innerHeight) {
            top = Math.max(pad, rect.top - tipRect.height - 8);
        }

        tooltip.style.left = `${Math.round(left)}px`;
        tooltip.style.top = `${Math.round(top)}px`;
    };

    document.addEventListener('pointerover', (event) => {
        if (event.pointerType && event.pointerType !== 'mouse') return;
        const target = event.target.closest('[data-tip]');
        if (!target || target === activeTarget) return;

        const key = target.getAttribute('data-tip');
        const tips = FEATURE_TOOLTIPS[currentUiLang] || FEATURE_TOOLTIPS.ja;
        const entry = tips[key];
        if (!entry) return;

        activeTarget = target;
        clearTimeout(showTimer);
        showTimer = setTimeout(() => {
            if (activeTarget !== target) return;
            titleEl.textContent = entry[0];
            descEl.textContent = entry[1];
            tooltip.classList.add('visible');
            tooltip.setAttribute('aria-hidden', 'false');
            positionTooltip(target);
        }, 120);
    });

    document.addEventListener('pointerout', (event) => {
        if (!activeTarget) return;
        const related = event.relatedTarget;
        if (related && activeTarget.contains(related)) return;
        if (event.target.closest('[data-tip]') === activeTarget) {
            hideTooltip();
        }
    });

    document.addEventListener('pointerdown', hideTooltip, true);
    document.addEventListener('scroll', hideTooltip, true);
    window.addEventListener('blur', hideTooltip);
}

function showGuideModal(tabName = 'quickstart') {
    const modal = document.getElementById('guide-modal');
    if (!modal) return;
    currentGuideTab = tabName;
    modal.style.display = 'block';
    switchGuideTab(tabName);
}

function switchGuideTab(tabName) {
    currentGuideTab = tabName;
    document.querySelectorAll('.guide-tab-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.guideTab === tabName);
    });
    renderGuideContent();
}

function openMobileGuideFromUpdate() {
    closeModal('tool-update-modal');
    showGuideModal('tailscale');
}

async function copyGuideCommand(btn, command) {
    try {
        await navigator.clipboard.writeText(command);
        const orig = btn.innerHTML;
        btn.innerHTML = '<i class="fas fa-check"></i>';
        btn.classList.add('copied');
        setTimeout(() => {
            btn.innerHTML = orig;
            btn.classList.remove('copied');
        }, 1200);
    } catch (e) {
        prompt('Copy command:', command);
    }
}

function renderGuideContent() {
    const body = document.getElementById('guide-body');
    if (!body) return;

    if (currentUiLang === 'en') {
        if (currentGuideTab === 'quickstart') {
            body.innerHTML = `
                <div class="guide-flow-grid">
                    <div class="guide-flow-card">
                        <div class="guide-flow-top"><span class="guide-step-num">1</span><i class="far fa-folder-open"></i></div>
                        <h4>Open / Create</h4>
                        <p>Pick a <code>.tex</code> file on the left, or create one under <code>documents/</code>.</p>
                    </div>
                    <div class="guide-flow-card">
                        <div class="guide-flow-top"><span class="guide-step-num">2</span><i class="fas fa-pen"></i></div>
                        <h4>Edit</h4>
                        <p>Write LaTeX in the center. <strong>Auto Save</strong> saves automatically.</p>
                    </div>
                    <div class="guide-flow-card">
                        <div class="guide-flow-top"><span class="guide-step-num">3</span><i class="fas fa-play"></i></div>
                        <h4>Compile</h4>
                        <p>Click <strong>Compile</strong> to preview PDF at your cursor page.</p>
                    </div>
                    <div class="guide-flow-card">
                        <div class="guide-flow-top"><span class="guide-step-num">4</span><i class="fab fa-git-alt"></i></div>
                        <h4>Git / Codex AI</h4>
                        <p>Push via <strong>Git</strong>, or ask <strong>Codex</strong> AI to polish text.</p>
                    </div>
                </div>
                <div class="guide-mini-note"><i class="fas fa-circle-info"></i> Hover any button to see a quick tooltip.</div>
            `;
            return;
        }
        if (currentGuideTab === 'buttons') {
            const groups = [
                ['Insert', [
                    ['fas fa-heading', '+Subsec', 'Add \\subsection{}'],
                    ['far fa-image', 'Image', 'Insert figure'],
                    ['fas fa-columns', 'Side', 'Side-by-side images'],
                    ['fas fa-quote-right', 'Cite', 'Insert \\cite{}'],
                    ['fas fa-table', 'Table', 'Insert table'],
                    ['fas fa-list-ol', 'List', 'Bulleted / numbered'],
                    ['fas fa-book', '+Ref', 'Add reference'],
                    ['fas fa-square-root-variable', 'Eq', 'Insert equation'],
                    ['fas fa-file-export', '+Page', 'Insert \\newpage']
                ]],
                ['Build & Find', [
                    ['far fa-save', 'Save', 'Save file (Ctrl+S)'],
                    ['fas fa-play', 'Compile', 'Build & preview PDF'],
                    ['fas fa-thumbtack', 'Set Main', 'Pin main .tex'],
                    ['fas fa-search', 'Search', 'Find & replace']
                ]],
                ['Tools & AI', [
                    ['fab fa-git-alt', 'Git', 'Diff / commit / push'],
                    ['fas fa-robot', 'Codex', 'AI edit chat'],
                    ['fas fa-cloud-download-alt', 'Update', 'Update editor'],
                    ['fas fa-globe', 'EN / JP', 'Switch language']
                ]]
            ];
            body.innerHTML = groups.map(([title, items]) => `
                <div class="guide-cat-title">${title}</div>
                <div class="guide-compact-grid">${items.map(([icon, name, desc]) => `
                    <div class="guide-compact-card">
                        <i class="${icon}"></i>
                        <div><strong>${name}</strong><span>${desc}</span></div>
                    </div>
                `).join('')}</div>
            `).join('');
            return;
        }
        if (currentGuideTab === 'tailscale') {
            body.innerHTML = `
                ${buildTailscaleStatusBannerHtml('en')}
                <div class="guide-ts-steps">
                    <div class="guide-ts-step">
                        <span class="guide-step-num">1</span>
                        <div class="guide-ts-content">
                            <h4>Install Tailscale on PC</h4>
                            <p>Run the official install command for your OS (or download from <a href="https://tailscale.com/download" target="_blank" rel="noopener">tailscale.com/download</a>):</p>
                            <div class="guide-cmd-row">
                                <span class="guide-os-badge">Linux</span>
                                <code>curl -fsSL https://tailscale.com/install.sh | sh</code>
                                <button type="button" class="guide-copy-btn" onclick="copyGuideCommand(this, 'curl -fsSL https://tailscale.com/install.sh | sh')"><i class="far fa-copy"></i></button>
                            </div>
                            <div class="guide-cmd-row">
                                <span class="guide-os-badge">Win</span>
                                <code>winget install --id Tailscale.Tailscale -e</code>
                                <button type="button" class="guide-copy-btn" onclick="copyGuideCommand(this, 'winget install --id Tailscale.Tailscale -e')"><i class="far fa-copy"></i></button>
                            </div>
                            <div class="guide-cmd-row">
                                <span class="guide-os-badge">macOS</span>
                                <code>brew install --cask tailscale</code>
                                <button type="button" class="guide-copy-btn" onclick="copyGuideCommand(this, 'brew install --cask tailscale')"><i class="far fa-copy"></i></button>
                            </div>
                        </div>
                    </div>
                    <div class="guide-ts-step">
                        <span class="guide-step-num">2</span>
                        <div class="guide-ts-content">
                            <h4>Log in to Tailscale (Required if "Logged out")</h4>
                            <p>On Linux, run the command below and open the printed URL in your browser. On Windows/macOS, open the Tailscale app and sign in.</p>
                            <div class="guide-cmd-row">
                                <span class="guide-os-badge">Linux</span>
                                <code>sudo tailscale up</code>
                                <button type="button" class="guide-copy-btn" onclick="copyGuideCommand(this, 'sudo tailscale up')"><i class="far fa-copy"></i></button>
                            </div>
                        </div>
                    </div>
                    <div class="guide-ts-step">
                        <span class="guide-step-num">3</span>
                        <div class="guide-ts-content">
                            <h4>Expose Port 8001 over HTTPS (Once)</h4>
                            <p>After logging in, run once on the PC running Docker:</p>
                            <div class="guide-cmd-row">
                                <span class="guide-os-badge">Linux</span>
                                <code>sudo tailscale serve --bg 8001</code>
                                <button type="button" class="guide-copy-btn" onclick="copyGuideCommand(this, 'sudo tailscale serve --bg 8001')"><i class="far fa-copy"></i></button>
                            </div>
                            <div class="guide-cmd-row">
                                <span class="guide-os-badge">Win/Mac</span>
                                <code>tailscale serve --bg 8001</code>
                                <button type="button" class="guide-copy-btn" onclick="copyGuideCommand(this, 'tailscale serve --bg 8001')"><i class="far fa-copy"></i></button>
                            </div>
                        </div>
                    </div>
                    <div class="guide-ts-step">
                        <span class="guide-step-num">4</span>
                        <div class="guide-ts-content">
                            <h4>Connect from Your Phone & Add to Home Screen</h4>
                            <p>Install the official <strong>Tailscale</strong> app (iOS / Android), sign in with the <strong>same account</strong>, turn it ON, and open the printed <code>https://&lt;pc&gt;.&lt;tailnet&gt;.ts.net</code> → <strong>Add to Home Screen</strong>.</p>
                        </div>
                    </div>
                </div>
                <div class="guide-mini-note"><i class="fas fa-lock"></i> Private to your Tailscale account. Re-run <code>./start.sh</code> or <code>start.bat</code> after setup to update the top status badge.</div>
            `;
            return;
        }
        body.innerHTML = `
            <div class="guide-tips-section">
                <div class="guide-cat-title"><i class="fas fa-keyboard"></i> Shortcuts</div>
                <div class="guide-kbd-grid">
                    <div class="guide-kbd-item"><div><kbd>Ctrl</kbd>+<kbd>S</kbd></div><span>Save</span></div>
                    <div class="guide-kbd-item"><div><kbd>Ctrl</kbd>+<kbd>Enter</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd></div><span>Compile</span></div>
                    <div class="guide-kbd-item"><div><kbd>Ctrl</kbd>+<kbd>/</kbd> (<kbd>?</kbd>)</div><span>Toggle Comment</span></div>
                    <div class="guide-kbd-item"><div><kbd>Ctrl</kbd>+<kbd>F</kbd></div><span>Search / Replace</span></div>
                    <div class="guide-kbd-item"><div><kbd>Ctrl</kbd>+<kbd>B</kbd></div><span>Toggle Sidebar</span></div>
                    <div class="guide-kbd-item"><div><kbd>Ctrl</kbd>+<kbd>Enter</kbd> (Chat)</div><span>Send Codex Chat</span></div>
                </div>
                <div class="guide-cat-title" style="margin-top: 14px;"><i class="fas fa-lightbulb"></i> Quick Tips</div>
                <ul class="guide-tip-list">
                    <li>Drag images from the left tree directly into the editor.</li>
                    <li><code>\\documentclass{jrsj}</code> auto-switches to <code>uplatex</code>.</li>
                    <li>Files edited on your phone save directly to this PC.</li>
                </ul>
            </div>
        `;
        return;
    }

    // Japanese (Default) - Concise & Visual
    if (currentGuideTab === 'quickstart') {
        body.innerHTML = `
            <div class="guide-flow-grid">
                <div class="guide-flow-card">
                    <div class="guide-flow-top"><span class="guide-step-num">1</span><i class="far fa-folder-open"></i></div>
                    <h4>ファイルを開く</h4>
                    <p>左の一覧から選択（論文は <code>documents/</code> 推奨）</p>
                </div>
                <div class="guide-flow-card">
                    <div class="guide-flow-top"><span class="guide-step-num">2</span><i class="fas fa-pen"></i></div>
                    <h4>文章を書く</h4>
                    <p>中央で編集。<strong>自動保存</strong>でそのまま保存</p>
                </div>
                <div class="guide-flow-card">
                    <div class="guide-flow-top"><span class="guide-step-num">3</span><i class="fas fa-play"></i></div>
                    <h4>コンパイル</h4>
                    <p>右側に PDF 表示（カーソル行のページへ自動移動）</p>
                </div>
                <div class="guide-flow-card">
                    <div class="guide-flow-top"><span class="guide-step-num">4</span><i class="fab fa-git-alt"></i></div>
                    <h4>Git / Codex AI</h4>
                    <p><strong>Git</strong> で同期、<strong>Codex</strong> で AI に推敲を依頼</p>
                </div>
            </div>
            <div class="guide-mini-note"><i class="fas fa-circle-info"></i> 各ボタンにカーソルを合わせると、その場で短い機能説明が出ます。</div>
        `;
        return;
    }

    if (currentGuideTab === 'buttons') {
        const groups = [
            ['文章・図表の挿入', [
                ['fas fa-heading', '小節', '\\subsection{} を挿入'],
                ['far fa-image', '画像', '画像をアップロード・挿入'],
                ['fas fa-columns', '並列画像', '画像を横並びで挿入'],
                ['fas fa-quote-right', '引用', '\\cite{} を選んで挿入'],
                ['fas fa-table', '表', '行列指定で表を作成'],
                ['fas fa-list-ol', 'リスト', '箇条書き・番号リスト'],
                ['fas fa-book', '文献追加', '.bib や文献欄へ登録'],
                ['fas fa-square-root-variable', '数式', '数式環境を挿入'],
                ['fas fa-file-export', '改ページ', '\\newpage を挿入']
            ]],
            ['保存・ビルド・検索', [
                ['far fa-save', '保存', 'ファイルを保存 (Ctrl+S)'],
                ['fas fa-play', 'コンパイル', 'PDF を生成して更新'],
                ['fas fa-thumbtack', 'メイン設定', 'コンパイル対象を固定'],
                ['fas fa-search', '検索', '文字検索と置換']
            ]],
            ['管理・AI・設定', [
                ['fab fa-git-alt', 'Git', '差分・コミット・push'],
                ['fas fa-robot', 'Codex', 'AI チャットで編集'],
                ['fas fa-cloud-download-alt', '更新', 'ツール本体を最新化'],
                ['fas fa-globe', '日本語 / EN', '表示言語を切替']
            ]]
        ];
        body.innerHTML = groups.map(([title, items]) => `
            <div class="guide-cat-title">${title}</div>
            <div class="guide-compact-grid">${items.map(([icon, name, desc]) => `
                <div class="guide-compact-card">
                    <i class="${icon}"></i>
                    <div><strong>${name}</strong><span>${desc}</span></div>
                </div>
            `).join('')}</div>
        `).join('');
        return;
    }

    if (currentGuideTab === 'tailscale') {
        body.innerHTML = `
            ${buildTailscaleStatusBannerHtml('ja')}
            <div class="guide-ts-steps">
                <div class="guide-ts-step">
                    <span class="guide-step-num">1</span>
                    <div class="guide-ts-content">
                        <h4>PC に Tailscale をインストール（初回のみ）</h4>
                        <p>お使いの OS に合わせて公式コマンドを実行します（<a href="https://tailscale.com/download" target="_blank" rel="noopener">公式サイト</a>からも導入可）：</p>
                        <div class="guide-cmd-row">
                            <span class="guide-os-badge">Linux</span>
                            <code>curl -fsSL https://tailscale.com/install.sh | sh</code>
                            <button type="button" class="guide-copy-btn" onclick="copyGuideCommand(this, 'curl -fsSL https://tailscale.com/install.sh | sh')" title="コピー"><i class="far fa-copy"></i></button>
                        </div>
                        <div class="guide-cmd-row">
                            <span class="guide-os-badge">Win</span>
                            <code>winget install --id Tailscale.Tailscale -e</code>
                            <button type="button" class="guide-copy-btn" onclick="copyGuideCommand(this, 'winget install --id Tailscale.Tailscale -e')" title="コピー"><i class="far fa-copy"></i></button>
                        </div>
                        <div class="guide-cmd-row">
                            <span class="guide-os-badge">macOS</span>
                            <code>brew install --cask tailscale</code>
                            <button type="button" class="guide-copy-btn" onclick="copyGuideCommand(this, 'brew install --cask tailscale')" title="コピー"><i class="far fa-copy"></i></button>
                        </div>
                    </div>
                </div>
                <div class="guide-ts-step">
                    <span class="guide-step-num">2</span>
                    <div class="guide-ts-content">
                        <h4>Tailscale にログイン（「Logged out」の解消）</h4>
                        <p>Linux は下のコマンドを実行し、表示された URL をブラウザで開いてログインします。Windows / macOS はアプリを開いてログインします。</p>
                        <div class="guide-cmd-row">
                            <span class="guide-os-badge">Linux</span>
                            <code>sudo tailscale up</code>
                            <button type="button" class="guide-copy-btn" onclick="copyGuideCommand(this, 'sudo tailscale up')" title="コピー"><i class="far fa-copy"></i></button>
                        </div>
                    </div>
                </div>
                <div class="guide-ts-step">
                    <span class="guide-step-num">3</span>
                    <div class="guide-ts-content">
                        <h4>ポート 8001 を HTTPS 公開（初回のみ）</h4>
                        <p>ログイン完了後、PC のターミナルで 1 回実行すると専用 HTTPS URL が発行されます：</p>
                        <div class="guide-cmd-row">
                            <span class="guide-os-badge">Linux</span>
                            <code>sudo tailscale serve --bg 8001</code>
                            <button type="button" class="guide-copy-btn" onclick="copyGuideCommand(this, 'sudo tailscale serve --bg 8001')" title="コピー"><i class="far fa-copy"></i></button>
                        </div>
                        <div class="guide-cmd-row">
                            <span class="guide-os-badge">Win/Mac</span>
                            <code>tailscale serve --bg 8001</code>
                            <button type="button" class="guide-copy-btn" onclick="copyGuideCommand(this, 'tailscale serve --bg 8001')" title="コピー"><i class="far fa-copy"></i></button>
                        </div>
                    </div>
                </div>
                <div class="guide-ts-step">
                    <span class="guide-step-num">4</span>
                    <div class="guide-ts-content">
                        <h4>スマホから接続してホーム画面に追加</h4>
                        <p>公式 <strong>Tailscale</strong> アプリ（iOS / Android）を PC と<strong>同じアカウント</strong>でログインして <strong>ON</strong> にし、発行された <code>https://&lt;PC名&gt;.&lt;tailnet&gt;.ts.net</code> を開いて<strong>「ホーム画面に追加」</strong>します。</p>
                    </div>
                </div>
            </div>
            <div class="guide-mini-note"><i class="fas fa-lock"></i> 設定完了後に <code>./start.sh</code>（Windows は <code>start.bat</code>）を再実行すると、上部のスマホ接続ステータスが自動で「接続可」に更新されます。</div>
        `;
        return;
    }

    body.innerHTML = `
        <div class="guide-tips-section">
            <div class="guide-cat-title"><i class="fas fa-keyboard"></i> ショートカット</div>
            <div class="guide-kbd-grid">
                <div class="guide-kbd-item"><div><kbd>Ctrl</kbd>+<kbd>S</kbd></div><span>保存</span></div>
                <div class="guide-kbd-item"><div><kbd>Ctrl</kbd>+<kbd>Enter</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd></div><span>コンパイル</span></div>
                <div class="guide-kbd-item"><div><kbd>Ctrl</kbd>+<kbd>/</kbd> (<kbd>?</kbd>)</div><span>コメントアウト切替</span></div>
                <div class="guide-kbd-item"><div><kbd>Ctrl</kbd>+<kbd>F</kbd></div><span>検索・置換</span></div>
                <div class="guide-kbd-item"><div><kbd>Ctrl</kbd>+<kbd>B</kbd></div><span>サイドバー開閉</span></div>
                <div class="guide-kbd-item"><div><kbd>Ctrl</kbd>+<kbd>Enter</kbd> (チャット)</div><span>Codex 送信</span></div>
            </div>
            <div class="guide-cat-title" style="margin-top: 14px;"><i class="fas fa-lightbulb"></i> 覚えておくと便利</div>
            <ul class="guide-tip-list">
                <li>左一覧の画像をエディタへ<strong>ドラッグ＆ドロップ</strong>で挿入できます。</li>
                <li><code>\\documentclass{jrsj}</code> は自動で <code>uplatex</code> に切り替わります。</li>
                <li>スマホで編集した内容は PC のフォルダへ即座に保存されます。</li>
            </ul>
        </div>
    `;
}

let tailscaleStatusCache = {
    state: 'unknown',
    installed: null,
    logged_in: false,
    serve_enabled: false,
    backend_state: '',
    tailscale_ip: '',
    https_url: '',
    via_tailscale: false
};

async function refreshTailscaleStatus() {
    try {
        const res = await fetch('/api/tailscale/status', { cache: 'no-store' });
        if (res.ok) {
            tailscaleStatusCache = await res.json();
        }
    } catch (e) {
        console.warn('Tailscale status check failed:', e);
    }
    renderTailscaleStatusButton();
    const guideModal = document.getElementById('guide-modal');
    if (guideModal && guideModal.style.display === 'block' && currentGuideTab === 'tailscale') {
        renderGuideContent();
    }
}

function renderTailscaleStatusButton() {
    const btn = document.getElementById('tailscale-status-btn');
    const label = document.getElementById('tailscale-status-label');
    if (!btn || !label) return;

    const st = tailscaleStatusCache || {};
    const isEn = currentUiLang === 'en';
    btn.classList.remove('ts-ready', 'ts-pending', 'ts-off', 'ts-unknown');

    if (st.via_tailscale) {
        btn.classList.add('ts-ready');
        label.textContent = isEn ? 'Phone: Connected' : 'スマホ: 接続中';
    } else if (st.state === 'ready') {
        btn.classList.add('ts-ready');
        label.textContent = isEn ? 'Phone: Ready' : 'スマホ: 接続可';
    } else if (st.state === 'logged_in_no_serve') {
        btn.classList.add('ts-pending');
        label.textContent = isEn ? 'Phone: Setup Serve' : 'スマホ: 公開待ち';
    } else if (st.state === 'logged_out') {
        btn.classList.add('ts-pending');
        label.textContent = isEn ? 'Phone: Logged out' : 'スマホ: 未ログイン';
    } else if (st.state === 'not_installed') {
        btn.classList.add('ts-off');
        label.textContent = isEn ? 'Phone: Not Installed' : 'スマホ: 未導入';
    } else {
        btn.classList.add('ts-unknown');
        label.textContent = isEn ? 'Phone: Setup' : 'スマホ: 未確認';
    }
}

function buildTailscaleStatusBannerHtml(lang) {
    const st = tailscaleStatusCache || {};
    const isEn = lang === 'en';
    let cls = 'ts-unknown';
    let title = '';
    let desc = '';
    let urlRow = '';

    const accessUrl = st.https_url || (st.tailscale_ip ? `http://${st.tailscale_ip}:8001` : '');
    if (accessUrl) {
        const safeUrl = escapeHtml(accessUrl);
        const jsUrl = accessUrl.replace(/'/g, "\\'");
        urlRow = `
            <div class="guide-cmd-row" style="margin-top:4px;">
                <span class="guide-os-badge">URL</span>
                <code>${safeUrl}</code>
                <button type="button" class="guide-copy-btn" onclick="copyGuideCommand(this, '${jsUrl}')" title="${isEn ? 'Copy' : 'コピー'}"><i class="far fa-copy"></i></button>
            </div>
        `;
    }

    if (st.via_tailscale || st.state === 'ready') {
        cls = 'ts-ready';
        title = isEn ? 'Accessible from Phone (Ready)' : 'スマホからアクセス可能です（公開中）';
        desc = isEn
            ? 'Tailscale HTTPS publishing is active. Open the URL below on your phone with Tailscale turned ON.'
            : 'Tailscale の HTTPS 公開が有効です。スマホで Tailscale を ON にして下の URL を開いてください。';
    } else if (st.state === 'logged_in_no_serve') {
        cls = 'ts-pending';
        title = isEn ? 'Logged in — HTTPS Serve Not Configured Yet' : 'Tailscale ログイン済み（HTTPS 公開が未設定）';
        desc = isEn
            ? 'Run Step 3 (tailscale serve --bg 8001) to publish HTTPS for PWA mode. Direct IP access may work if Tailscale is ON.'
            : '下の Step 3（tailscale serve --bg 8001）を実行すると HTTPS でスマホから快適に利用できます。';
    } else if (st.state === 'logged_out') {
        cls = 'ts-pending';
        title = isEn ? 'Not Accessible Yet (Tailscale Logged Out)' : 'まだアクセスできません（Tailscale 未ログイン）';
        desc = isEn
            ? 'Tailscale is installed but logged out. Complete Step 2 (tailscale up) and Step 3 (tailscale serve --bg 8001), then re-run start.sh / start.bat.'
            : 'Tailscale は導入済みですが「Logged out」状態です。下の Step 2（ログイン）と Step 3（公開）を実行してください。';
    } else if (st.state === 'not_installed') {
        cls = 'ts-off';
        title = isEn ? 'Not Accessible (Tailscale Not Installed)' : 'スマホ接続は未設定です（Tailscale 未導入）';
        desc = isEn
            ? 'Install Tailscale using Step 1 below to access this editor securely from your phone.'
            : '下の Step 1 から Tailscale をインストールすると、外出先でもスマホから安全に編集できます。';
    } else {
        cls = 'ts-unknown';
        title = isEn ? 'Status Not Detected Yet' : 'スマホ接続状態は未確認です';
        desc = isEn
            ? 'Start with ./start.sh or start.bat to detect host Tailscale status automatically, or follow the steps below.'
            : './start.sh（または start.bat）から起動するとホスト側の Tailscale 状態を自動判定します。';
    }

    return `
        <div class="ts-status-banner ${cls}">
            <div class="ts-status-banner-head">
                <div class="ts-status-banner-title">
                    <i class="fas fa-mobile-screen-button"></i>
                    <span>${title}</span>
                </div>
                <button type="button" class="ts-refresh-btn" onclick="refreshTailscaleStatus()">
                    <i class="fas fa-rotate"></i> ${isEn ? 'Refresh' : '再確認'}
                </button>
            </div>
            <div class="ts-status-banner-desc">${desc}</div>
            ${urlRow}
        </div>
    `;
}

// ---------- PDF Print (Preset + Raw 9100 Direct Print) ----------
const PRINT_LAST_PRESET_KEY = 'latex_editor_last_print_preset_id';
let printPresetsCache = [];

function getCurrentPrintablePdfPath() {
    if (lastCompileResult && lastCompileResult.pdf_path) {
        return lastCompileResult.pdf_path;
    }
    if (mobilePdfState && mobilePdfState.url && mobilePdfState.type === 'pdf') {
        try {
            const u = new URL(mobilePdfState.url, window.location.origin);
            const f = u.searchParams.get('file');
            if (f) return f;
        } catch (_) {}
    }
    if (currentFilePath && currentFilePath.toLowerCase().endsWith('.pdf')) {
        return currentFilePath;
    }
    const compileMain = document.getElementById('compile-main-check')?.checked;
    const baseTex = (compileMain && mainFilePath) ? mainFilePath : currentFilePath;
    if (baseTex && baseTex.toLowerCase().endsWith('.tex')) {
        return baseTex.replace(/\.tex$/i, '.pdf');
    }
    return '';
}

function setPrintModalStatus(msg, isError = false) {
    const el = document.getElementById('print-modal-status');
    if (!el) return;
    el.textContent = msg || '';
    el.style.color = isError ? '#f87171' : '#86efac';
}

function renderPrintPresetSelect(preferredId = '') {
    const select = document.getElementById('print-preset-select');
    if (!select) return;
    select.innerHTML = '';

    const emptyOpt = document.createElement('option');
    emptyOpt.value = '';
    emptyOpt.textContent = printPresetsCache.length ? 'プリセットを選択...' : '（未登録）';
    select.appendChild(emptyOpt);

    printPresetsCache.forEach((p) => {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = `${p.name} (${p.host}:${p.port})`;
        select.appendChild(opt);
    });

    const targetId = preferredId || localStorage.getItem(PRINT_LAST_PRESET_KEY) || '';
    if (targetId && printPresetsCache.some((p) => p.id === targetId)) {
        select.value = targetId;
        onPrintPresetSelected(targetId);
    }
}

function onPrintPresetSelected(presetId) {
    const preset = printPresetsCache.find((p) => p.id === presetId);
    if (!preset) return;
    document.getElementById('print-host-input').value = preset.host || '';
    document.getElementById('print-port-input').value = preset.port || 9100;
    document.getElementById('print-preset-name-input').value = preset.name || '';
    try {
        localStorage.setItem(PRINT_LAST_PRESET_KEY, preset.id);
    } catch (_) {}
}

async function showPrintModal() {
    const modal = document.getElementById('print-modal');
    if (!modal) return;
    modal.style.display = 'block';
    document.getElementById('print-pdf-path').value = getCurrentPrintablePdfPath();
    setPrintModalStatus('');
    try {
        const res = await fetch('/api/print/presets', { cache: 'no-store' });
        const data = await readResponseData(res);
        if (res.ok && Array.isArray(data.presets)) {
            printPresetsCache = data.presets;
            renderPrintPresetSelect();
        }
    } catch (e) {
        setPrintModalStatus(`プリセットの読み込みに失敗しました: ${e.message}`, true);
    }
}

async function saveCurrentPrintPreset() {
    const name = (document.getElementById('print-preset-name-input')?.value || '').trim();
    const host = (document.getElementById('print-host-input')?.value || '').trim();
    const port = Number(document.getElementById('print-port-input')?.value || 9100);
    if (!name || !host) {
        setPrintModalStatus('プリセット名と IP アドレスを入力してください。', true);
        return;
    }
    try {
        const res = await fetch('/api/print/presets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, host, port })
        });
        const data = await readResponseData(res);
        if (!res.ok) throw new Error(data.detail || '保存に失敗しました。');
        printPresetsCache = data.presets || [];
        renderPrintPresetSelect(data.preset?.id || '');
        setPrintModalStatus(`プリセット「${name}」を保存しました。`);
    } catch (e) {
        setPrintModalStatus(e.message, true);
    }
}

async function deleteSelectedPrintPreset() {
    const select = document.getElementById('print-preset-select');
    const id = select ? select.value : '';
    if (!id) {
        setPrintModalStatus('削除するプリセットを選択してください。', true);
        return;
    }
    const preset = printPresetsCache.find((p) => p.id === id);
    if (!confirm(`プリセット「${preset ? preset.name : id}」を削除しますか？`)) return;
    try {
        const res = await fetch(`/api/print/presets/${encodeURIComponent(id)}`, { method: 'DELETE' });
        const data = await readResponseData(res);
        if (!res.ok) throw new Error(data.detail || '削除に失敗しました。');
        printPresetsCache = data.presets || [];
        renderPrintPresetSelect('');
        setPrintModalStatus('プリセットを削除しました。');
    } catch (e) {
        setPrintModalStatus(e.message, true);
    }
}

async function testPrinterConnection() {
    const host = (document.getElementById('print-host-input')?.value || '').trim();
    const port = Number(document.getElementById('print-port-input')?.value || 9100);
    if (!host) {
        setPrintModalStatus('プリンタの IP アドレスを入力してください。', true);
        return;
    }
    setPrintModalStatus(`${host}:${port} へ接続確認中...`);
    try {
        const res = await fetch('/api/print/test', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ host, port })
        });
        const data = await readResponseData(res);
        if (!res.ok) throw new Error(data.detail || '接続できませんでした。');
        setPrintModalStatus(data.message || '接続できました。');
    } catch (e) {
        setPrintModalStatus(e.message, true);
    }
}

async function sendPdfToPrinter() {
    const pdf_path = (document.getElementById('print-pdf-path')?.value || '').trim();
    const host = (document.getElementById('print-host-input')?.value || '').trim();
    const port = Number(document.getElementById('print-port-input')?.value || 9100);
    const copies = Number(document.getElementById('print-copies-input')?.value || 1);
    if (!pdf_path) {
        setPrintModalStatus('印刷対象の PDF パスを指定してください（先にコンパイルしてください）。', true);
        return;
    }
    if (!host) {
        setPrintModalStatus('プリンタの IP アドレスを入力またはプリセットから選択してください。', true);
        return;
    }
    if (!confirm(`${pdf_path} を ${host}:${port} へ ${copies} 部印刷しますか？`)) return;

    const sendBtn = document.getElementById('print-send-btn');
    if (sendBtn) sendBtn.disabled = true;
    setPrintModalStatus('プリンタへ PDF を送信しています...');
    try {
        const res = await fetch('/api/print/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pdf_path, host, port, copies })
        });
        const data = await readResponseData(res);
        if (!res.ok) throw new Error(data.detail || '印刷送信に失敗しました。');
        setPrintModalStatus(data.message || '印刷ジョブを送信しました。');
    } catch (e) {
        setPrintModalStatus(e.message, true);
    } finally {
        if (sendBtn) sendBtn.disabled = false;
    }
}

function openPdfForDevicePrint() {
    const pdf_path = (document.getElementById('print-pdf-path')?.value || '').trim();
    if (!pdf_path) {
        setPrintModalStatus('印刷対象の PDF パスを指定してください。', true);
        return;
    }
    const url = `/pdf?file=${encodeURIComponent(pdf_path)}&t=${Date.now()}`;
    window.open(url, '_blank', 'noopener');
}

// ---------- Modeless LaTeX Block Placeholders, Folding, Inline Citations & GUI Re-editing ----------
let latexBlockWidgets = [];
let latexBlockLineClasses = [];
let latexBlockFoldMarks = new Map();
let latexBlockDecorateTimer = null;
let activeGuiEditBlock = null;
let tableEditGridData = [];

const FILE_FOLD_STATE_STORAGE_KEY = 'latex_editor_folded_blocks_v1';
let fileFoldStateMap = {};
try {
    fileFoldStateMap = JSON.parse(localStorage.getItem(FILE_FOLD_STATE_STORAGE_KEY) || '{}') || {};
} catch (_) {
    fileFoldStateMap = {};
}

function getSavedFoldedSet(filePath) {
    const arr = fileFoldStateMap[filePath];
    return new Set(Array.isArray(arr) ? arr : []);
}

function setSavedFoldedState(filePath, foldKey, folded) {
    if (!filePath || !foldKey) return;
    const set = getSavedFoldedSet(filePath);
    if (folded) set.add(foldKey);
    else set.delete(foldKey);
    if (set.size > 0) fileFoldStateMap[filePath] = Array.from(set);
    else delete fileFoldStateMap[filePath];
    try {
        localStorage.setItem(FILE_FOLD_STATE_STORAGE_KEY, JSON.stringify(fileFoldStateMap));
    } catch (_) {}
}

let citationNumberMap = {};
let inlineCiteMarks = [];
let inlineCiteRefreshTimer = null;

function extractBalancedBraceArg(text, cmdRegex) {
    const m = cmdRegex.exec(text);
    if (!m) return null;
    const openIdx = m.index + m[0].length - 1;
    let depth = 0;
    for (let idx = openIdx; idx < text.length; idx++) {
        const ch = text[idx];
        if (ch === '\\') {
            idx++;
            continue;
        }
        if (ch === '{') depth++;
        else if (ch === '}') {
            depth--;
            if (depth === 0) {
                return {
                    fullStart: m.index,
                    fullEnd: idx + 1,
                    content: text.slice(openIdx + 1, idx)
                };
            }
        }
    }
    return null;
}

function formatCitationKeys(keysStr) {
    const keys = String(keysStr || '').split(',').map((k) => k.trim()).filter(Boolean);
    if (!keys.length) return { text: '[?]', resolved: false };
    let allResolved = true;
    const nums = keys.map((k) => {
        const n = citationNumberMap[k];
        if (n) return n;
        allResolved = false;
        return '?';
    });
    return { text: `[${nums.join(', ')}]`, resolved: allResolved };
}

function cleanCaptionForDisplay(rawCaption) {
    return String(rawCaption || '')
        .replace(/\\cite(?:\[[^\]]*\])?\{([^}]*)\}/g, (_, keys) => formatCitationKeys(keys).text)
        .replace(/\\([_&#%$])/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
}

async function loadCitationNumbersAndRefresh() {
    if (!currentFilePath || !currentFilePath.endsWith('.tex')) {
        clearInlineCitationBadges();
        return;
    }
    const targetForAux = (document.getElementById('compile-main-check')?.checked && mainFilePath)
        ? mainFilePath
        : currentFilePath;
    try {
        const res = await fetch(`/api/citation-numbers?filename=${encodeURIComponent(targetForAux)}`, { cache: 'no-store' });
        if (res.ok) {
            const data = await res.json();
            if (data && data.numbers && typeof data.numbers === 'object') {
                citationNumberMap = data.numbers;
            }
        }
    } catch (_) {}
    refreshInlineCitationBadges();
    scheduleLatexBlockDecorations(false);
}

function clearInlineCitationBadges() {
    if (!inlineCiteMarks.length) return;
    inlineCiteMarks.forEach((m) => {
        try { m.clear(); } catch (_) {}
    });
    inlineCiteMarks = [];
}

function scheduleInlineCitationRefresh() {
    clearTimeout(inlineCiteRefreshTimer);
    inlineCiteRefreshTimer = setTimeout(refreshInlineCitationBadges, 80);
}

function refreshInlineCitationBadges() {
    if (!editor) return;
    clearInlineCitationBadges();
    if (!currentFilePath || !currentFilePath.endsWith('.tex') || editor.getOption('readOnly')) {
        return;
    }

    const cursor = editor.getCursor();
    const sel = editor.listSelections()[0];
    const selFrom = sel ? (sel.anchor.line < sel.head.line || (sel.anchor.line === sel.head.line && sel.anchor.ch <= sel.head.ch) ? sel.anchor : sel.head) : cursor;
    const selTo = sel ? (sel.anchor.line > sel.head.line || (sel.anchor.line === sel.head.line && sel.anchor.ch >= sel.head.ch) ? sel.anchor : sel.head) : cursor;

    const lineCount = editor.lineCount();
    const citeRe = /\\cite(?:\[([^\]]*)\])?\{([^}]+)\}/g;

    editor.operation(() => {
        for (let lineNo = 0; lineNo < lineCount; lineNo++) {
            const lineText = editor.getLine(lineNo) || '';
            if (!lineText.includes('\\cite')) continue;
            const commentIdx = lineText.search(/(?<!\\)%/);
            const activeText = commentIdx >= 0 ? lineText.slice(0, commentIdx) : lineText;

            citeRe.lastIndex = 0;
            let m;
            while ((m = citeRe.exec(activeText)) !== null) {
                const startCh = m.index;
                const endCh = m.index + m[0].length;
                // カーソルや選択範囲がこの \cite{...} に重なっている間は生コードのまま編集可能（モードレス）
                const cursorOverlaps =
                    lineNo >= selFrom.line && lineNo <= selTo.line &&
                    !(lineNo === selFrom.line && endCh < selFrom.ch) &&
                    !(lineNo === selTo.line && startCh > selTo.ch);
                if (cursorOverlaps) continue;

                const optNote = m[1] ? m[1].trim() : '';
                const keysStr = m[2];
                const formatted = formatCitationKeys(keysStr);
                const display = optNote
                    ? formatted.text.replace(/\]$/, `, ${optNote}]`)
                    : formatted.text;

                const badge = document.createElement('span');
                badge.className = `latex-cite-badge${formatted.resolved ? '' : ' unresolved'}`;
                badge.textContent = display;
                badge.title = `${m[0]}（クリックで編集）`;
                const targetLine = lineNo;
                const targetCh = startCh + 6;
                badge.addEventListener('mousedown', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    editor.setCursor({ line: targetLine, ch: targetCh });
                    editor.focus();
                    refreshInlineCitationBadges();
                });

                const mark = editor.markText(
                    { line: lineNo, ch: startCh },
                    { line: lineNo, ch: endCh },
                    { replacedWith: badge, atomic: true }
                );
                inlineCiteMarks.push(mark);
            }
        }
    });
}

function clearLatexBlockDecorations(clearFolds = false) {
    if (!editor) return;
    editor.operation(() => {
        latexBlockWidgets.forEach((w) => {
            try { w.clear(); } catch (_) {}
        });
        latexBlockWidgets = [];
        latexBlockLineClasses.forEach(({ line, cls }) => {
            try { editor.removeLineClass(line, 'background', cls); } catch (_) {}
        });
        latexBlockLineClasses = [];
        if (clearFolds) {
            latexBlockFoldMarks.forEach((m) => {
                try { m.clear(); } catch (_) {}
            });
            latexBlockFoldMarks.clear();
        }
    });
}

function scheduleLatexBlockDecorations(immediate = false) {
    clearTimeout(latexBlockDecorateTimer);
    if (immediate) {
        refreshLatexBlockDecorations(true);
    } else {
        latexBlockDecorateTimer = setTimeout(() => {
            refreshLatexBlockDecorations(false);
            refreshInlineCitationBadges();
        }, 260);
    }
}

function resolveProjectRelativeImagePath(texPath) {
    if (!texPath || !currentFilePath) return '';
    const cleaned = texPath.trim().replace(/^\.\//, '');
    if (!cleaned) return '';
    const dir = getCurrentFileDirectory();
    if (!dir || dir === '.') return cleaned;
    const parts = (dir + '/' + cleaned).split('/');
    const stack = [];
    for (const part of parts) {
        if (!part || part === '.') continue;
        if (part === '..') stack.pop();
        else stack.push(part);
    }
    return stack.join('/');
}

function parseLatexBlocks(lines) {
    const blocks = [];
    const envTypeMap = {
        figure: 'figure',
        'figure*': 'figure',
        table: 'table',
        'table*': 'table',
        equation: 'math',
        'equation*': 'math',
        align: 'math',
        'align*': 'math',
        gather: 'math',
        'gather*': 'math'
    };

    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        const trimmed = line.trim();
        if (trimmed.startsWith('%')) {
            i++;
            continue;
        }
        const beginMatch = line.match(/\\begin\{(figure\*?|table\*?|equation\*?|align\*?|gather\*?)\}(?:\[([^\]]*)\])?/);
        if (!beginMatch) {
            i++;
            continue;
        }
        const env = beginMatch[1];
        const pos = (beginMatch[2] || '').trim();
        const type = envTypeMap[env];
        const endToken = `\\end{${env}}`;
        let endLine = -1;
        for (let j = i; j < lines.length; j++) {
            const candidate = lines[j].replace(/(?<!\\)%.*$/, '');
            if (candidate.includes(endToken)) {
                endLine = j;
                break;
            }
        }
        if (endLine === -1) {
            i++;
            continue;
        }
        const rawText = lines.slice(i, endLine + 1).join('\n');
        const capArg = extractBalancedBraceArg(rawText, /\\caption(?:\[[^\]]*\])?\{/);
        const lblMatch = rawText.match(/\\label\{([^}]*)\}/);
        const imgMatch = rawText.match(/\\includegraphics(?:\[([^\]]*)\])?\{([^}]*)\}/);
        const caption = capArg ? cleanCaptionForDisplay(capArg.content) : '';
        const label = lblMatch ? lblMatch[1].trim() : '';
        const imagePath = imgMatch ? imgMatch[2].trim() : '';

        let tableMeta = '';
        if (type === 'table') {
            const parsedTbl = parseLatexTableBlock(rawText);
            if (parsedTbl && parsedTbl.rows.length) {
                const cols = Math.max(...parsedTbl.rows.map((r) => r.length));
                tableMeta = `${parsedTbl.rows.length}行×${cols}列`;
            }
        }

        blocks.push({
            type,
            env,
            pos,
            startLine: i,
            endLine,
            caption,
            label,
            imagePath,
            tableMeta,
            rawText
        });
        i = endLine + 1;
    }
    return blocks;
}

function getBlockFoldKey(block) {
    return `${block.type}:${block.label || block.caption || block.imagePath || block.startLine}`;
}

function findFoldMarkForRange(startLine, endLine) {
    if (!editor) return null;
    const marks = editor.findMarks({ line: startLine, ch: 0 }, { line: endLine, ch: 9999 });
    return marks.find((m) => m.__latexBlockFold) || null;
}

function applyFoldMarkForBlock(block) {
    if (!editor) return null;
    const endText = editor.getLine(block.endLine) || '';
    const card = buildBlockBarElement(block, true);
    const mark = editor.markText(
        { line: block.startLine, ch: 0 },
        { line: block.endLine, ch: endText.length },
        { collapsed: true, replacedWith: card, clearOnEnter: false }
    );
    mark.__latexBlockFold = true;
    latexBlockFoldMarks.set(getBlockFoldKey(block), mark);
    return mark;
}

function buildBlockBarElement(block, isFolded) {
    const el = document.createElement(isFolded ? 'span' : 'div');
    el.className = `${isFolded ? 'latex-block-folded-card' : 'latex-block-widget'} type-${block.type}`;

    const metaParts = [];
    if (block.label) metaParts.push(`label: ${block.label}`);
    if (block.imagePath) metaParts.push(block.imagePath);
    if (block.tableMeta) metaParts.push(block.tableMeta);
    if (metaParts.length) el.title = metaParts.join(' / ');

    const info = document.createElement('div');
    info.className = 'latex-block-widget-info';
    if (isFolded) {
        info.style.cursor = 'pointer';
        info.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            toggleLatexBlockFold(block);
        });
    }

    const caret = document.createElement('span');
    caret.className = 'latex-block-widget-caret';
    caret.textContent = isFolded ? '▸' : '▾';
    info.appendChild(caret);

    const titleSpan = document.createElement('span');
    titleSpan.className = 'latex-block-widget-title';
    const typePrefix = block.type === 'figure' ? '図' : (block.type === 'table' ? '表' : '数式');
    titleSpan.textContent = block.caption
        ? `${typePrefix}: ${block.caption}`
        : `${typePrefix} (${block.env})`;
    info.appendChild(titleSpan);

    const actions = document.createElement('div');
    actions.className = 'latex-block-widget-actions';

    if (block.type === 'figure' || block.type === 'table') {
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'latex-block-widget-btn';
        editBtn.textContent = '編集';
        editBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (block.type === 'figure') openFigureGuiEditor(block.startLine, block.endLine);
            else openTableGuiEditor(block.startLine, block.endLine);
        });
        actions.appendChild(editBtn);
    }

    const foldBtn = document.createElement('button');
    foldBtn.type = 'button';
    foldBtn.className = 'latex-block-widget-btn';
    foldBtn.textContent = isFolded ? '展開' : '畳む';
    foldBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleLatexBlockFold(block);
    });
    actions.appendChild(foldBtn);

    el.appendChild(info);
    el.appendChild(actions);
    return el;
}

function toggleLatexBlockFold(block) {
    if (!editor) return;
    const foldKey = getBlockFoldKey(block);
    const existing = findFoldMarkForRange(block.startLine, block.endLine);
    if (existing) {
        existing.clear();
        setSavedFoldedState(currentFilePath, foldKey, false);
        refreshLatexBlockDecorations(false);
        refreshInlineCitationBadges();
        return;
    }
    applyFoldMarkForBlock(block);
    setSavedFoldedState(currentFilePath, foldKey, true);
    refreshLatexBlockDecorations(false);
}

function refreshLatexBlockDecorations(clearFolds = false) {
    if (!editor) return;
    clearLatexBlockDecorations(clearFolds);
    if (!currentFilePath || !currentFilePath.endsWith('.tex') || editor.getOption('readOnly')) {
        return;
    }

    const text = editor.getValue();
    const lines = text.split('\n');
    const blocks = parseLatexBlocks(lines);
    if (!blocks.length) return;

    const savedFolded = getSavedFoldedSet(currentFilePath);

    editor.operation(() => {
        blocks.forEach((block) => {
            const foldKey = getBlockFoldKey(block);
            let isFolded = Boolean(findFoldMarkForRange(block.startLine, block.endLine));
            if (!isFolded && clearFolds && savedFolded.has(foldKey)) {
                applyFoldMarkForBlock(block);
                isFolded = true;
            }
            if (isFolded) {
                // 畳み中は collapsed カード1枚のみ表示（上の重複バーを出さない）
                return;
            }
            const bgCls = `cm-latex-block-${block.type}`;
            for (let l = block.startLine; l <= block.endLine; l++) {
                editor.addLineClass(l, 'background', bgCls);
                latexBlockLineClasses.push({ line: l, cls: bgCls });
            }
            const widget = buildBlockBarElement(block, false);
            const lw = editor.addLineWidget(block.startLine, widget, { above: true, coverGutter: false });
            latexBlockWidgets.push(lw);
        });
    });
}

// --- Figure GUI Re-editor (with real-time page-width preview) ---
function onFigEditWidthSlider(val) {
    const num = Number(val) || 0.8;
    const pct = `${Math.round(num * 100)}%`;
    const label = document.getElementById('fig-edit-width-label');
    if (label) label.textContent = `${num.toFixed(2)}\\linewidth (${pct})`;
    const previewImg = document.getElementById('fig-edit-preview-img');
    const previewBox = document.getElementById('fig-edit-preview-box');
    if (previewImg) previewImg.style.width = pct;
    if (previewBox) previewBox.style.width = pct;
}

function updateFigEditLiveCaption() {
    const capEl = document.getElementById('fig-edit-live-caption');
    const input = document.getElementById('fig-edit-caption');
    if (!capEl || !input) return;
    const text = cleanCaptionForDisplay(input.value);
    capEl.textContent = text ? `図: ${text}` : '';
}

function openFigureGuiEditor(startLine, endLine) {
    if (!editor) return;
    const lines = editor.getValue().split('\n');
    const raw = lines.slice(startLine, endLine + 1).join('\n');
    const envMatch = raw.match(/\\begin\{(figure\*?)\}(?:\[([^\]]*)\])?/);
    const imgMatch = raw.match(/\\includegraphics(?:\[([^\]]*)\])?\{([^}]*)\}/);
    const capArg = extractBalancedBraceArg(raw, /\\caption(?:\[[^\]]*\])?\{/);
    const lblMatch = raw.match(/\\label\{([^}]*)\}/);
    const allImgs = raw.match(/\\includegraphics/g) || [];

    activeGuiEditBlock = {
        type: 'figure',
        env: envMatch ? envMatch[1] : 'figure',
        startLine,
        endLine,
        raw,
        isMultiImage: allImgs.length > 1
    };

    const pos = envMatch && envMatch[2] ? envMatch[2].trim() : 'htbp';
    const imgOpts = imgMatch && imgMatch[1] ? imgMatch[1] : '';
    const imgPath = imgMatch ? imgMatch[2].trim() : '';
    const caption = capArg ? capArg.content : '';
    const label = lblMatch ? lblMatch[1].trim() : '';

    let widthVal = 0.8;
    const wMatch = imgOpts.match(/width\s*=\s*([0-9.]+)?\\(?:linewidth|textwidth|columnwidth)/);
    if (wMatch) {
        widthVal = wMatch[1] ? parseFloat(wMatch[1]) : 1.0;
        widthVal = Math.min(1.0, Math.max(0.2, Math.round(widthVal * 20) / 20));
    }

    document.getElementById('fig-edit-path').value = imgPath;
    document.getElementById('fig-edit-width-slider').value = String(widthVal);
    const posSelect = document.getElementById('fig-edit-pos');
    if (posSelect) {
        if (!Array.from(posSelect.options).some((o) => o.value === pos)) {
            const opt = document.createElement('option');
            opt.value = pos;
            opt.textContent = pos;
            posSelect.appendChild(opt);
        }
        posSelect.value = pos;
    }
    const capInput = document.getElementById('fig-edit-caption');
    capInput.value = caption;
    capInput.oninput = updateFigEditLiveCaption;
    document.getElementById('fig-edit-label').value = label;

    const previewImg = document.getElementById('fig-edit-preview-img');
    const previewBox = document.getElementById('fig-edit-preview-box');
    if (imgPath && /\.(png|jpe?g|gif|webp|svg)$/i.test(imgPath)) {
        const resolved = resolveProjectRelativeImagePath(imgPath);
        if (resolved) {
            previewImg.src = `/api/raw/${encodeFilePath(resolved)}?t=${Date.now()}`;
            previewImg.style.display = 'block';
            previewBox.style.display = 'none';
        } else {
            previewImg.style.display = 'none';
            previewBox.style.display = 'flex';
        }
    } else {
        previewImg.style.display = 'none';
        previewBox.textContent = imgPath || '図プレビュー';
        previewBox.style.display = 'flex';
    }

    onFigEditWidthSlider(widthVal);
    updateFigEditLiveCaption();
    document.getElementById('figure-edit-modal').style.display = 'block';
}

function applyFigureGuiEdit() {
    if (!activeGuiEditBlock || activeGuiEditBlock.type !== 'figure' || !editor) return;
    const { env, startLine, endLine, raw, isMultiImage } = activeGuiEditBlock;
    const imgPath = (document.getElementById('fig-edit-path').value || '').trim();
    const widthVal = Number(document.getElementById('fig-edit-width-slider').value || 0.8).toFixed(2);
    const pos = (document.getElementById('fig-edit-pos').value || 'htbp').trim();
    const caption = escapeLatexCaptionPreservingCommands((document.getElementById('fig-edit-caption').value || '').trim());
    const label = (document.getElementById('fig-edit-label').value || '').trim();

    let replacement = '';
    if (isMultiImage) {
        replacement = raw;
        replacement = replacement.replace(
            /\\begin\{(figure\*?)\}(?:\[[^\]]*\])?/,
            `\\begin{$1}[${pos}]`
        );
        if (imgPath) {
            replacement = replacement.replace(
                /(\\includegraphics(?:\[[^\]]*\])?\{)[^}]*(\})/,
                `$1${imgPath}$2`
            );
        }
        if (caption) {
            replacement = replacement.replace(/\\caption(?:\[[^\]]*\])?\{[^}]*\}/, `\\caption{${caption}}`);
        }
        if (label) {
            replacement = replacement.replace(/\\label\{[^}]*\}/, `\\label{${label}}`);
        }
    } else {
        const widthExpr = widthVal === '1.00' ? '\\linewidth' : `${widthVal}\\linewidth`;
        const linesOut = [
            `\\begin{${env}}[${pos}]`,
            `    \\centering`,
            `    \\includegraphics[width=${widthExpr},height=0.75\\textheight,keepaspectratio]{${imgPath}}`
        ];
        if (caption) linesOut.push(`    \\caption{${caption}}`);
        if (label) linesOut.push(`    \\label{${label}}`);
        linesOut.push(`\\end{${env}}`);
        replacement = linesOut.join('\n');
    }

    const foldMark = findFoldMarkForRange(startLine, endLine);
    if (foldMark) foldMark.clear();
    const endLineText = editor.getLine(endLine) || '';
    editor.getDoc().replaceRange(
        replacement,
        { line: startLine, ch: 0 },
        { line: endLine, ch: endLineText.length }
    );
    closeModal('figure-edit-modal');
    scheduleLatexBlockDecorations(true);
    editor.focus();
}

// --- Table GUI Re-editor ---
function parseLatexTableBlock(raw) {
    const envMatch = raw.match(/\\begin\{(table\*?)\}(?:\[([^\]]*)\])?/);
    const capMatch = raw.match(/\\caption(?:\[[^\]]*\])?\{([^}]*)\}/);
    const lblMatch = raw.match(/\\label\{([^}]*)\}/);
    const tabMatch = raw.match(/\\begin\{tabular\}\{([^}]*)\}([\s\S]*?)\\end\{tabular\}/);
    const colSpec = tabMatch ? tabMatch[1].trim() : '|c|c|';
    const body = tabMatch ? tabMatch[2] : '';

    const cleanedBody = body
        .replace(/(?<!\\)%[^\n]*/g, '')
        .replace(/\\(?:hline|toprule|midrule|bottomrule|cline\{[^}]*\})/g, '');
    const rawRows = cleanedBody
        .split(/\\\\(?:\[[^\]]*\])?/)
        .map((r) => r.trim())
        .filter((r) => r.length > 0);

    const rows = rawRows.map((rowStr) =>
        rowStr.split(/(?<!\\)&/).map((cell) => cell.trim())
    );
    if (!rows.length) {
        rows.push(['項目1', '項目2'], ['値1', '値2']);
    }
    const maxCols = Math.max(1, ...rows.map((r) => r.length));
    rows.forEach((r) => {
        while (r.length < maxCols) r.push('');
    });

    return {
        env: envMatch ? envMatch[1] : 'table',
        pos: envMatch && envMatch[2] ? envMatch[2].trim() : 'htbp',
        caption: capMatch ? capMatch[1].replace(/\\([_&#%$])/g, '$1') : '',
        label: lblMatch ? lblMatch[1].trim() : '',
        colSpec,
        hasVlines: colSpec.includes('|'),
        rows
    };
}

function renderTableEditGrid() {
    const wrap = document.getElementById('tbl-edit-grid-wrap');
    if (!wrap) return;
    const table = document.createElement('table');
    table.className = 'tbl-edit-grid';
    tableEditGridData.forEach((row, rIdx) => {
        const tr = document.createElement('tr');
        row.forEach((cellVal, cIdx) => {
            const td = document.createElement('td');
            const input = document.createElement('input');
            input.type = 'text';
            input.value = cellVal;
            input.placeholder = rIdx === 0 ? `見出し${cIdx + 1}` : '';
            input.addEventListener('input', (e) => {
                tableEditGridData[rIdx][cIdx] = e.target.value;
            });
            td.appendChild(input);
            tr.appendChild(td);
        });
        table.appendChild(tr);
    });
    wrap.innerHTML = '';
    wrap.appendChild(table);
}

function addTableEditRow() {
    const cols = tableEditGridData.length ? tableEditGridData[0].length : 2;
    tableEditGridData.push(Array(cols).fill(''));
    renderTableEditGrid();
}

function removeTableEditRow() {
    if (tableEditGridData.length <= 1) return;
    tableEditGridData.pop();
    renderTableEditGrid();
}

function addTableEditCol() {
    if (!tableEditGridData.length) tableEditGridData = [['', '']];
    else tableEditGridData.forEach((r) => r.push(''));
    renderTableEditGrid();
}

function removeTableEditCol() {
    if (!tableEditGridData.length || tableEditGridData[0].length <= 1) return;
    tableEditGridData.forEach((r) => r.pop());
    renderTableEditGrid();
}

function openTableGuiEditor(startLine, endLine) {
    if (!editor) return;
    const lines = editor.getValue().split('\n');
    const raw = lines.slice(startLine, endLine + 1).join('\n');
    const parsed = parseLatexTableBlock(raw);

    activeGuiEditBlock = {
        type: 'table',
        env: parsed.env,
        startLine,
        endLine
    };
    tableEditGridData = parsed.rows.map((r) => [...r]);

    document.getElementById('tbl-edit-caption').value = parsed.caption;
    document.getElementById('tbl-edit-label').value = parsed.label;
    const posSelect = document.getElementById('tbl-edit-pos');
    if (posSelect) {
        if (!Array.from(posSelect.options).some((o) => o.value === parsed.pos)) {
            const opt = document.createElement('option');
            opt.value = parsed.pos;
            opt.textContent = parsed.pos;
            posSelect.appendChild(opt);
        }
        posSelect.value = parsed.pos;
    }
    document.getElementById('tbl-edit-vlines').checked = parsed.hasVlines;
    renderTableEditGrid();
    document.getElementById('table-edit-modal').style.display = 'block';
}

function applyTableGuiEdit() {
    if (!activeGuiEditBlock || activeGuiEditBlock.type !== 'table' || !editor) return;
    const { env, startLine, endLine } = activeGuiEditBlock;
    const caption = escapeLatexCaptionPreservingCommands((document.getElementById('tbl-edit-caption').value || '').trim());
    const label = (document.getElementById('tbl-edit-label').value || '').trim();
    const pos = (document.getElementById('tbl-edit-pos').value || 'htbp').trim();
    const hasVlines = Boolean(document.getElementById('tbl-edit-vlines').checked);

    const cols = tableEditGridData.length ? tableEditGridData[0].length : 2;
    const colSpec = hasVlines ? `|${Array(cols).fill('c').join('|')}|` : Array(cols).fill('c').join('');

    const out = [`\\begin{${env}}[${pos}]`, '    \\centering'];
    if (caption) out.push(`    \\caption{${caption}}`);
    if (label) out.push(`    \\label{${label}}`);
    out.push(`    \\begin{tabular}{${colSpec}}`);
    out.push('        \\hline');
    tableEditGridData.forEach((row, idx) => {
        const rowLine = row.map((c) => (c || '').trim()).join(' & ');
        out.push(`        ${rowLine} \\\\`);
        if (idx === 0 || idx === tableEditGridData.length - 1) {
            out.push('        \\hline');
        }
    });
    out.push('    \\end{tabular}');
    out.push(`\\end{${env}}`);

    const foldMark = findFoldMarkForRange(startLine, endLine);
    if (foldMark) foldMark.clear();
    const endLineText = editor.getLine(endLine) || '';
    editor.getDoc().replaceRange(
        out.join('\n'),
        { line: startLine, ch: 0 },
        { line: endLine, ch: endLineText.length }
    );
    closeModal('table-edit-modal');
    scheduleLatexBlockDecorations(true);
    editor.focus();
}
