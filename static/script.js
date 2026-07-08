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
            "Cmd-F": function () { toggleSearchPanel(true); }
        }
    });
    let autoSaveTimeout;

    editor.on('change', () => {
        if (!currentFilePath) return;
        updateOutline();
        if (isMarkdownFile(currentFilePath)) {
            renderMarkdownPreview(editor.getValue());
        }
        markCompileStale();
        const btn = document.getElementById('save-btn');
        if (!btn.innerHTML.includes('*')) {
            btn.innerHTML = '<i class="far fa-save"></i> Save *';
            btn.style.backgroundColor = 'var(--error)';
        }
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
    if (label) {
        if (mainFilePath) {
            const fname = mainFilePath.split('/').pop();
            label.textContent = `(${fname})`;
            label.title = mainFilePath;
        } else {
            label.textContent = "(None)";
        }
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
            contentDiv.innerHTML = `<span class="caret"></span> <span class="icon"><i class="fas fa-folder"></i></span> ${key}`;
            contentDiv.dataset.path = fullPath;
            contentDiv.dataset.type = "directory";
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

            contentDiv.innerHTML = `<span class="icon"><i class="${iconClass}"></i></span> ${key}${mainIndicator}`;
            contentDiv.className = `file-item ${extraClass}`;
            contentDiv.dataset.path = fullPath;
            contentDiv.dataset.type = "file";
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
        document.getElementById('current-file').innerHTML = '<i class="far fa-file"></i> <span>No file selected</span>';
        document.getElementById('current-file').title = 'No file selected';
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
    const markdownPreview = document.getElementById('markdown-preview');
    if (!pdfPreview || !markdownPreview) return;
    pdfPreview.style.display = mode === 'markdown' ? 'none' : 'block';
    markdownPreview.style.display = mode === 'markdown' ? 'block' : 'none';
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

        setPreviewMode('pdf');
        document.getElementById('pdf-preview').src = `/api/raw/${encodeFilePath(path)}?t=${new Date().getTime()}`;
        rememberOpenFile(path);
        updateActiveFileInTree(path);
        updateButtonStates(path);
        resetSaveButton();
        setCompileButtonState('idle');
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

        setPreviewMode('pdf');
        document.getElementById('pdf-preview').src = `/pdf?file=${encodeURIComponent(path)}&t=${new Date().getTime()}`;
        rememberOpenFile(path);
        updateButtonStates(path);
        updateActiveFileInTree(path);
        resetSaveButton();
        setCompileButtonState('idle');

        return;
    }

    const res = await fetch(`/api/files/${encodeFilePath(path)}`);
    if (res.ok) {
        const data = await res.json();
        editor.setOption('readOnly', false);
        editor.setOption('mode', path.endsWith('.bib') ? 'text/plain' : (isMarkdownFile(path) ? 'markdown' : 'stex'));
        setEditorContent(data.content);
        currentFilePath = path;
        const currentFileEl = document.getElementById('current-file');
        currentFileEl.innerHTML = `<i class="${getFileIconClass(path)}"></i> <span>${path}</span>`;
        currentFileEl.title = path;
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
    btn.innerHTML = '<i class="far fa-save"></i> Save';
    btn.style.backgroundColor = 'var(--primary)';
    btn.style.color = 'white';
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
    const refBtn = actionButtons.find(btn => btn.innerText.includes('+Ref'));
    const setMainBtn = document.getElementById('set-main-btn');
    const isAlwaysEnabled = (btn) => btn.id === 'codex-toggle-btn';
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
            } else if (btn.id !== 'save-btn') {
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
            btn.innerHTML = '<i class="fas fa-check"></i> Saved!';
            btn.style.backgroundColor = 'var(--success)';
            setTimeout(() => {
                btn.innerHTML = '<i class="far fa-save"></i> Save';
                btn.style.backgroundColor = 'var(--primary)';
            }, 1000);
        } else {
            const btn = document.getElementById('save-btn');
            if (btn.innerHTML.includes('*')) {
                btn.innerHTML = '<i class="far fa-save"></i> Save';
                btn.style.backgroundColor = 'var(--primary)';
            }
        }
    } else {
        if (!silent) alert('Failed to save');
    }
}

