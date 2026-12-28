import {
    LAUNCHER_STORAGE_KEY, collectLauncherFiles, launcherFileId, launcherFolderScope,
    migrateLauncherPreferences, readLauncherPreferences, normalizeLauncherPreferences, orderedLauncherFiles,
    reorderLauncherFiles, setLauncherPinned
} from './launcher-model.js';
import { bindGlassPointer } from './glass-material.js';
import { createLiquidMenu } from './launcher-glass.js';
import { createLauncherMotion } from './launcher-motion.js';
import { bindLauncherPointerDrag } from './launcher-pointer-drag.js';
import { glassLuminance, observeIconTones } from './launcher-contrast.js';
import { createIconHydrator } from './icon-hydration.js';
import { formatFileSize } from './views/file-view.js';
import { launcherFallbackIcon } from './launcher-icons.js';
import { desktopSnapshotFingerprint, readDesktopSnapshot, writeDesktopSnapshot } from './snapshot.js';
import { getLauncherOptions } from './launcher-appearance.js';
import { mountPdfPreview } from './launcher-pdf-preview.js';

const { invoke } = window.__TAURI__.core;
const root = document.getElementById('launcher');
const $ = selector => root.querySelector(selector);
const search = $('#spaceSearch'), lists = $('#spaceLists'), fileGrid = $('#fileGrid'), pinnedGrid = $('#pinnedGrid');
const filters = $('.launcher-filters'), breadcrumb = $('.launcher-breadcrumb'), status = $('#spaceStatus');
const preview = $('#filePreview'), previewContent = $('#previewContent'), menu = $('#fileMenu');
const background = $('.launcher-inner');
const dropZone = $('#pinDropZone'), undoButton = $('#undoSpaceEdit');
let lastEdit = null;
const nodes = new Map(), unlisteners = [];
const iconSources = new WeakMap();
let iconRevision = 0;
let previewReturnId = '', menuReturnId = '', disposePdfPreview = null;
const state = {
    files: [], folders: [], filter: 'all', query: '', selected: '', activeId: '', visible: false,
    previewFile: null, previewOpen: false, previewRevision: 0, folderRevision: 0,
    scan: null, scanPromise: null, scanDirty: true, openPromise: null, drag: null,
    pendingRender: false, menuFile: null, poll: null, destroyed: false, nativeSession: null
};
let preferences = normalizeLauncherPreferences({}), preferencesWritable = false, metadataError = '', closeRevision = 0, previewMotionRevision = 0;
let groupCache = null, pinCache = null;
let composing = false;
let backdropGrid = null, contrastFrame = 0, pendingInkScope = null;
const lowerNames = new WeakMap();
const getLowerName = file => {
    if (!file) return '';
    let value = lowerNames.get(file);
    if (value === undefined) {
        value = String(file.name || '').toLocaleLowerCase();
        lowerNames.set(file, value);
    }
    return value;
};
const contrastMedia = window.matchMedia('(prefers-contrast: more), (prefers-reduced-transparency: reduce), (forced-colors: active)');
const hydrator = createIconHydrator({ invoke, document, window });
const motion = createLauncherMotion({
    root, panel: root, material: $('.launcher-material'), inner: $('.launcher-inner'), lists,
    reducedMotion: () => getLauncherOptions().reducedMotion === true
});
const liquidMenu = createLiquidMenu(menu, motion);
const glassPointer = bindGlassPointer(root, [
    '.launcher-file', '.launcher-menu button', '.launcher-filters button', '.launcher-search',
    '.launcher-breadcrumb button', '.icon-button', '#previewOpen', '#resetSpaceFilter', '#undoSpaceEdit'
].join(','));
const keyboardHelp = document.createElement('p');
keyboardHelp.id = 'spaceKeyboardHelp'; keyboardHelp.hidden = true;
keyboardHelp.textContent = '方向键切换项目，Enter 打开，空格预览，Shift+F10 打开菜单可固定或取消固定。Ctrl+Shift+左右方向键调整顺序，Ctrl+Z 撤销，Tab 离开文件区。';
lists.append(keyboardHelp);
for (const [grid, label] of [[pinnedGrid, '固定项目'], [fileGrid, '文件与应用']]) {
    grid.setAttribute('role', 'list'); grid.setAttribute('aria-label', label);
}
menu.setAttribute('role', 'menu');
for (const item of menu.children) if (!item.hasAttribute('role')) item.setAttribute('role', 'none');
for (const button of menu.querySelectorAll('button')) button.setAttribute('role', 'menuitem');