async function compileLatex() {
    if (isCompiling) return;
    isCompiling = true;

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
    logArea.textContent = 'Compiling...';

    try {
        const res = await fetch('/api/compile', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                filename: targetFile,
                source_filename: sourceFile,
                line: cursorLine
            })
        });
        const data = await res.json();

        btn.disabled = false;
        const logContent = document.getElementById('log-content');
        const tsGuide = document.getElementById('troubleshooting-guide');
        
        if (data.status === 'success') {
            setCompileButtonState('compiled');
            const logContainer = document.getElementById('log-container');
            if (data.warnings && data.warnings.length) {
                logContent.textContent = data.warnings.join('\n\n');
                logContent.className = '';
                if (logContainer) logContainer.style.display = 'block';
            } else {
                logContent.textContent = '';
                logContent.className = '';
                if (logContainer) logContainer.style.display = 'none';
            }
            if (tsGuide) tsGuide.style.display = 'none';
            if (data.pdf_path) {
                const preview = document.getElementById('pdf-preview');
                const pageHash = data.page ? `#page=${data.page}` : '';
                const pdfUrl = `/pdf?file=${encodeURIComponent(data.pdf_path)}&t=${new Date().getTime()}${pageHash}`;
                preview.src = pdfUrl;
                if (preview.tagName === 'EMBED') {
                    const parent = preview.parentElement;
                    const newEmbed = preview.cloneNode();
                    newEmbed.src = pdfUrl;
                    parent.replaceChild(newEmbed, preview);
                }
            }
        } else {
            setCompileButtonState('error');
            logContent.textContent = data.logs || 'Compilation failed.';
            logContent.className = 'error';
            if (tsGuide) tsGuide.style.display = 'block';
            const logContainer = document.getElementById('log-container');
            if (logContainer.style.display === 'none' || logContainer.style.display === '') {
                logContainer.style.display = 'block';
            }
        }
    } catch (e) {
        setCompileButtonState('error');
        btn.disabled = false;
        alert('Error compiling: ' + e);
    } finally {
        isCompiling = false;
    }
}

function setCompileButtonState(state) {
    const btn = document.getElementById('compile-btn');
    btn.classList.remove('compiling', 'compiled', 'compile-error', 'compile-stale');

    if (state === 'compiling') {
        btn.classList.add('compiling');
        btn.innerHTML = '<i class="fas fa-spinner"></i> Compiling...';
        return;
    }

    if (state === 'compiled') {
        btn.classList.add('compiled');
        btn.innerHTML = '<i class="fas fa-check"></i> Compiled';
        setTimeout(() => {
            if (!isCompiling) {
                btn.classList.remove('compiled');
                btn.innerHTML = '<i class="fas fa-play"></i> Compile';
            }
        }, 1600);
        return;
    }

    if (state === 'error') {
        btn.classList.add('compile-error');
        btn.innerHTML = '<i class="fas fa-exclamation-triangle"></i> Failed';
        return;
    }

    btn.innerHTML = '<i class="fas fa-play"></i> Compile';
}

function markCompileStale() {
    if (isCompiling || !currentFilePath || !currentFilePath.endsWith('.tex')) return;
    const btn = document.getElementById('compile-btn');
    btn.classList.remove('compiled', 'compile-error');
    btn.classList.add('compile-stale');
    btn.innerHTML = '<i class="fas fa-play"></i> Compile *';
}

function encodeFilePath(path) {
    return path.split('/').map(part => encodeURIComponent(part)).join('/');
}



function toggleLogs() {
    const logContainer = document.getElementById('log-container');
    logContainer.style.display = 'none';
}

async function copyLogs() {
    const text = document.getElementById('log-content').textContent;
    if (!text) return;
    try {
        await navigator.clipboard.writeText(text);
    } catch (e) {
        const range = document.createRange();
        range.selectNodeContents(document.getElementById('log-content'));
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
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
        document.getElementById('current-file').innerHTML = '<i class="far fa-file"></i> <span>No file selected</span>';
        document.getElementById('current-file').title = 'No file selected';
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

function insertImageCode(imagePath) {
    if (!currentFilePath || !currentFilePath.endsWith('.tex')) {
        alert('画像を挿入するTeXファイルを開いてください。');
        return;
    }
    const texPath = relativePath(getCurrentFileDirectory(), imagePath);
    const filename = imagePath.split('/').pop();
    const label = filename.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '-');
    const texCode = `\\begin{figure}[htbp]\n    \\centering\n    \\includegraphics[width=\\linewidth,height=0.75\\textheight,keepaspectratio]{${texPath}}\n    \\caption{${filename}}\n    \\label{fig:${label}}\n\\end{figure}\n`;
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
        insertImageCode(data.path);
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

    const file1Name = data1.filename || file1.name;
    const file2Name = data2.filename || file2.name;
    const file1Path = relativePath(getCurrentFileDirectory(), data1.path);
    const file2Path = relativePath(getCurrentFileDirectory(), data2.path);
    const texCode = `
\\begin{figure}[htbp]
  \\begin{minipage}[b]{0.45\\linewidth}
    \\centering
    \\includegraphics[width=\\linewidth,height=0.45\\textheight,keepaspectratio]{${file1Path}}
    \\caption{${file1Name}}
    \\label{fig:${file1Name}}
  \\end{minipage}
  \\hfill
  \\begin{minipage}[b]{0.45\\linewidth}
    \\centering
    \\includegraphics[width=\\linewidth,height=0.45\\textheight,keepaspectratio]{${file2Path}}
    \\caption{${file2Name}}
    \\label{fig:${file2Name}}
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

async function showGitConfigModal() {
    document.getElementById('git-config-modal').style.display = 'block';
    document.getElementById('git-config-status').textContent = '設定を読み込んでいます...';
    clearGitLog();
    try {
        const res = await fetch('/api/git/config');
        const data = await readResponseData(res);
        if (!res.ok) throw new Error(data.detail || '設定を読み込めませんでした。');
        gitIsRepository = Boolean(data.is_repository);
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
    const name = document.getElementById('git-user-name').value.trim();
    const email = document.getElementById('git-user-email').value.trim();
    const remote_url = document.getElementById('git-remote-url').value.trim();
    const status = document.getElementById('git-config-status');
    status.textContent = '保存しています...';
    try {
        const res = await fetch('/api/git/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, email, remote_url })
        });
        const data = await readResponseData(res);
        if (res.ok) {
            gitIsRepository = true;
            document.getElementById('git-config-status').textContent = 'Git設定を保存しました。';
            showGitLog('Git初期設定を保存しました。');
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
    document.getElementById('git-ssh-instructions').textContent = data.instructions || '';
    document.getElementById('git-ssh-public-key').value = data.public_key || '';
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
    } else {
        status.textContent = data.update_available
            ? `${data.changes.length}件のアップデートがあります。`
            : '現在のツールは最新版です。';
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
    showToolUpdateLog(
        `upstream: ${data.upstream}\n` +
        `前回適用: ${data.applied_commit || '(記録なし)'}\n` +
        `取得先: ${data.commit}\n` +
        `安全確認: ${data.safety_message}\n` +
        `保持対象: ${data.preserved.join(', ')}`
    );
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
        document.getElementById('tool-update-status').textContent =
            'アップデートを適用しました。start.batから再起動してください。';
        document.getElementById('tool-update-apply-btn').style.display = 'none';
        showToolUpdateLog(data.log || 'アップデートが完了しました。');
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