function setStatus(message, error = false) {
    status.textContent = message; status.dataset.error = String(error);
    scheduleBackdropInk();
}
observeIconTones(lists);
const visibleCards = new Set();
const inkObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
        if (entry.isIntersecting && entry.target.isConnected) visibleCards.add(entry.target);
        else visibleCards.delete(entry.target);
    }
    scheduleBackdropInk();
}, { root: lists, rootMargin: '64px' });
const inkControls = '.launcher-header h1,.launcher-search,.launcher-search kbd,.launcher-header .icon-button,.launcher-filters button,.launcher-breadcrumb button,#folderName,#folderSummary,#spaceStatus,#undoSpaceEdit,.launcher-hints,.drag-hint,#pinDropZone,#spaceEmpty,.launcher-lists h2';
function scheduleBackdropInk(scope = 'all') {
    pendingInkScope = !pendingInkScope || pendingInkScope === scope ? scope : 'all';
    if (contrastFrame || !state.visible || state.destroyed) return;
    contrastFrame = requestAnimationFrame(() => {
        const activeScope = pendingInkScope || 'all';
        pendingInkScope = null;
        contrastFrame = 0;
        if (!state.visible || state.destroyed) return;
        const width = root.clientWidth, height = root.clientHeight;
        if (!width || !height) return;
        if (!backdropGrid || document.documentElement.dataset.nativeBackdrop === 'unavailable' || contrastMedia.matches) {
            for (const node of root.querySelectorAll('[data-ink]')) {
                delete node.dataset.ink; node.removeAttribute('data-seam');
            }
            return;
        }
        const lightGlass = document.documentElement.dataset.appearance === 'light';
        const opacity = getLauncherOptions().glassOpacity / 100;
        const luminanceAt = (x, y) => glassLuminance(backdropGrid, x / width, y / height, lightGlass, opacity);
        const crossover = .205;
        const updates = [];
        function sample(target, anchor = target, alignLeft = false, caption = false) {
            if (!anchor.offsetWidth || !anchor.offsetHeight) return;
            let x = alignLeft ? Math.min(24, anchor.offsetWidth / 2) : anchor.offsetWidth / 2;
            let y = caption ? Math.min(13, anchor.offsetHeight / 2) : anchor.offsetHeight / 2;
            for (let node = anchor; node && node !== root; node = node.offsetParent) {
                x += node.offsetLeft; y += node.offsetTop;
            }
            if (lists.contains(anchor)) y -= lists.scrollTop;
            const center = luminanceAt(x, y);
            const ink = center > crossover ? 'light' : 'dark';
            let seam = false;
            if (caption) {
                const levels = [center, luminanceAt(x - anchor.offsetWidth / 2, y),
                    luminanceAt(x + anchor.offsetWidth / 2, y), luminanceAt(x, y + anchor.offsetHeight / 2)];
                const low = Math.min(...levels), high = Math.max(...levels);
                // A smooth gradient can cross the ink threshold without needing a backplate.
                seam = low <= crossover && high > crossover && high - low > .13;
            }
            updates.push({ target, ink, seam });
        }
        if (activeScope !== 'list') {
            if (!menu.hidden) sample(menu);
            for (const target of root.querySelectorAll(inkControls)) {
                sample(target, target, target.matches('h2,.launcher-search,#pinDropZone,#folderSummary'));
            }
        }
        if (activeScope !== 'chrome') {
            for (const card of visibleCards) {
                sample(card, card.querySelector('.file-art'));
                sample(card.querySelector('.file-name'), undefined, false, true);
            }
        }
        for (const { target, ink, seam } of updates) {
            if (target.dataset.ink !== ink) target.dataset.ink = ink;
            target.toggleAttribute('data-seam', seam);
        }
    });
}
const scheduleListInk = () => scheduleBackdropInk('list');
const scheduleFullInk = () => scheduleBackdropInk('all');
function fileKind(file) {
    if (file.is_folder) return 'folder';
    if (file.app_id || file.category === 'program') return 'app';
    return ['document', 'image'].includes(file.category) ? file.category : 'other';
}
function scope() { return state.folders.length ? launcherFolderScope(state.folders.at(-1).path) : 'root'; }
function currentFiles() { return state.folders.length ? state.folders.at(-1).items : state.files; }
function pinnedIndex() {
    if (pinCache?.preferences !== preferences) pinCache = { preferences,
        ids: new Set(preferences.pinned.map(launcherFileId)), paths: new Set(preferences.pinned.map(file => launcherFolderScope(file.path))) };
    return pinCache;
}
function isPinned(file) {
    const index = pinnedIndex();
    return index.ids.has(launcherFileId(file)) || index.paths.has(launcherFolderScope(file.path));
}
function knownFile(id) {
    return currentFiles().find(file => launcherFileId(file) === id)
        || state.files.find(file => launcherFileId(file) === id)
        || preferences.pinned.find(file => launcherFileId(file) === id);
}
function matches(file) {
    return (state.filter === 'all' || fileKind(file) === state.filter)
        && (!state.query || getLowerName(file).includes(state.query.toLocaleLowerCase()));
}
const filterButtons = [...filters.querySelectorAll('[data-filter]')];
for (const button of filterButtons) {
    const count = document.createElement('span');
    count.className = 'filter-count';
    button.append(count);
}
function groups({ filtered = true } = {}) {
    const atRoot = !state.folders.length;
    const files = currentFiles(), key = scope();
    // Search and category filters reuse sorted lanes. A scan, folder read or
    // preference transaction replaces its array/object and invalidates this cache.
    if (!groupCache || groupCache.rootFiles !== state.files || groupCache.files !== files
        || groupCache.preferences !== preferences || groupCache.scope !== key) {
        const live = new Map(state.files.map(file => [launcherFileId(file), file]));
        const livePaths = new Map(state.files.map(file => [launcherFolderScope(file.path), file]));
        const pins = atRoot ? preferences.pinned.map(file => live.get(launcherFileId(file)) || livePaths.get(launcherFolderScope(file.path)) || file) : [];
        const pinnedIds = new Set(pins.map(launcherFileId));
        const pinnedPaths = new Set(pins.map(file => launcherFolderScope(file.path)));
        groupCache = { rootFiles: state.files, files, preferences, scope: key,
            pinned: orderedLauncherFiles(pins, preferences, 'pinned'),
            ordered: orderedLauncherFiles(files, preferences, key).filter(file => !atRoot || !pinnedIds.has(launcherFileId(file)) && !pinnedPaths.has(launcherFolderScope(file.path))) };
    }
    return {
        pinned: groupCache.pinned.filter(file => !filtered || matches(file)),
        files: groupCache.ordered.filter(file => !filtered || matches(file))
    };
}
function savePreferences(next) {
    if (!preferencesWritable) {
        setStatus(metadataError || '固定与排序设置暂时只读，原数据已保留；重新打开空间后可重试。', true);
        return false;
    }
    const normalized = normalizeLauncherPreferences(next);
    try {
        // A failed legacy migration must finish its backup before a user edit
        // can replace v2; a transient failure never discards the loaded state.
        if (localStorage.getItem(LAUNCHER_STORAGE_KEY) === null) migrateLauncherPreferences(localStorage);
        const stored = readLauncherPreferences(localStorage);
        if (JSON.stringify(stored) !== JSON.stringify(preferences)) {
            preferences = stored; clearUndo(); render();
            setStatus('固定与排序已在其他窗口更新，请再试一次');
            return false;
        }
        localStorage.setItem(LAUNCHER_STORAGE_KEY, JSON.stringify(normalized));
        preferences = normalized; metadataError = ''; return true;
    } catch (error) {
        setStatus(`无法保存固定与排序设置 · ${String(error)}`, true); return false;
    }
}
function updateNode(node, file, lane) {
    const id = launcherFileId(file), button = node.querySelector('.launcher-file'), pin = node.querySelector('.pin-button');
    node.dataset.id = id; node.dataset.lane = lane; node.dataset.selected = String(state.selected === id);
    button.tabIndex = -1; pin.tabIndex = -1;
    const previousIcon = iconSources.get(button), source = file.icon || null;
    if (button.dataset.path !== file.path || previousIcon?.source !== source || previousIcon?.revision !== iconRevision) {
        button.removeAttribute('data-icon-loaded');
        const holder = button.querySelector('.file-icon');
        holder.classList.remove('file-icon-real');
        holder.innerHTML = launcherFallbackIcon(file);
        if (source) {
            const image = document.createElement('img'); image.src = source; image.alt = ''; image.className = 'file-icon-img';
            holder.classList.add('file-icon-real'); holder.replaceChildren(image); button.dataset.iconLoaded = 'true';
        } else if (fileKind(file) === 'document') {
            const ext = document.createElement('span'); ext.className = 'file-extension';
            ext.textContent = (file.extension || file.name.split('.').pop() || '').slice(0, 6).toUpperCase(); ext.dataset.extension = ext.textContent.toLowerCase(); holder.append(ext);
        }
        iconSources.set(button, { source, revision: iconRevision });
    }
    button.dataset.path = file.path; button.dataset.name = file.name; button.dataset.isFolder = String(file.is_folder === true);
    if (file.app_id) button.dataset.appId = file.app_id; else delete button.dataset.appId;
    if (!file.app_id && file.category === 'program') button.dataset.iconKind = 'file'; else delete button.dataset.iconKind;
    button.querySelector('.file-icon').dataset.kind = fileKind(file);
    const artwork = button.querySelector('.file-art');
    artwork.dataset.kind = fileKind(file); artwork.dataset.media = file.category || 'other';
    button.querySelector('.file-name > span').textContent = file.name; button.title = file.name;
    const pinned = isPinned(file);
    pin.setAttribute('aria-pressed', String(pinned)); pin.setAttribute('aria-label', `${pinned ? '取消固定' : '固定'} ${file.name}`);
    pin.title = pinned ? '取消固定' : '固定到空间';
}
function cardFor(file, lane) {
    const id = launcherFileId(file);
    let node = nodes.get(id);
    if (!node) {
        node = document.createElement('article'); node.className = 'launcher-card';
        node.setAttribute('role', 'listitem');
        node.innerHTML = '<button class="launcher-file file-item" type="button" draggable="false" tabindex="-1" aria-describedby="spaceKeyboardHelp" aria-haspopup="menu" aria-controls="fileMenu" aria-keyshortcuts="Enter Space Shift+F10"><span class="file-art glass-icon-tile"><span class="file-icon"></span></span><span class="file-name"><span></span></span></button><button type="button" class="pin-button" draggable="false" tabindex="-1"><i class="ri-pushpin-line" aria-hidden="true"></i></button>';
        nodes.set(id, node); inkObserver.observe(node);
    }
    updateNode(node, file, lane); return node;
}
function syncGrid(grid, files, lane) {
    const ids = new Set(files.map(launcherFileId));
    for (const node of [...grid.children]) if (!ids.has(node.dataset.id)) node.remove();
    files.forEach((file, index) => {
        const node = cardFor(file, lane);
        if (grid.children[index] !== node) grid.insertBefore(node, grid.children[index] || null);
    });
    grid.dataset.lane = lane;
}
function releaseDetachedCards() {
    for (const [id, node] of nodes) {
        if (node.isConnected) continue;
        motion.cancel(node);
        inkObserver.unobserve(node); visibleCards.delete(node);
        nodes.delete(id);
    }
}
function syncFileNavigation(preferredId = state.activeId) {
    const cards = [...lists.querySelectorAll('.launcher-card[data-id]')];
    const ids = new Set(cards.map(node => node.dataset.id));
    state.activeId = ids.has(preferredId) ? preferredId : ids.has(state.selected) ? state.selected : cards[0]?.dataset.id || '';
    if (state.selected && !ids.has(state.selected)) state.selected = state.activeId;
    for (const node of cards) {
        const current = node.dataset.id === state.selected, button = node.querySelector('.launcher-file');
        button.tabIndex = node.dataset.id === state.activeId ? 0 : -1;
        button.setAttribute('aria-current', String(current));
        node.dataset.selected = String(current);
    }
}
function render({ instant = false, preserveStatus = false } = {}) {
    if (state.drag) { state.pendingRender = true; return; }
    const focusedId = document.activeElement?.closest('.launcher-card[data-id]')?.dataset.id;
    const visible = groups(), total = visible.pinned.length + visible.files.length;
    motion.layout(() => {
        syncGrid(pinnedGrid, visible.pinned, 'pinned'); syncGrid(fileGrid, visible.files, scope());
        $('#pinnedSection').hidden = !visible.pinned.length; $('#filesTitle').hidden = !visible.pinned.length;
        $('#spaceEmpty').hidden = total > 0;
        $('#emptyMessage').textContent = state.query ? '没有找到匹配的文件' : state.folders.length ? '这个文件夹是空的' : state.filter !== 'all' ? '这个类别还没有文件' : state.scan ? '桌面上还没有可显示的文件' : '正在读取文件…';
        $('#resetSpaceFilter').hidden = total > 0 || (!state.query && state.filter === 'all');
        $('#resetSpaceFilter').textContent = state.query ? '清除搜索' : '查看全部项目';
        search.placeholder = state.folders.length ? '搜索当前文件夹' : '搜索文件、文件夹与应用';
        search.setAttribute('aria-label', search.placeholder);
        filters.hidden = state.folders.length > 0; breadcrumb.hidden = !state.folders.length;
        $('#folderName').textContent = state.folders.at(-1)?.name || '';
        const trail = $('#folderTrail'); trail.replaceChildren();
        state.folders.slice(0, -1).forEach((folder, depth) => {
            const separator = document.createElement('span'); separator.textContent = '/'; separator.setAttribute('aria-hidden', 'true');
            const button = document.createElement('button'); button.type = 'button'; button.textContent = folder.name;
            button.title = folder.path; button.dataset.depth = String(depth); trail.append(separator, button);
        });
        const folder = state.folders.at(-1), summary = $('#folderSummary');
        summary.hidden = !folder?.truncated;
        summary.textContent = folder?.truncated ? `已加载 ${folder.items.length} 项，共 ${folder.totalCount} 项。搜索仅覆盖已加载内容，可在资源管理器中查看全部。` : '';
        if (!filters.hidden) {
            const counts = { all: 0, app: 0, document: 0, folder: 0, image: 0, other: 0 };
            const term = state.query.toLocaleLowerCase();
            for (const lane of [groupCache.pinned, groupCache.ordered]) {
                for (const file of lane) {
                    if (term && !getLowerName(file).includes(term)) continue;
                    counts.all++;
                    counts[fileKind(file)]++;
                }
            }
            for (const button of filterButtons) {
                button.setAttribute('aria-pressed', String(button.dataset.filter === state.filter));
                button.querySelector('.filter-count').textContent = counts[button.dataset.filter];
            }
        }
    }, { instant });
    syncFileNavigation(focusedId || state.activeId);
    releaseDetachedCards();
    if (focusedId && !background.inert && !root.inert) restoreFileFocus(state.activeId);
    scheduleBackdropInk();
    motion.indicator(filters, filters.querySelector(`[data-filter="${state.filter}"]`), instant);
    hydrator.hydrate(root);
    if (!preserveStatus) {
        const file = knownFile(state.selected);
        setStatus(metadataError || (file ? `${file.name}${file.is_folder ? ' · 文件夹' : formatFileSize(file.size) ? ` · ${formatFileSize(file.size)}` : ''}` : `${total} 个项目`), !!metadataError);
    }
}
function select(id, focus = false) {
    const file = knownFile(id); if (!file) return;
    state.selected = id;
    syncFileNavigation(id);
    setStatus(`${file.name}${file.is_folder ? ' · 文件夹' : formatFileSize(file.size) ? ` · ${formatFileSize(file.size)}` : ''}`);
    if (focus) nodes.get(id)?.querySelector('.launcher-file').focus({ preventScroll: true });
}
function restoreFileFocus(id) {
    const target = nodes.get(id)?.querySelector('.launcher-file');
    if (target?.isConnected && !background.inert) target.focus({ preventScroll: true });
    else if (state.visible && !root.inert) search.focus({ preventScroll: true });
}
function closeMenu({ restoreFocus = false } = {}) {
    const id = menuReturnId;
    liquidMenu.cancel();
    glassPointer.clear();
    menu.hidden = true; state.menuFile = null; menuReturnId = '';
    if (restoreFocus) restoreFileFocus(id);
}
function clearUndo() {
    lastEdit = null;
    undoButton.hidden = true;
}
function commitEdit(next, file, message, instant = false) {
    const previous = preferences;
    if (JSON.stringify(previous) === JSON.stringify(next) || !savePreferences(next)) return;
    const id = launcherFileId(file);
    lastEdit = { previous, id, name: file.name };
    undoButton.hidden = false;
    undoButton.title = `撤销：${message} · ${file.name}（Ctrl+Z）`;
    undoButton.setAttribute('aria-label', undoButton.title);
    state.selected = state.activeId = id;
    closeMenu(); render({ instant });
    setStatus(`${message} · ${file.name}`);
}
function undoEdit() {
    if (!lastEdit || !savePreferences(lastEdit.previous)) return;
    const { id, name } = lastEdit;
    clearUndo();
    state.selected = state.activeId = id;
    render({ instant: true });
    restoreFileFocus(id);
    setStatus(`已撤销 · ${name}`);
}
undoButton.addEventListener('click', undoEdit);
function togglePin(file) {
    if (!file) return;
    const pin = !isPinned(file);
    const next = setLauncherPinned(preferences, file, pin);
    if (pin && next.pinned.length === preferences.pinned.length) {
        setStatus('无法添加到固定区', true);
        return;
    }
    commitEdit(next, file, pin ? '已固定' : '已取消固定');
}
async function scan({ force = false } = {}) {
    if (state.scanPromise) return state.scanPromise;
    if (!force && !state.scanDirty && state.files.length) return;
    state.scanDirty = false;
    $('#refreshSpace').disabled = true;
    const previous = state.scan;
    const operation = (async () => {
        try {
            const result = await invoke('desktop_scan');
            if (state.destroyed) return;
            const changed = desktopSnapshotFingerprint(result) !== desktopSnapshotFingerprint(state.scan);
            state.scan = result; state.files = collectLauncherFiles(result);
            if (changed) { writeDesktopSnapshot(localStorage, result); render(); }
            else if (force && !state.previewOpen) render({ instant: true });
        } catch (error) {
            state.scanDirty = true;
            if (!previous && !state.files.length) $('#emptyMessage').textContent = '暂时无法读取文件，可点击刷新重试';
            setStatus(`读取文件失败 · ${String(error)}`, true);
        } finally { $('#refreshSpace').disabled = false; }
    })();
    state.scanPromise = operation;
    try { await operation; } finally { if (state.scanPromise === operation) state.scanPromise = null; }
}
function startPolling() {
    clearInterval(state.poll);
    state.poll = setInterval(() => { if (state.visible && !state.drag && !state.previewOpen && !state.folders.length) void scan({ force: true }); }, 15_000);
}
async function reveal(payload = {}) {
    if (Number.isSafeInteger(payload.session)) {
        if (state.nativeSession !== null && payload.session < state.nativeSession) return;
        state.nativeSession = payload.session;
    }
    if (typeof payload.lightBackground === 'boolean') {
        document.documentElement.dataset.appearance = payload.lightBackground ? 'light' : 'dark';
    }
    if (Array.isArray(payload.backgroundLuminance) && payload.backgroundLuminance.length === 45
        && payload.backgroundLuminance.every(value => Number.isFinite(value) && value >= 0 && value <= 1)) {
        backdropGrid = payload.backgroundLuminance;
    } else if (!state.visible) {
        backdropGrid = null;
    }
    closeRevision++; state.visible = true; root.inert = false; root.setAttribute('aria-hidden', 'false');
    scheduleBackdropInk();
    closeMenu(); startPolling();
    void motion.setOpen(true, { instant: payload.reducedMotion === true }); search.focus({ preventScroll: true });
    await scan({ force: state.scanDirty });
}
async function dismiss({ instant = false } = {}) {
    if (!state.visible) return;
    finishDrag();
    const revision = ++closeRevision, session = state.nativeSession;
    state.visible = false; state.folderRevision++; clearInterval(state.poll); state.poll = null;
    closeMenu(); await closePreview({ instant: true }); root.inert = true; root.setAttribute('aria-hidden', 'true');
    if (revision !== closeRevision || state.visible || state.destroyed) return;
    // Native hide runs the matching backdrop exit and owns the final deadline,
    // so a suspended renderer cannot leave the glass window on the desktop.
    void motion.setOpen(false, { instant });
    try { await invoke('desktop_space_hide', session === null ? {} : { session }); }
    catch (error) { if (revision === closeRevision) { state.visible = true; root.inert = false; root.setAttribute('aria-hidden', 'false'); void motion.setOpen(true); setStatus(`收起失败 · ${String(error)}`, true); } }
}
async function browse(file) {
    if (!file?.is_folder) return;
    const revision = ++state.folderRevision;
    setStatus(`正在读取 ${file.name}…`);
    try {
        const result = await invoke('desktop_list_folder', { path: file.path });
        if (revision !== state.folderRevision || !state.visible) return;
        await closePreview({ instant: true });
        const origin = { query: search.value, filter: state.filter, scroll: lists.scrollTop, id: launcherFileId(file) };
        state.folders.push({ path: result.path || file.path, name: result.name || file.name, items: Array.isArray(result.items) ? result.items : [], origin, truncated: result.truncated === true, totalCount: result.total_count ?? result.items?.length ?? 0 });
        state.query = ''; search.value = ''; state.filter = 'all'; state.selected = ''; lists.scrollTop = 0; closeMenu(); render();
    } catch (error) { if (revision === state.folderRevision) setStatus(`无法进入文件夹 · ${String(error)}`, true); }
}
function back(depth = state.folders.length - 1) {
    state.folderRevision++;
    const origin = state.folders[depth]?.origin;
    if (!origin) return;
    state.folders.length = depth;
    search.value = origin.query; state.query = origin.query.trim();
    state.filter = origin.filter; state.selected = origin.id; state.activeId = origin.id;
    render();
    lists.scrollTop = origin.scroll;
    restoreFileFocus(origin.id);
}
async function open(file) {
    if (!file || state.openPromise) return;
    if (file.is_folder) { await browse(file); return; }
    const session = closeRevision;
    const operation = (async () => {
        try { await invoke(file.app_id ? 'desktop_open_app' : 'desktop_open_file', { path: file.path }); if (session === closeRevision && state.visible && getLauncherOptions().closeAfterOpen !== false) await dismiss(); }
        catch (error) { if (session === closeRevision) setStatus(`打开失败 · ${String(error)}`, true); }
    })();
    state.openPromise = operation;
    try { await operation; } finally { if (state.openPromise === operation) state.openPromise = null; }
}
function previewOrigin(file) { return nodes.get(launcherFileId(file))?.querySelector('.file-art').getBoundingClientRect(); }
function previewTransform(file) {
    const rect = preview.getBoundingClientRect(), source = previewOrigin(file);
    if (!source?.width || !rect.width) return 'translateY(12px) scale(.94)';
    return `translate(${source.x + source.width / 2 - rect.x - rect.width / 2}px,${source.y + source.height / 2 - rect.y - rect.height / 2}px) scale(${Math.max(.06, source.width / rect.width)},${Math.max(.06, source.height / rect.height)})`;
}
function animatePreview(opened, file, instant = false) {
    const token = ++previewMotionRevision, material = $('.preview-material'), inner = $('.preview-inner'), hidden = preview.hidden;
    if (opened) preview.hidden = false;
    if (!opened && hidden) return Promise.resolve();
    const pose = previewTransform(file), from = hidden ? pose : getComputedStyle(material).transform, fromOpacity = hidden ? 0 : getComputedStyle(material).opacity;
    const textOpacity = hidden ? 0 : getComputedStyle(inner).opacity;
    motion.cancel(material); motion.cancel(inner);
    material.style.transform = opened ? 'none' : pose; material.style.opacity = opened ? '1' : '0'; inner.style.opacity = opened ? '1' : '0';
    if (instant || motion.reduced()) { if (!opened) { preview.hidden = true; clearPreviewContent(); } return Promise.resolve(); }
    return new Promise(resolve => {
        motion.animate(material, [{ transform: from, opacity: fromOpacity }, { transform: opened ? 'none' : pose, opacity: opened ? 1 : 0 }], { duration: opened ? 260 : 200, easing: 'cubic-bezier(.23,1,.32,1)' }, () => { if (token === previewMotionRevision && !state.previewOpen) { preview.hidden = true; clearPreviewContent(); } resolve(); });
        motion.animate(inner, [{ opacity: textOpacity }, { opacity: opened ? 1 : 0 }], { duration: opened ? 200 : 100, delay: opened && hidden ? 50 : 0, easing: 'cubic-bezier(.23,1,.32,1)' });
    });
}
function clearPreviewContent() {
    disposePdfPreview?.(); disposePdfPreview = null;
    previewContent.replaceChildren();
}
function previewMessage(message, path = '') {
    const wrapper = document.createElement('div'); wrapper.className = 'preview-metadata';
    const icon = document.createElement('i'); icon.className = 'ri-file-text-line'; icon.setAttribute('aria-hidden', 'true');
    const text = document.createElement('p'); text.textContent = message; wrapper.append(icon, text);
    if (path) { const code = document.createElement('code'); code.textContent = path; wrapper.append(code); }
    clearPreviewContent(); previewContent.append(wrapper);
}
function renderPreview(result) {
    $('#previewName').textContent = result.name || state.previewFile?.name || '快速预览';
    $('#previewDetails').textContent = [result.extension?.toUpperCase(), formatFileSize(result.size || 0)].filter(Boolean).join(' · ');
    clearPreviewContent();
    if (result.kind === 'text') { const pre = document.createElement('pre'); pre.textContent = result.text || ''; previewContent.append(pre); }
    else if (result.kind === 'image' && /^data:image\/(?:png|jpeg|gif|webp|bmp|avif|x-icon|vnd\.microsoft\.icon);base64,/i.test(result.dataUrl || '')) {
        const image = document.createElement('img'); image.alt = result.name || '图像预览'; image.src = result.dataUrl;
        image.addEventListener('error', () => previewMessage('无法解码此图像，可以用默认应用打开。'), { once: true }); previewContent.append(image);
    } else if (result.kind === 'pdf' && /^data:application\/pdf;base64,/i.test(result.dataUrl || '')) {
        disposePdfPreview = mountPdfPreview(previewContent, result.dataUrl, {
            name: result.name || 'PDF 预览',
            onError: error => previewMessage(`无法读取 PDF：${String(error)}，可使用默认应用打开。`)
        });
    } else previewMessage(result.message || '此格式暂不支持内容预览，可以用默认应用打开。', result.path || '');
}
async function showPreview(file) {
    if (!file) return;
    const revision = ++state.previewRevision;
    previewReturnId = launcherFileId(file);
    state.previewFile = file; state.previewOpen = true; root.dataset.preview = 'true'; closeMenu();
    background.inert = true;
    $('#previewName').textContent = file.name; $('#previewDetails').textContent = '正在读取预览…';
    $('#previewOpen').textContent = file.is_folder ? '进入文件夹' : '打开文件'; previewMessage('正在读取预览…');
    void animatePreview(true, file); $('#previewClose').focus({ preventScroll: true });
    try {
        let result;
        if (file.app_id) result = { ...file, kind: 'metadata', extension: '应用程序', message: '应用程序入口，可直接启动或在文件夹中显示。' };
        else if (file.is_folder) {
            const folder = await invoke('desktop_list_folder', { path: file.path });
            result = { ...file, kind: 'metadata', message: `${folder.total_count ?? folder.items?.length ?? 0} 个项目${folder.items?.length ? `：${folder.items.slice(0, 12).map(item => item.name).join('、')}` : ''}${folder.truncated ? '（内容已截取）' : ''}` };
        } else result = await invoke('desktop_preview_file', { path: file.path });
        if (revision !== state.previewRevision || !state.previewOpen || state.destroyed) return;
        renderPreview(result);
    } catch (error) {
        if (revision !== state.previewRevision || !state.previewOpen) return;
        $('#previewDetails').textContent = '无法预览'; previewMessage(String(error), file.path);
    }
}
function closePreview({ instant = false, restoreFocus = false } = {}) {
    state.previewRevision++; state.previewOpen = false; root.dataset.preview = 'false';
    background.inert = false;
    if (restoreFocus) restoreFileFocus(previewReturnId);
    previewReturnId = '';
    disposePdfPreview?.(); disposePdfPreview = null;
    const file = state.previewFile;
    if (!file || preview.hidden) return Promise.resolve();
    return animatePreview(false, file, instant);
}
function showMenu(event, file, { keyboard = false } = {}) {
    event.preventDefault(); if (!file) return;
    glassPointer.clear();
    menuReturnId = launcherFileId(file);
    select(menuReturnId); state.menuFile = file; menu.hidden = false;
    menu.querySelector('[data-action=pin] span').textContent = isPinned(file) ? '取消固定' : '固定到空间';
    const bounds = root.getBoundingClientRect();
    const anchor = keyboard ? nodes.get(menuReturnId)?.getBoundingClientRect() : null;
    const x = anchor ? anchor.x + Math.min(24, anchor.width / 2) : event.clientX;
    const y = anchor ? anchor.bottom : event.clientY;
    const plain = contrastMedia.matches || document.documentElement.dataset.nativeBackdrop === 'unavailable';
    liquidMenu.show((x - bounds.x) * root.clientWidth / bounds.width,
        (y - bounds.y) * root.clientHeight / bounds.height, keyboard, plain);
    scheduleBackdropInk('chrome');
    menu.querySelector('button').focus({ preventScroll: true });
}
function clearDrop() {
    const drag = state.drag;
    if (!drag) return;
    drag.marker?.classList.remove('drop-before', 'drop-after');
    drag.neighbor?.classList.remove('drop-neighbor');
    if (drag.target === dropZone) dropZone.querySelector('span').textContent = `拖到这里${drag.pinAction}`;
    drag.marker = drag.neighbor = drag.target = null;
    dropZone.classList.remove('is-target');
}
function startDrag(node) {
    const file = knownFile(node.dataset.id);
    if (state.previewOpen || !file || !state.visible) return false;
    state.drag = { id: node.dataset.id, lane: node.dataset.lane, node, file, pinAction: isPinned(file) ? '取消固定' : '固定',
        canReturnToRoot: node.dataset.lane === 'pinned' && state.files.some(item => launcherFileId(item) === node.dataset.id) };
    closeMenu();
    dropZone.querySelector('span').textContent = `拖到这里${state.drag.pinAction}`;
    dropZone.hidden = false;
    root.classList.add('is-dragging');
    node.classList.add('is-dragging'); setStatus(`正在整理 · ${file.name}`);
    return true;
}
function finishDrag() {
    resetPointer();
    if (!state.drag) return;
    clearDrop();
    state.drag.node.classList.remove('is-dragging');
    root.classList.remove('is-dragging'); dropZone.hidden = true;
    state.drag = null;
    if (state.pendingRender) { state.pendingRender = false; render(); }
    else setStatus(metadataError || `${fileGrid.childElementCount + pinnedGrid.childElementCount} 个项目`, !!metadataError);
}
function dropTarget(element) {
    const drag = state.drag;
    if (!drag || !element) return null;
    if (dropZone.contains(element)) return dropZone;
    let grid = element.closest('.launcher-grid');
    if (!grid) {
        const pinnedSection = $('#pinnedSection');
        if (pinnedSection && !pinnedSection.hidden && pinnedSection.contains(element) && (drag.lane === 'root' || drag.lane === 'pinned')) {
            grid = pinnedGrid;
        }
    }
    if (!grid || !lists.contains(grid)) return null;
    if (grid.dataset.lane === drag.lane || grid === pinnedGrid && drag.lane === 'root') return grid;
    // Unpinning a nested item doesn't create a root file. Use the unpin zone instead.
    return grid === fileGrid && drag.canReturnToRoot ? grid : null;
}
function insertionBefore(grid, x, y) {
    // Search in visual row order so the gaps and the unused end of the last row
    // are valid drop targets too. Card content moves, but its hit box stays put.
    const cards = grid.children;
    if (state.drag && state.drag.gapGrid !== grid) {
        state.drag.gapGrid = grid;
        state.drag.halfGap = parseFloat(getComputedStyle(grid).rowGap) / 2 || 0;
    }
    const halfGap = state.drag ? state.drag.halfGap : (parseFloat(getComputedStyle(grid).rowGap) / 2 || 0);
    let low = 0, high = cards.length;
    while (low < high) {
        const mid = Math.floor((low + high) / 2), rect = cards[mid].getBoundingClientRect();
        const after = y >= rect.bottom + halfGap || (y >= rect.top - halfGap && x >= rect.left + rect.width / 2);
        if (after) low = mid + 1; else high = mid;
    }
    return cards[low] || null;
}
function previewDrop(target, before) {
    const drag = state.drag;
    if (drag.target === target && drag.before === before) return;
    if (target && target !== dropZone && target.dataset.lane === drag.lane && (before === drag.node || before === drag.node.nextElementSibling)) {
        clearDrop();
        return;
    }
    // Batch DOM reads before writing indicator classes to prevent layout thrash
    const marker = target && target !== dropZone ? (before || target.lastElementChild) : null;
    const prevNeighbor = before?.previousElementSibling;
    const sameRowNeighbor = Boolean(prevNeighbor && before && prevNeighbor.offsetTop === before.offsetTop);
    clearDrop();
    drag.target = target; drag.before = before;
    if (!target) return;
    if (target === dropZone) {
        dropZone.classList.add('is-target');
        dropZone.querySelector('span').textContent = `松开即可${drag.pinAction}`;
        return;
    }
    drag.marker = marker;
    drag.marker?.classList.add(before ? 'drop-before' : 'drop-after');
    if (sameRowNeighbor) {
        drag.neighbor = prevNeighbor;
        prevNeighbor.classList.add('drop-neighbor');
    }
}
function moveToGrid(drag, grid, before, instant = false) {
    const lane = grid.dataset.lane, crossing = lane !== drag.lane;
    if (!crossing && (before === drag.node || before === drag.node.nextElementSibling)) return;
    const all = groups({ filtered: false }), files = lane === 'pinned' ? all.pinned : all.files;
    const ids = Array.from(grid.children, node => node.dataset.id);
    let next = preferences;
    if (crossing) {
        next = setLauncherPinned(preferences, drag.file, lane === 'pinned');
        if (lane === 'pinned' && next.pinned.length === preferences.pinned.length) {
            setStatus('无法添加到固定区', true); return;
        }
        ids.push(drag.id);
    }
    next = reorderLauncherFiles(next, lane, drag.id, before?.dataset.id, ids, crossing ? [...files, drag.file] : files);
    const action = crossing ? (lane === 'pinned' ? '已固定' : '已取消固定') : '已调整顺序';
    commitEdit(next, drag.file, action, instant);
}
const resetPointer = bindLauncherPointerDrag({
    root, lists, start: startDrag, cancel: finishDrag, reducedMotion: motion.reduced,
    hover(element, x, y) {
        const target = dropTarget(element);
        previewDrop(target, target && target !== dropZone ? insertionBefore(target, x, y) : null);
    },
    drop(element, x, y) {
        const drag = state.drag, target = dropTarget(element);
        const before = target && target !== dropZone ? insertionBefore(target, x, y) : null;
        finishDrag();
        if (target === dropZone) togglePin(drag.file);
        else if (target) moveToGrid(drag, target, before);
    }
});
root.addEventListener('dragover', event => { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'; });
root.addEventListener('drop', event => event.preventDefault());
lists.addEventListener('focusin', event => {
    const button = event.target.closest('.launcher-file');
    if (button) select(button.closest('.launcher-card').dataset.id);
});
lists.addEventListener('click', event => {
    const node = event.target.closest('.launcher-card[data-id]'); if (!node) return;
    const file = knownFile(node.dataset.id);
    if (event.target.closest('.pin-button')) togglePin(file); else if (event.target.closest('.launcher-file')) select(node.dataset.id);
});
lists.addEventListener('dblclick', event => {
    if (!event.target.closest('.launcher-file')) return;
    void open(knownFile(event.target.closest('.launcher-card')?.dataset.id));
});
lists.addEventListener('contextmenu', event => showMenu(event, knownFile(event.target.closest('.launcher-card')?.dataset.id)));
filters.addEventListener('click', event => {
    const button = event.target.closest('[data-filter]'); if (!button || state.filter === button.dataset.filter) return;
    state.filter = button.dataset.filter; state.selected = ''; lists.scrollTop = 0; closeMenu();
    render({ instant: event.detail === 0 });
});
function applySearch({ instant = true } = {}) {
    state.query = search.value.trim(); state.selected = ''; lists.scrollTop = 0; closeMenu();
    render({ instant });
}
$('#resetSpaceFilter').addEventListener('click', event => {
    if (!state.query) state.filter = 'all';
    search.value = ''; applySearch({ instant: event.detail === 0 }); search.focus();
});
search.addEventListener('compositionstart', () => { composing = true; });
search.addEventListener('compositionend', () => { composing = false; applySearch(); });
search.addEventListener('input', () => { if (!composing) applySearch(); });
$('#closeSpace').addEventListener('click', () => void dismiss());
$('#refreshSpace').addEventListener('click', () => {
    if (state.folders.length) {
        const file = state.folders.at(-1), revision = ++state.folderRevision;
        void invoke('desktop_list_folder', { path: file.path }).then(result => {
            if (revision !== state.folderRevision || !state.visible) return;
            file.items = result.items || []; file.truncated = result.truncated === true;
            file.totalCount = result.total_count ?? file.items.length; render();
        }).catch(error => { if (revision === state.folderRevision && state.visible) setStatus(`刷新失败 · ${String(error)}`, true); });
    } else void scan({ force: true });
});
$('#folderBack').addEventListener('click', () => back());
$('#folderRoot').addEventListener('click', () => back(0));
$('#folderTrail').addEventListener('click', event => {
    const button = event.target.closest('[data-depth]'); if (!button) return;
    back(Number(button.dataset.depth) + 1);
});
$('#folderExternal').addEventListener('click', async () => {
    const folder = state.folders.at(-1); if (!folder) return;
    try { await invoke('desktop_open_file', { path: folder.path }); }
    catch (error) { setStatus(`打开文件夹失败 · ${String(error)}`, true); }
});
$('#previewClose').addEventListener('click', () => { void closePreview({ restoreFocus: true }); });
$('#previewOpen').addEventListener('click', () => void open(state.previewFile));
menu.addEventListener('click', async event => {
    const action = event.target.closest('[data-action]')?.dataset.action, file = state.menuFile;
    if (!file || !action) return; closeMenu({ restoreFocus: true });
    if (action === 'open') void open(file);
    else if (action === 'preview') void showPreview(file);
    else if (action === 'pin') togglePin(file);
    else try {
        if (action === 'locate') await invoke(file.app_id ? 'desktop_locate_app' : 'desktop_locate_file', { path: file.path });
        else if (action === 'copy') await navigator.clipboard.writeText(file.path);
    } catch (error) { setStatus(`操作失败 · ${String(error)}`, true); }
});
document.addEventListener('pointerdown', event => { if (!menu.hidden && !menu.contains(event.target)) closeMenu({ restoreFocus: true }); });
document.addEventListener('keydown', event => {
    if (!state.visible || event.isComposing || composing) return;
    const editing = event.target.matches('input,textarea,[contenteditable=true]');
    if (event.key === 'Escape') {
        event.preventDefault();
        if (state.drag) finishDrag();
        else if (!menu.hidden) closeMenu({ restoreFocus: true });
        else if (state.previewOpen) void closePreview({ restoreFocus: true });
        else if (state.folders.length) back(); else void dismiss();
        return;
    }
    if (state.previewOpen) {
        if (event.ctrlKey && event.key.toLowerCase() === 'f') { event.preventDefault(); return; }
        if (event.key === 'Tab') {
            const controls = [...preview.querySelectorAll('button:not(:disabled),input:not(:disabled),[tabindex="0"]')];
            const index = controls.indexOf(document.activeElement);
            if (controls.length && (index < 0 || event.shiftKey && index === 0 || !event.shiftKey && index === controls.length - 1)) {
                event.preventDefault(); controls[event.shiftKey ? controls.length - 1 : 0].focus();
            }
        }
        return;
    }
    if (event.ctrlKey && event.key.toLowerCase() === 'f') { event.preventDefault(); search.focus(); search.select(); return; }
    if (event.key === 'F5') { event.preventDefault(); $('#refreshSpace').click(); return; }
    if (!menu.hidden) {
        const controls = [...menu.querySelectorAll('button:not(:disabled)')];
        const index = controls.indexOf(document.activeElement);
        if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            event.preventDefault();
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? controls.length - 1
                : (index + (event.key === 'ArrowDown' ? 1 : -1) + controls.length) % controls.length;
            controls[next]?.focus();
        } else if (event.key === 'Tab') closeMenu({ restoreFocus: true });
        return;
    }
    if (!editing && !state.drag && lastEdit && event.ctrlKey && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'z') {
        event.preventDefault(); undoEdit(); return;
    }
    const focused = event.target.closest('.launcher-card[data-id]');
    if (focused && event.ctrlKey && event.shiftKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
        event.preventDefault();
        const earlier = event.key === 'ArrowLeft', neighbor = earlier ? focused.previousElementSibling : focused.nextElementSibling;
        const file = knownFile(focused.dataset.id);
        if (file && neighbor) moveToGrid({ id: focused.dataset.id, lane: focused.dataset.lane, node: focused, file },
            focused.parentElement, earlier ? neighbor : neighbor.nextElementSibling, true);
        return;
    }
    if (focused && (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10')) {
        showMenu(event, knownFile(focused.dataset.id), { keyboard: true }); return;
    }
    if (event.key === 'Enter' && (event.target === search || event.target.closest('.launcher-file'))) {
        event.preventDefault(); void open(knownFile(focused?.dataset.id || state.selected || lists.querySelector('.launcher-card[data-id]')?.dataset.id)); return;
    }
    if (event.code === 'Space' && !editing && event.target.closest('.launcher-file')) {
        event.preventDefault(); void showPreview(knownFile(focused?.dataset.id || state.selected)); return;
    }
    if (editing) return;
    if ((event.altKey && event.key === 'ArrowLeft') || event.key === 'Backspace') { if (state.folders.length) { event.preventDefault(); back(); } return; }
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
        const candidates = [...lists.querySelectorAll('.launcher-card[data-id]')], activeId = focused?.dataset.id || state.selected;
        const index = candidates.findIndex(node => node.dataset.id === activeId);
        if (!candidates.length) return;
        const next = directionalCard(candidates, index, event.key);
        event.preventDefault(); select(next.dataset.id, true); next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
});
function directionalCard(candidates, index, key) {
    if (index < 0) return candidates[0];
    const current = candidates[index], rect = current.getBoundingClientRect();
    const cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
    const vertical = key === 'ArrowUp' || key === 'ArrowDown', forward = key === 'ArrowDown' || key === 'ArrowRight';
    const positions = candidates.filter(node => node !== current).map(node => {
        const to = node.getBoundingClientRect();
        return { node, dx: to.x + to.width / 2 - cx, dy: to.y + to.height / 2 - cy };
    }).filter(to => vertical ? (forward ? to.dy > 2 : to.dy < -2)
        : Math.abs(to.dy) < rect.height / 2 && (forward ? to.dx > 2 : to.dx < -2));
    if (!positions.length) return vertical ? current : candidates[Math.max(0, Math.min(candidates.length - 1, index + (forward ? 1 : -1)))];
    const nearestRow = vertical ? Math.min(...positions.map(to => Math.abs(to.dy))) : 0;
    return positions.filter(to => !vertical || Math.abs(to.dy) <= nearestRow + 4)
        .sort((a, b) => vertical ? Math.abs(a.dx) - Math.abs(b.dx) || Math.abs(a.dy) - Math.abs(b.dy)
            : Math.abs(a.dx) - Math.abs(b.dx))[0].node;
}
window.addEventListener('storage', event => {
    if (event.key === LAUNCHER_STORAGE_KEY || event.key === null) {
        clearUndo(); finishDrag();
        try {
            preferences = readLauncherPreferences(localStorage);
            preferencesWritable = true; metadataError = ''; render();
        } catch (error) {
            preferencesWritable = false;
            metadataError = `固定与排序设置更新失败，已暂停修改以保护原数据 · ${String(error)}`;
            setStatus(metadataError, true);
        }
    } else if (event.key === 'dtkit_desktop_organizer') motion.refresh();
});
window.addEventListener('dtkit:space-settings-applied', () => { motion.refresh(); scheduleFullInk(); });
window.addEventListener('dtkit:space-material-applied', scheduleFullInk);
contrastMedia.addEventListener('change', scheduleFullInk);
const observer = new ResizeObserver(() => {
    scheduleFullInk();
    motion.indicator(filters, filters.querySelector(`[data-filter="${state.filter}"]`), true);
    if (state.previewOpen && state.previewFile) void animatePreview(true, state.previewFile, true);
}); observer.observe(root);
lists.addEventListener('scroll', scheduleListInk, { passive: true });

async function listen(name, callback) {
    const unlisten = await window.__TAURI__.event.listen(name, callback);
    if (state.destroyed) unlisten(); else unlisteners.push(unlisten);
}
async function initialize() {
    try {
        preferences = readLauncherPreferences(localStorage);
        preferencesWritable = true;
        try { migrateLauncherPreferences(localStorage); }
        catch (error) { metadataError = `固定与排序设置已读取，旧数据迁移未完成，原数据已保留 · ${String(error)}`; }
    } catch (error) {
        preferencesWritable = false;
        metadataError = `固定与排序设置读取失败，已暂停修改以保护原数据 · ${String(error)}`;
    }
    const snapshot = readDesktopSnapshot(localStorage);
    if (snapshot) { state.scan = snapshot.files; state.files = collectLauncherFiles(snapshot.files); }
    render({ instant: true });
    try {
        await Promise.all([
            listen('desktop-space-opened', event => void reveal(event.payload)),
            listen('desktop-space-closing', event => {
                if (Number.isSafeInteger(event.payload?.session) && event.payload.session !== state.nativeSession) return;
                void dismiss({ instant: event.payload?.reducedMotion === true });
            }),
            listen('desktop-app-index-changed', () => { iconRevision++; hydrator.invalidate(); state.scanDirty = true; if (state.visible) void scan({ force: true }); }),
            listen('desktop-organizer-presentation-changed', () => motion.refresh())
        ]);
        await invoke('desktop_space_ready');
        void scan();
    } catch (error) { setStatus(`空间初始化失败 · ${String(error)}`, true); }
}
window.addEventListener('pagehide', () => {
    state.destroyed = true; state.previewRevision++; state.folderRevision++; closeRevision++;
    glassPointer.destroy(); liquidMenu.cancel();
    clearInterval(state.poll); observer.disconnect(); inkObserver.disconnect(); visibleCards.clear(); hydrator.destroy(); motion.destroy();
    if (contrastFrame) cancelAnimationFrame(contrastFrame);
    window.removeEventListener('dtkit:space-material-applied', scheduleFullInk);
    contrastMedia.removeEventListener('change', scheduleFullInk);
    disposePdfPreview?.(); disposePdfPreview = null; nodes.clear();
    groupCache = null; pinCache = null;
    unlisteners.forEach(unlisten => unlisten());
});
void initialize();
