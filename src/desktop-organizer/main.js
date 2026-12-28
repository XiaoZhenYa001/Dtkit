/**
 * 桌面整理 - 主逻辑
 * Desktop Organizer - Main Logic
 */

import {
    desktopSnapshotFingerprint,
    readDesktopSnapshot,
    writeDesktopSnapshot
} from './snapshot.js';
import { isValidFileCategoryKey, reconcileFileCategories } from './categories.js';
import { createDesktopOrganizerState } from './store.js';
import { buildSearchIndex, querySearchIndex, SEARCH_COMMANDS } from './search.js';
import {
    CATEGORIES,
    categoryFilesMarkup,
    groupCategoryFiles,
    renderCategoryListMarkup
} from './views/category-view.js';
import {
    escapeHtml,
    renderSearchResultsMarkup
} from './views/file-view.js';
import { createFolderController } from './folder-controller.js';
import { createCategoryController } from './category-controller.js';
import { CATEGORY_STORAGE_KEY } from './category-storage.js';
import { createFileActions } from './file-actions.js';
import { createWindowController } from './window-controller.js';
import { createCategoryMotion } from './category-motion.js';
import { createInteractionGate } from './presentation-controller.js';
import {
    CLASSIC_CATEGORY_STORAGE_KEY,
    readClassicCategoryPreferences,
    writeClassicCategoryPreferences,
    migrateClassicCategoryPath
} from './classic-preferences.js';
import { LAUNCHER_STORAGE_KEY, readLauncherPreferences, migrateLauncherPath } from './launcher-model.js';
import { createIconHydrator } from './icon-hydration.js';
import {
    getDesktopOrganizerSettings,
    normalizeDesktopOrganizerPresentation,
    updateDesktopOrganizerPresentation
} from '../core/desktopOrganizer.js';

const { invoke } = window.__TAURI__.core;
const { getCurrentWindow } = window.__TAURI__.window;

// ============================================
// 状态管理
// ============================================
const state = createDesktopOrganizerState();

// ============================================
// DOM 元素
// ============================================
const elements = {
    panel: document.getElementById('panel'),
    dragHandle: document.getElementById('dragHandle'),
    categoryList: document.getElementById('categoryList'),
    collapseCategories: document.getElementById('collapseCategories'),
    appearanceBtn: document.getElementById('appearanceBtn'),
    appearancePanel: document.getElementById('appearancePanel'),
    searchInput: document.getElementById('searchInput'),
    searchClear: document.getElementById('searchClear'),
    commandHint: document.getElementById('commandHint'),
    searchResults: document.getElementById('searchResults'),
    searchResultsList: document.getElementById('searchResultsList'),
    searchResultsCount: document.getElementById('searchResultsCount'),
    statusText: document.getElementById('statusText'),
    refreshBtn: document.getElementById('refreshBtn'),
    contextMenu: document.getElementById('contextMenu'),
    blankContextMenu: document.getElementById('blankContextMenu'),
    categorySubmenu: document.getElementById('categorySubmenu'),
    renameDialog: document.getElementById('renameDialog'),
    renameInput: document.getElementById('renameInput'),
    renameCancelBtn: document.getElementById('renameCancelBtn'),
    renameConfirmBtn: document.getElementById('renameConfirmBtn'),
    createCategoryDialog: document.getElementById('createCategoryDialog'),
    categoryNameInput: document.getElementById('categoryNameInput'),
    iconPicker: document.getElementById('iconPicker'),
    createCategoryCancelBtn: document.getElementById('createCategoryCancelBtn'),
    createCategoryConfirmBtn: document.getElementById('createCategoryConfirmBtn'),
    manageCategoriesDialog: document.getElementById('manageCategoriesDialog'),
    customCategoriesList: document.getElementById('customCategoriesList'),
    manageCategoriesCloseBtn: document.getElementById('manageCategoriesCloseBtn'),
};

const appWindow = getCurrentWindow();
const interactions = createInteractionGate({ invoke, window });
let presentation = normalizeDesktopOrganizerPresentation(getDesktopOrganizerSettings());
let classicWindowReady = false;
const categoryMotion = createCategoryMotion({ window, reducedMotion: () => presentation.reducedMotion });
const windowController = createWindowController({
    invoke,
    appWindow,
    state,
    dragHandle: elements.dragHandle,
    storage: globalThis.localStorage,
    document,
    window,
    setInteraction: interactions.set
});
const loadUserPreferences = windowController.loadPreferences;

const appIconCache = new Map();
const appIconHydrator = createIconHydrator({ invoke, cache: appIconCache, document, window });

async function hydrateVisibleAppIcons(root = document) {
    appIconHydrator.hydrate(root);
}

function rebuildSearchIndex() {
    state.searchIndex = buildSearchIndex(state.files);
}

// ============================================
// 渲染函数
// ============================================
let categoryFiles = new Map();
function renderCategoryList() {
    const scrollTop = elements.categoryList.scrollTop;
    elements.categoryList.classList.remove('category-list--folder-view');
    if (!state.files) {
        elements.categoryList.innerHTML = `
            <div class="loading">
                <div class="loading-spinner"></div>
            </div>
        `;
        return;
    }
    categoryFiles = groupCategoryFiles(state);
    elements.categoryList.innerHTML = renderCategoryListMarkup(state, categoryFiles);
    syncCollapseButton();
    elements.categoryList.scrollTop = scrollTop;
    elements.statusText.textContent = `共 ${state.files.total_count} 个项目`;
    queueMicrotask(() => hydrateVisibleAppIcons(elements.categoryList));
    syncViewVisibility();
    restoreSelection();
}

const folderController = createFolderController({
    state,
    categoryList: elements.categoryList,
    invoke,
    setStatus: setDesktopStatus,
    renderCategories: renderCategoryList,
    hydrateIcons: hydrateVisibleAppIcons,
    loadDesktopFiles,
    onRender: syncViewVisibility
});
let searchReturn = null;
async function enterFolder(folder) {
    if (state.isSearching) {
        searchReturn = { query: elements.searchInput.value, scroll: elements.searchResults.scrollTop, path: folder.path };
        setSearch('');
        // Desktop-wide results start a new breadcrumb at the desktop root.
        if (state.folderView.active) folderController.leave();
    }
    const request = folderController.enter(folder);
    elements.categoryList.querySelector('[data-folder-back]')?.focus({ preventScroll: true });
    await request;
    if (document.activeElement === document.body && !state.isSearching) {
        elements.categoryList.querySelector('[data-folder-back]')?.focus({ preventScroll: true });
    }
}
function navigateFolderDepth(depth) {
    const request = folderController.navigateToDepth(depth);
    if (searchReturn && !state.folderView.active) {
        const origin = searchReturn;
        searchReturn = null;
        setSearch(origin.query);
        elements.searchResults.scrollTop = origin.scroll;
        const row = [...elements.searchResultsList.querySelectorAll('.file-item')].find(item => item.dataset.path === origin.path);
        (row || elements.searchInput).focus({ preventScroll: true });
    }
    return request;
}
function navigateFolderBack() { return navigateFolderDepth(state.folderView.stack.length - 2); }
function refreshCurrentView() { return state.isSearching ? loadDesktopFiles() : folderController.refresh(); }

function renderSearchResults() {
    elements.searchResultsCount.textContent = state.searchResults.length > 200 ? '显示前 200 项' : `${state.searchResults.length} 项`;
    elements.searchResultsList.innerHTML = renderSearchResultsMarkup(state.searchResults.slice(0, 200), state.searchQuery);
    if (state.searchResults.length) queueMicrotask(() => hydrateVisibleAppIcons(elements.searchResultsList));
}

const categoryController = createCategoryController({
    state,
    storage: globalThis.localStorage,
    renderCategories: () => { if (!state.folderView.active) renderCategoryList(); },
    categorySubmenu: elements.categorySubmenu,
    onError: message => {
        const feedback = document.getElementById('categoryFeedback');
        feedback.textContent = message; feedback.hidden = !message;
        if (message) setDesktopStatus(message);
    }
});
const loadCustomCategories = categoryController.load;
const saveCustomCategories = categoryController.save;
const createCategory = categoryController.create;
const deleteCategory = categoryController.remove;
const moveFileToCategory = categoryController.moveFile;
const getFileCustomCategory = categoryController.categoryForFile;
const updateCategorySubmenu = categoryController.updateSubmenu;

const renameMetadataWarnings = new Map();
const fileActions = createFileActions({
    invoke,
    state,
    setStatus: setDesktopStatus,
    saveCategories: saveCustomCategories,
    loadDesktopFiles,
    refreshCurrentView,
    onRename: (oldPath, newPath) => {
        const next = migrateClassicCategoryPath(state.categoryPreferences, oldPath, newPath);
        state.categoryPreferences = next;
        const errors = [];
        try {
            writeClassicCategoryPreferences(globalThis.localStorage, next);
        } catch (error) { errors.push(error); }
        try {
            const launcherPreferences = globalThis.localStorage.getItem(LAUNCHER_STORAGE_KEY);
            if (launcherPreferences !== null) {
                const current = readLauncherPreferences(globalThis.localStorage);
                globalThis.localStorage.setItem(LAUNCHER_STORAGE_KEY, JSON.stringify(migrateLauncherPath(current, oldPath, newPath)));
            }
        } catch (error) { errors.push(error); }
        if (errors.length) {
            console.warn('[DesktopOrganizer] 文件已重命名，固定/排序设置同步失败', ...errors);
            renameMetadataWarnings.set(oldPath, `文件已重命名，固定/排序设置同步失败 · ${errors.map(String).join('；')}`);
        }
    }
});
const openFile = fileActions.open;
const locateFile = fileActions.locate;
const renameFile = async (path, newName) => {
    renameMetadataWarnings.delete(path);
    const result = await fileActions.rename(path, newName);
    const warning = renameMetadataWarnings.get(path);
    renameMetadataWarnings.delete(path);
    if (warning) setDesktopStatus(warning);
    return result;
};
const copyToClipboard = fileActions.copyToClipboard;

function syncViewVisibility() {
    document.getElementById('categoryTools').hidden = state.isSearching || state.folderView.active;
    elements.categoryList.hidden = state.isSearching;
    elements.categoryList.style.display = elements.categoryList.hidden ? 'none' : 'block';
    elements.searchResults.hidden = !state.isSearching;
    elements.searchResults.style.display = elements.searchResults.hidden ? 'none' : 'block';
}
function currentView() {
    return state.isSearching ? elements.searchResults : elements.categoryList;
}
function restoreSelection() {
    if (!state.selectedFile) return;
    for (const item of currentView().querySelectorAll('.file-item')) {
        item.classList.toggle('selected', item.dataset.path === state.selectedFile.path);
    }
}
function syncAppearanceControls() {
    document.body.dataset.presentation = 'classic';
    document.body.dataset.reducedMotion = String(presentation.reducedMotion);
    document.getElementById('organizerReducedMotion').checked = presentation.reducedMotion;
    categoryMotion.refresh();
    // Old native hosts and UI-only fixtures may not expose this command.
    void invoke('set_classic_motion_preferences', { reducedMotion: presentation.reducedMotion, ready: classicWindowReady }).catch(() => {});
}
function applyPresentation(settings) {
    const next = normalizeDesktopOrganizerPresentation(settings);
    if (next.reducedMotion === presentation.reducedMotion) return;
    presentation = next;
    syncAppearanceControls();
}
function closeAppearance() {
    elements.appearancePanel.hidden = true;
    elements.appearanceBtn.setAttribute('aria-expanded', 'false');
    interactions.set('appearance', false);
}
elements.appearanceBtn.addEventListener('click', () => {
    if (!elements.appearancePanel.hidden) { closeAppearance(); return; }
    hideContextMenu(); hideBlankContextMenu();
    elements.appearancePanel.hidden = false;
    elements.appearanceBtn.setAttribute('aria-expanded', 'true');
    interactions.set('appearance', true);
});
elements.appearancePanel.addEventListener('click', async event => {
    if (event.target.closest('[data-appearance-close]')) { closeAppearance(); elements.appearanceBtn.focus({ preventScroll: true }); return; }
});
document.getElementById('organizerReducedMotion').addEventListener('change', async event => {
    try {
        await updateDesktopOrganizerPresentation({ reducedMotion: event.target.checked });
        applyPresentation(getDesktopOrganizerSettings());
    }
    catch (error) { document.getElementById('appearanceFeedback').textContent = `保存失败：${error}`; }
});
window.addEventListener('dtkit:desktop-organizer-presentation-changed', () => applyPresentation(getDesktopOrganizerSettings()));
window.addEventListener('storage', event => {
    if (event.key === CATEGORY_STORAGE_KEY && loadCustomCategories() && !state.folderView.active) renderCategoryList();
    if (event.key === 'dtkit_desktop_organizer') applyPresentation(getDesktopOrganizerSettings());
    if (event.key === CLASSIC_CATEGORY_STORAGE_KEY) {
        state.categoryPreferences = readClassicCategoryPreferences(globalThis.localStorage);
        if (!state.folderView.active) renderCategoryList();
    }
});
document.addEventListener('click', event => {
    if (!elements.appearancePanel.contains(event.target) && !elements.appearanceBtn.contains(event.target)) closeAppearance();
});
document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !elements.appearancePanel.hidden) { event.preventDefault(); closeAppearance(); elements.appearanceBtn.focus({ preventScroll: true }); }
});
const legacyPopupObserver = new MutationObserver(() => {
    const open = [elements.contextMenu, elements.blankContextMenu, elements.renameDialog, elements.createCategoryDialog, elements.manageCategoriesDialog]
        .some(element => getComputedStyle(element).display !== 'none');
    interactions.set('legacy-popup', open);
});
for (const element of [elements.contextMenu, elements.blankContextMenu, elements.renameDialog, elements.createCategoryDialog, elements.manageCategoriesDialog]) {
    legacyPopupObserver.observe(element, { attributes: true, attributeFilter: ['style', 'class'] });
}
syncAppearanceControls();
let sidebarVisibilityRevision = 0;
const sidebarVisibilityListener = window.__TAURI__.event?.listen('desktop-organizer-visibility', ({ payload }) => {
    if (!payload || payload.revision < sidebarVisibilityRevision) return;
    sidebarVisibilityRevision = payload.revision;
    document.body.dataset.sidebarPhase = payload.phase;
    elements.panel.inert = !payload.visible;
    elements.panel.setAttribute('aria-hidden', String(!payload.visible));
});
syncViewVisibility();

// ============================================
// 数据加载
// ============================================
const LIVE_RESCAN_INTERVAL_MS = 15_000;
let scanPromise = null;
let lastSuccessfulScanAt = 0;

function setDesktopStatus(message) {
    elements.statusText.textContent = message;
}

function hydrateCachedDesktopSnapshot() {
    const snapshot = readDesktopSnapshot(globalThis.localStorage);
    if (!snapshot) return false;

    state.files = snapshot.files;
    rebuildSearchIndex();
    renderCategoryList();
    setDesktopStatus(`上次扫描 · 共 ${state.files.total_count} 个项目 · 正在同步`);
    return true;
}

async function loadDesktopFiles() {
    if (scanPromise) return scanPromise;
    const previousFingerprint = desktopSnapshotFingerprint(state.files);
    scanPromise = invoke('desktop_scan');
    try {
        elements.refreshBtn.classList.add('is-syncing');
        elements.refreshBtn.setAttribute('aria-busy', 'true');
        if (!state.folderView.active) {
            setDesktopStatus(state.files ? `正在同步 · 共 ${state.files.total_count} 个项目` : '正在扫描桌面…');
        }

        const scannedFiles = await scanPromise;
        const nextFingerprint = desktopSnapshotFingerprint(scannedFiles);
        state.files = scannedFiles;
        const reconciledCategories = reconcileFileCategories(
            state.fileCategories,
            scannedFiles,
            key => isValidFileCategoryKey(key, state.customCategories)
        );
        if (reconciledCategories !== state.fileCategories) {
            state.fileCategories = reconciledCategories;
            saveCustomCategories();
        }
        rebuildSearchIndex();
        if (nextFingerprint !== previousFingerprint && !state.folderView.active) renderCategoryList();
        if (state.isSearching && nextFingerprint !== previousFingerprint) searchFiles(state.searchQuery);
        writeDesktopSnapshot(globalThis.localStorage, scannedFiles);
        lastSuccessfulScanAt = Date.now();
        if (!state.folderView.active) setDesktopStatus(`已同步 · 共 ${state.files.total_count} 个项目`);
    } catch (error) {
        console.error('扫描桌面失败:', error);
        if (state.files && !state.folderView.active) {
            setDesktopStatus(`显示上次结果 · 同步失败`);
        } else if (!state.files && !state.folderView.active) {
            setDesktopStatus('扫描失败');
            elements.categoryList.innerHTML = `
                <div class="empty-state">
                    <div class="empty-state-icon">⚠️</div>
                    <div class="empty-state-text">加载失败: ${escapeHtml(String(error))}</div>
                </div>
            `;
        }
    } finally {
        elements.refreshBtn.classList.remove('is-syncing');
        elements.refreshBtn.removeAttribute('aria-busy');
        scanPromise = null;
    }
}

function searchFiles(query) {
    state.searchResults = querySearchIndex(state.searchIndex, query, 201);
    renderSearchResults();
}

// ============================================
// 键盘快捷键
// ============================================
function visibleFileItems(currentItem) {
    const root = currentItem.closest('#searchResultsList, .folder-browser__list, .category-files')
        || (state.isSearching ? elements.searchResultsList : elements.categoryList);
    return [...root.querySelectorAll('.file-item')]
        .filter(item => item.getClientRects().length > 0);
}

function moveFileFocus(currentItem, key) {
    const items = visibleFileItems(currentItem);
    const currentIndex = items.indexOf(currentItem);
    if (currentIndex < 0 || items.length === 0) return false;
    const targetIndex = key === 'Home'
        ? 0
        : key === 'End'
            ? items.length - 1
            : Math.max(
                0,
                Math.min(items.length - 1, currentIndex + (key === 'ArrowDown' ? 1 : -1))
            );
    const target = items[targetIndex];
    target.focus();
    selectFileItem(target);
    return true;
}

document.addEventListener('keydown', async (e) => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    if (e.target.closest?.('#appearancePanel')) return;
    const activeDialog = [elements.renameDialog, elements.createCategoryDialog, elements.manageCategoriesDialog]
        .find(dialog => dialog && getComputedStyle(dialog).display !== 'none');
    if (activeDialog) {
        // Dialog controls own their keys, including during their exit animation.
        if (e.key === 'Escape') {
            e.preventDefault();
            if (activeDialog === elements.renameDialog) hideRenameDialog();
            else if (activeDialog === elements.createCategoryDialog) hideCreateCategoryDialog();
            else hideManageCategoriesDialog();
        }
        if (e.key === 'Tab') {
            const controls = [...activeDialog.querySelectorAll('button:not(:disabled),input:not(:disabled),select,textarea,[tabindex="0"]')]
                .filter(control => control.getClientRects().length);
            const first = controls[0], last = controls.at(-1);
            if (first && (e.shiftKey && (document.activeElement === first || !activeDialog.contains(document.activeElement))
                || !e.shiftKey && (document.activeElement === last || !activeDialog.contains(document.activeElement)))) {
                e.preventDefault(); (e.shiftKey ? last : first).focus();
            }
        }
        return;
    }
    
    const openMenu = [elements.contextMenu, elements.blankContextMenu].find(menu =>
        menu.style.display === 'block' && !menu.classList.contains('closing'));
    if (openMenu && (handleMenuKey(e, openMenu) || openMenu.contains(e.target))) return;
    const file = e.target.closest?.('.file-item');
    if (file && (e.key === 'ContextMenu' || e.shiftKey && e.key === 'F10')) {
        e.preventDefault();
        const rect = file.getBoundingClientRect();
        showContextMenu(e, file, { x: rect.left + 12, y: rect.bottom });
        elements.contextMenu.querySelector('[role=menuitem]').focus();
        return;
    }
    if (e.key === 'F5') { e.preventDefault(); refreshCurrentView(); return; }
    // 文本输入时不触发文件操作快捷键。
    if (document.activeElement === elements.searchInput) {
        if (e.key === 'Escape') {
            setSearch('');
        } else if (state.isSearching && ['ArrowDown', 'Enter'].includes(e.key)) {
            const first = elements.searchResultsList.querySelector('.file-item');
            if (!first) return;
            e.preventDefault();
            if (e.key === 'ArrowDown') first.focus();
            else if (first.dataset.isFolder === 'true') await enterFolder(first.dataset);
            else await openFile(first.dataset.path, first.dataset.appId);
        }
        return;
    }

    if (e.isComposing || e.target.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])')) return;
    const focusedFile = e.target.closest?.('.file-item');
    if (focusedFile && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
        if (moveFileFocus(focusedFile, e.key)) e.preventDefault();
        return;
    }
    
    // 获取当前选中的文件
    const selectedItem = [...currentView().querySelectorAll('.file-item.selected')]
        .find(item => item.getClientRects().length && !item.closest('[hidden]'));
    
    if (selectedItem && state.selectedFile) {
        const { path, name, isFolder, appId } = state.selectedFile;
        
        // Enter - 打开文件
        if (e.key === 'Enter' && focusedFile) {
            e.preventDefault();
            if (isFolder) {
                await enterFolder({ path, name });
            } else {
                await openFile(path, appId);
            }
        }
        // F2 - 重命名
        else if (e.key === 'F2') {
            e.preventDefault();
            if (!appId) showRenameDialog(path, name);
        }
        // Ctrl+C - 复制路径
        else if (e.ctrlKey && e.key === 'c') {
            e.preventDefault();
            await copyToClipboard(path);
        }
        // Ctrl+L - 定位文件
        else if (e.ctrlKey && e.key === 'l') {
            e.preventDefault();
            await locateFile(path, appId);
        }
    }
    
    // ESC - 关闭右键菜单
    if (e.key === 'Escape') {
        if (getComputedStyle(elements.contextMenu).display !== 'none') hideContextMenu();
        else if (getComputedStyle(elements.blankContextMenu).display !== 'none') hideBlankContextMenu();
        else if (state.isSearching) { setSearch(''); elements.searchInput.focus(); }
        else if (state.folderView.active) navigateFolderBack();
    }
    
    // Ctrl+F 或 / - 聚焦搜索框
    if ((e.ctrlKey && e.key === 'f') || (e.key === '/' && !e.ctrlKey && !e.altKey)) {
        e.preventDefault();
        elements.searchInput.focus();
        elements.searchInput.select();
    }
    
});

// ============================================
// 事件处理
// ============================================

// 文件选中状态
function selectFileItem(fileItem) {
    // 移除之前的选中状态
    document.querySelectorAll('.file-item.selected').forEach(item => {
        item.classList.remove('selected');
    });
    
    if (fileItem) {
        fileItem.classList.add('selected');
        state.selectedFile = {
            path: fileItem.dataset.path,
            name: fileItem.dataset.name,
            isFolder: fileItem.dataset.isFolder === 'true',
            appId: fileItem.dataset.appId || '',
        };
    } else {
        state.selectedFile = null;
    }
}

function persistExpandedCategories() {
    let existing = {};
    try {
        const parsed = JSON.parse(localStorage.getItem('desktopOrganizerPrefs') || '{}');
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) existing = parsed;
    } catch {
        // A malformed legacy preference must not prevent future settings from being saved.
    }
    try {
        localStorage.setItem('desktopOrganizerPrefs', JSON.stringify({
            ...existing,
            expandedCategories: Array.from(state.expandedCategories)
        }));
    } catch (error) {
        console.error('保存分类展开状态失败:', error);
    }
}

function syncCollapseButton() {
    // Saved categories can be absent from the latest scan.
    elements.collapseCategories.hidden = !elements.categoryList.querySelector('.category-item.expanded');
}

elements.collapseCategories.addEventListener('click', () => {
    const items = elements.categoryList.querySelectorAll('.category-item.expanded');
    if (!items.length || state.isSearching || state.folderView.active) return;
    if (document.activeElement === elements.collapseCategories) {
        document.getElementById('manageCategories').focus({ preventScroll: true });
    }
    selectFileItem(null);
    state.expandedCategories.clear();
    categoryMotion.collapseAll(items);
    syncCollapseButton();
    persistExpandedCategories();
});

// 单击选中文件
elements.categoryList.addEventListener('click', (e) => {
    const fileItem = e.target.closest('.file-item');
    if (fileItem) {
        selectFileItem(fileItem);
    }
});

elements.categoryList.addEventListener('focusin', e => {
    const fileItem = e.target.closest('.file-item');
    if (fileItem) selectFileItem(fileItem);
});

// 分类展开/折叠
elements.categoryList.addEventListener('click', (e) => {
    if (e.target.closest('[data-folder-back]')) {
        navigateFolderBack();
        return;
    }

    const breadcrumb = e.target.closest('[data-folder-depth]');
    if (breadcrumb) {
        navigateFolderDepth(Number(breadcrumb.dataset.folderDepth));
        return;
    }

    if (e.target.closest('[data-folder-refresh]')) {
        refreshCurrentView();
        return;
    }

    if (e.target.closest('[data-folder-external]')) {
        const path = state.folderView.stack.at(-1)?.path;
        if (path) openFile(path);
        return;
    }

    const header = e.target.closest('.category-header');
    if (header) {
        const category = header.dataset.category;
        const item = header.closest('.category-item');
        const filesContainer = item.querySelector('.category-files');
        const willExpand = !state.expandedCategories.has(category);
        if (!willExpand) {
            state.expandedCategories.delete(category);
            if (item.querySelector('.file-item.selected')) state.selectedFile = null;
        } else {
            state.expandedCategories.add(category);
        }
        categoryMotion.setExpanded(item, willExpand, () => {
            filesContainer.innerHTML = categoryFilesMarkup(category, categoryFiles.get(category) || []);
            item.dataset.filesRendered = 'true';
            queueMicrotask(() => hydrateVisibleAppIcons(filesContainer));
        });
        syncCollapseButton();
        persistExpandedCategories();
        return;
    }

    const folderItem = e.target.closest('.file-item');
    if (folderItem?.dataset.isFolder === 'true') {
        enterFolder({ path: folderItem.dataset.path, name: folderItem.dataset.name });
    }
});

// 文件双击打开
elements.categoryList.addEventListener('dblclick', (e) => {
    const fileItem = e.target.closest('.file-item');
    if (fileItem && fileItem.dataset.isFolder !== 'true') {
        const path = fileItem.dataset.path;
        if (path) {
            openFile(path, fileItem.dataset.appId || '');
        }
    }
});

elements.searchResultsList?.addEventListener('click', (e) => {
    if (e.target.closest('[data-clear-query]')) { elements.searchClear.click(); return; }
    const fileItem = e.target.closest('.file-item');
    if (fileItem?.dataset.isFolder === 'true') void enterFolder(fileItem.dataset);
    else if (fileItem) selectFileItem(fileItem);
});

elements.searchResultsList?.addEventListener('focusin', e => {
    const fileItem = e.target.closest('.file-item');
    if (fileItem) selectFileItem(fileItem);
});

elements.searchResultsList?.addEventListener('dblclick', async (e) => {
    const fileItem = e.target.closest('.file-item');
    if (fileItem) {
        const path = fileItem.dataset.path;
        if (path && fileItem.dataset.isFolder !== 'true') {
            await openFile(path, fileItem.dataset.appId || '');
        }
    }
});

// 右键菜单
let contextMenuCloseTimer = null, blankContextMenuCloseTimer = null;

function handleMenuKey(event, menu) {
    const current = event.target.closest('[role=menuitem]');
    const submenu = current?.closest('.submenu');
    const parent = menu.querySelector('.has-submenu');
    const items = [...(submenu || menu).children].filter(item => item.matches('[role=menuitem]:not([hidden])'));
    const index = items.indexOf(current);
    switch (event.key) {
        case 'ArrowDown': items[(index + 1) % items.length]?.focus(); break;
        case 'ArrowUp': items[(index < 0 ? items.length - 1 : index + items.length - 1) % items.length]?.focus(); break;
        case 'Home': items[0]?.focus(); break;
        case 'End': items.at(-1)?.focus(); break;
        case 'ArrowRight':
        case 'Enter':
        case ' ':
            if (parent && current === parent) {
                openCategorySubmenu();
                elements.categorySubmenu.querySelector('.submenu-item')?.focus();
            } else if (event.key !== 'ArrowRight') current?.click();
            break;
        case 'ArrowLeft':
        case 'Escape':
            if (submenu) { parent.classList.remove('is-open'); parent.focus(); }
            else {
                hideContextMenu(); hideBlankContextMenu();
                const selected = currentView().querySelector('.file-item.selected');
                (selected || elements.searchInput).focus({ preventScroll: true });
            }
            break;
        case 'Tab': hideContextMenu(); hideBlankContextMenu(); return true;
        default: return false;
    }
    event.preventDefault();
    return true;
}
for (const item of document.querySelectorAll('.context-menu [role=menuitem]')) item.tabIndex = -1;

function positionMenu(menu, x, y) {
    menu.style.display = 'block';
    const margin = 6;
    const left = Math.max(margin, Math.min(x, window.innerWidth - menu.offsetWidth - margin));
    const roomBelow = window.innerHeight - y - margin;
    const top = roomBelow >= menu.offsetHeight ? y : Math.max(margin, y - menu.offsetHeight);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    menu.style.transformOrigin = `${x - left}px ${y - top}px`;
}

function showContextMenu(e, fileItem, point = { x: e.clientX, y: e.clientY }) {
    clearTimeout(contextMenuCloseTimer);
    elements.contextMenu.classList.remove('closing');
    e.preventDefault();
    hideBlankContextMenu();
    
    selectFileItem(fileItem);
    elements.contextMenu.querySelector('[data-action="rename"]').hidden = !!fileItem.dataset.appId;
    
    // 更新分类子菜单
    updateCategorySubmenu();
    
    positionMenu(elements.contextMenu, point.x, point.y);
    elements.categorySubmenu.scrollTop = 0;

}

function hideContextMenu() {
    if (getComputedStyle(elements.contextMenu).display === 'none') return;
    clearTimeout(contextMenuCloseTimer);
    elements.contextMenu.querySelector('.has-submenu')?.classList.remove('is-open');
    if (presentation.reducedMotion || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        elements.contextMenu.style.display = 'none';
        elements.contextMenu.classList.remove('closing');
        return;
    }
    elements.contextMenu.classList.add('closing');
    contextMenuCloseTimer = setTimeout(() => {
        elements.contextMenu.style.display = 'none';
        elements.contextMenu.classList.remove('closing');
    }, 150);
}

// 空白区域右键菜单
function showBlankContextMenu(e) {
    e.preventDefault();
    clearTimeout(blankContextMenuCloseTimer);
    elements.blankContextMenu.classList.remove('closing');
    hideContextMenu();
    
    positionMenu(elements.blankContextMenu, e.clientX, e.clientY);

}

function hideBlankContextMenu() {
    if (!elements.blankContextMenu || getComputedStyle(elements.blankContextMenu).display === 'none') return;
    clearTimeout(blankContextMenuCloseTimer);
    if (presentation.reducedMotion || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        elements.blankContextMenu.style.display = 'none';
        elements.blankContextMenu.classList.remove('closing');
        return;
    }
    elements.blankContextMenu.classList.add('closing');
    blankContextMenuCloseTimer = setTimeout(() => {
        elements.blankContextMenu.style.display = 'none';
        elements.blankContextMenu.classList.remove('closing');
    }, 150);
}

elements.categoryList.addEventListener('contextmenu', (e) => {
    const fileItem = e.target.closest('.file-item');
    if (fileItem) {
        showContextMenu(e, fileItem);
    }
});

elements.searchResultsList?.addEventListener('contextmenu', (e) => {
    const fileItem = e.target.closest('.file-item');
    if (fileItem) {
        showContextMenu(e, fileItem);
    }
});

// 面板空白区域右键
elements.panel.addEventListener('contextmenu', (e) => {
    // 只在非文件区域触发
    if (!e.target.closest('.file-item') && !e.target.closest('.context-menu')) {
        showBlankContextMenu(e);
    }
});

document.addEventListener('click', () => {
    hideContextMenu();
    hideBlankContextMenu();
});

// 右键菜单操作 - 文件
elements.contextMenu.addEventListener('click', async (e) => {
    const menuItem = e.target.closest('.menu-item');
    if (!menuItem || !state.selectedFile) return;
    
    // 如果点击的是有子菜单的项，不处理
    if (menuItem.classList.contains('has-submenu')) {
        e.stopPropagation();
        openCategorySubmenu();
        return;
    }
    
    const action = menuItem.dataset.action;
    const { path, name, appId } = state.selectedFile;
    if (elements.contextMenu.contains(document.activeElement)) currentView().querySelector('.file-item.selected')?.focus({ preventScroll: true });
    
    switch (action) {
        case 'open':
            await openFile(path, appId);
            break;
        case 'locate':
            await locateFile(path, appId);
            break;
        case 'copy':
            await copyToClipboard(path);
            break;
        case 'rename':
            if (!appId) showRenameDialog(path, name);
            break;
    }
    
    hideContextMenu();
});

// 分类子菜单点击
elements.categorySubmenu?.addEventListener('click', async (e) => {
    e.stopPropagation();
    const submenuItem = e.target.closest('.submenu-item');
    if (!submenuItem || !state.selectedFile) return;
    
    const categoryKey = submenuItem.dataset.category;
    const { path, appId } = state.selectedFile;
    hideContextMenu();
    if (appId) {
        const category = categoryKey === 'null' ? 'program' : categoryKey;
        if (category !== 'program' && !isValidFileCategoryKey(category, state.customCategories)) return;
        let saved = false;
        try {
            await invoke('desktop_set_app_category', { path, category });
            saved = true;
            if (scanPromise) await scanPromise.catch(() => {});
            // Also refresh locally if the cross-window notification is missed.
            await loadDesktopFiles();
        } catch (error) { setDesktopStatus(`${saved ? '应用分类已保存，刷新失败' : '应用分类保存失败'} · ${String(error)}`); }
    } else {
        if (moveFileToCategory(path, categoryKey === 'null' ? null : categoryKey)) {
            const category = state.customCategories.find(item => item.key === categoryKey);
            setDesktopStatus(category ? `已归入「${category.name}」` : '已恢复默认分类');
        }
    }
});

// 空白区域菜单操作
elements.blankContextMenu?.addEventListener('click', async (e) => {
    const menuItem = e.target.closest('.menu-item');
    if (!menuItem) return;
    
    const action = menuItem.dataset.action;
    
    switch (action) {
        case 'create-category':
            showCreateCategoryDialog();
            break;
        case 'manage-categories':
            showManageCategoriesDialog();
            break;
        case 'refresh':
            await refreshCurrentView();
            break;
    }
    
    hideBlankContextMenu();
});

// ============================================
// 创建分类对话框
// ============================================
let selectedCategoryIcon = '📁';

document.getElementById('addCategory').addEventListener('click', showCreateCategoryDialog);
document.getElementById('manageCategories').addEventListener('click', showManageCategoriesDialog);

function showCreateCategoryDialog() {
    elements.createCategoryDialog.style.display = 'flex';
    elements.createCategoryDialog.classList.remove('closing');
    elements.categoryNameInput.value = '';
    elements.categoryNameInput.setCustomValidity('');
    selectedCategoryIcon = '📁';
    
    // 重置图标选择
    elements.iconPicker.querySelectorAll('.icon-option').forEach(opt => {
        opt.classList.toggle('selected', opt.dataset.icon === '📁');
        opt.setAttribute('aria-pressed', String(opt.dataset.icon === '📁'));
    });
    
    requestAnimationFrame(() => {
        elements.categoryNameInput.focus();
    });
}

function hideCreateCategoryDialog() {
    elements.createCategoryDialog.style.display = 'none';
    document.getElementById('addCategory').focus({ preventScroll: true });
}

elements.iconPicker?.addEventListener('click', (e) => {
    const option = e.target.closest('.icon-option');
    if (!option) return;
    
    elements.iconPicker.querySelectorAll('.icon-option').forEach(opt => {
        opt.classList.remove('selected');
        opt.setAttribute('aria-pressed', 'false');
    });
    option.classList.add('selected');
    option.setAttribute('aria-pressed', 'true');
    selectedCategoryIcon = option.dataset.icon;
});

elements.createCategoryCancelBtn?.addEventListener('click', () => {
    hideCreateCategoryDialog();
});

elements.createCategoryConfirmBtn?.addEventListener('click', () => {
    const name = elements.categoryNameInput.value.trim();
    if (!name) {
        elements.categoryNameInput.focus();
        return;
    }
    
    if (!createCategory(name, selectedCategoryIcon)) {
        elements.categoryNameInput.setCustomValidity(categoryController.error || '分类名称已存在');
        elements.categoryNameInput.reportValidity();
        elements.categoryNameInput.addEventListener('input', () => elements.categoryNameInput.setCustomValidity(''), { once: true });
        return;
    }
    hideCreateCategoryDialog();
});

elements.categoryNameInput?.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') {
        e.preventDefault();
        elements.createCategoryConfirmBtn.click();
    }
});

// ============================================
// 管理分类对话框
// ============================================
function showManageCategoriesDialog() {
    pendingCategoryRemoval = null;
    renderManageCategoriesList();
    elements.manageCategoriesDialog.style.display = 'flex';
    elements.manageCategoriesDialog.classList.remove('closing');
    requestAnimationFrame(() => elements.manageCategoriesCloseBtn.focus());
}

function hideManageCategoriesDialog() {
    elements.manageCategoriesDialog.style.display = 'none';
    document.getElementById('manageCategories').focus({ preventScroll: true });
}

let pendingCategoryRemoval = null;
function renderManageCategoriesList() {
    if (state.customCategories.length === 0) {
        elements.customCategoriesList.innerHTML = `
            <div class="empty-categories">
                <span>暂无自定义分类</span>
            </div>
        `;
        return;
    }
    
    const groups = groupCategoryFiles(state);
    elements.customCategoriesList.innerHTML = state.customCategories.map(cat => {
        const fileCount = groups.get(cat.key)?.length || 0;
        return `
            <div class="category-manage-item" data-key="${cat.key}">
                <span class="category-manage-icon">${cat.icon}</span>
                <span class="category-manage-name">${escapeHtml(cat.name)}</span>
                <span class="category-manage-count">${fileCount} 个文件</span>
                ${pendingCategoryRemoval === cat.key
                    ? '<button type="button" class="category-remove-cancel">取消</button><button type="button" class="category-remove-confirm">确认移除</button>'
                    : `<button type="button" class="category-delete-btn" data-key="${cat.key}" aria-label="移除分类 ${escapeHtml(cat.name)}" title="移除分类">×</button>`}
                ${pendingCategoryRemoval === cat.key ? '<small class="category-remove-note">移除后，文件会恢复到默认分类。</small>' : ''}
            </div>
        `;
    }).join('');
}

elements.customCategoriesList?.addEventListener('click', (e) => {
    const row = e.target.closest('.category-manage-item');
    if (!row || !e.target.closest('button')) return;
    const key = row.dataset.key;
    if (e.target.closest('.category-remove-confirm')) {
        if (!deleteCategory(key)) {
            row.querySelector('.category-remove-note').textContent = categoryController.error;
            return;
        }
    }
    pendingCategoryRemoval = e.target.closest('.category-delete-btn') ? key : null;
    renderManageCategoriesList();
    const next = elements.customCategoriesList.querySelector('.category-remove-cancel')
        || [...elements.customCategoriesList.querySelectorAll('.category-delete-btn')].find(button => button.dataset.key === key)
        || elements.manageCategoriesCloseBtn;
    next.focus();

});

elements.manageCategoriesCloseBtn?.addEventListener('click', () => {
    hideManageCategoriesDialog();
});

// 重命名对话框
let renameTarget = null;
function showRenameDialog(path, name) {
    elements.renameDialog.style.display = 'flex';
    elements.renameDialog.classList.remove('closing');
    elements.renameInput.value = name;
    document.getElementById('renameError').textContent = '';
    renameTarget = { path, name };
    
    // 延迟focus以确保动画流畅
    requestAnimationFrame(() => {
        elements.renameInput.focus();
        // 选中文件名但不包括扩展名
        const dotIndex = name.lastIndexOf('.');
        if (dotIndex > 0) {
            elements.renameInput.setSelectionRange(0, dotIndex);
        } else {
            elements.renameInput.select();
        }
    });
    
}

function hideRenameDialog() {
    if (!renameTarget || elements.renameConfirmBtn.disabled) return;
    elements.renameDialog.style.display = 'none';
    const target = [...currentView().querySelectorAll('.file-item')].find(row => row.dataset.path === renameTarget.path);
    (target || elements.searchInput).focus({ preventScroll: true });
    renameTarget = null;
}

elements.renameCancelBtn.addEventListener('click', hideRenameDialog);

elements.renameConfirmBtn.addEventListener('click', async () => {
    if (!renameTarget || elements.renameConfirmBtn.disabled) return;
    const newName = elements.renameInput.value.trim();
    const errorLabel = document.getElementById('renameError');
    if (!newName) { errorLabel.textContent = '请输入新名称'; elements.renameInput.focus(); return; }
    if (newName !== renameTarget.name) {
        const { renameConfirmBtn, renameCancelBtn, renameInput } = elements;
        renameConfirmBtn.disabled = renameCancelBtn.disabled = renameInput.readOnly = true;
        renameConfirmBtn.textContent = '保存中…';
        errorLabel.textContent = '';
        let result;
        try { result = await renameFile(renameTarget.path, newName); }
        finally {
            renameConfirmBtn.disabled = renameCancelBtn.disabled = renameInput.readOnly = false;
            renameConfirmBtn.textContent = '保存';
        }
        if (result.error) { errorLabel.textContent = result.error; renameInput.focus(); return; }
        renameTarget.path = result.newPath;
    }
    hideRenameDialog();
});

elements.renameInput.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
        elements.renameConfirmBtn.click();
    }
});

// 搜索功能
for (const [command, category] of Object.entries(SEARCH_COMMANDS)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.command = command;
    button.innerHTML = `<code>${command}</code> ${CATEGORIES[category].name}`;
    elements.commandHint.append(button);
}

function applySearch() {
    const query = elements.searchInput.value.trim();
    state.searchQuery = query;
    state.isSearching = !!query;
    elements.searchClear.style.display = elements.searchInput.value ? 'grid' : 'none';
    elements.commandHint.classList.toggle('visible', query.startsWith('/') && query.length <= 2);
    for (const button of elements.commandHint.children) {
        button.setAttribute('aria-pressed', String(query.toLowerCase() === button.dataset.command));
    }
    if (query) searchFiles(query);
    elements.searchResults.scrollTop = 0;
    syncViewVisibility();
}

function setSearch(value) {
    elements.searchInput.value = value;
    applySearch();
}

elements.searchInput.addEventListener('input', event => { if (!event.isComposing) applySearch(); });
elements.searchInput.addEventListener('compositionend', applySearch);
elements.commandHint.addEventListener('click', event => {
    const button = event.target.closest('[data-command]');
    if (!button) return;
    setSearch(button.dataset.command + ' ');
    elements.searchInput.focus();
});
elements.searchClear.addEventListener('click', () => {
    setSearch('');
    elements.searchInput.focus();
});

// 刷新按钮
elements.refreshBtn.addEventListener('click', () => {
    refreshCurrentView();
});

// ============================================
// 拖拽调整大小
// ============================================

// 监听窗口显示/隐藏事件，隐藏时关闭右键菜单并清除拖动状态
document.addEventListener('visibilitychange', async () => {
    if (document.hidden) {
        hideContextMenu();
        hideRenameDialog();
        closeAppearance();
        
        await windowController.cancelInteractions();
        interactions.clear();
    } else {
        applyPresentation(getDesktopOrganizerSettings());
        if (Date.now() - lastSuccessfulScanAt < LIVE_RESCAN_INTERVAL_MS) return;
        // 只在窗口重新可见时刷新，不使用后台轮询。
        if (state.folderView.active) {
            void refreshCurrentView();
        } else {
            void loadDesktopFiles();
        }
    }
});

// 二级菜单使用短暂的关闭宽限期，避免鼠标穿过菜单间隙时意外消失。
const moveCategoryMenuItem = elements.contextMenu.querySelector('.menu-item.has-submenu');
let submenuCloseTimer = null;
function cancelSubmenuClose() { clearTimeout(submenuCloseTimer); submenuCloseTimer = null; }
function openCategorySubmenu() {
    cancelSubmenuClose();
    const anchor = moveCategoryMenuItem.getBoundingClientRect();
    const submenu = elements.categorySubmenu;
    const gap = 5, margin = 6;
    const roomRight = window.innerWidth - anchor.right;
    const openLeft = roomRight < submenu.offsetWidth + gap + margin && anchor.left > roomRight;
    const x = openLeft ? anchor.left - submenu.offsetWidth - gap : anchor.right + gap;
    const left = Math.max(margin, Math.min(x, window.innerWidth - submenu.offsetWidth - margin));
    const top = Math.max(margin, Math.min(anchor.top, window.innerHeight - submenu.offsetHeight - margin));
    submenu.classList.toggle('submenu-left', openLeft);
    submenu.style.left = `${left - anchor.left}px`;
    submenu.style.top = `${top - anchor.top}px`;
    moveCategoryMenuItem.classList.add('is-open');
}
function closeUnfocusedSubmenu() {
    if (!elements.categorySubmenu.contains(document.activeElement)) moveCategoryMenuItem.classList.remove('is-open');
}
function scheduleSubmenuClose() {
    cancelSubmenuClose();
    submenuCloseTimer = setTimeout(closeUnfocusedSubmenu, 260);
}
moveCategoryMenuItem?.addEventListener('pointerenter', openCategorySubmenu);
moveCategoryMenuItem?.addEventListener('pointerleave', scheduleSubmenuClose);
elements.categorySubmenu?.addEventListener('pointerenter', openCategorySubmenu);
elements.categorySubmenu?.addEventListener('pointerleave', scheduleSubmenuClose);

// 窗口失去焦点时关闭右键菜单
window.addEventListener('blur', () => {
    hideContextMenu();
});

// ============================================
// 初始化
// ============================================
async function init() {
    await loadUserPreferences();
    classicWindowReady = true;
    syncAppearanceControls();
    state.categoryPreferences = readClassicCategoryPreferences(globalThis.localStorage);
    loadCustomCategories();
    await window.__TAURI__.event?.listen('desktop-app-index-changed', async () => {
        appIconCache.clear();
        const pendingScan = scanPromise;
        if (pendingScan) await pendingScan.catch(() => {});
        await loadDesktopFiles();
    });
    await window.__TAURI__.event?.listen('desktop-organizer-presentation-changed', () => {
        // Native acknowledgements can complete out of order during rapid clicks.
        // Shared persisted preferences always contain the latest complete choice.
        applyPresentation(getDesktopOrganizerSettings());
    });
    hydrateCachedDesktopSnapshot();
    await loadDesktopFiles();
    await windowController.syncHotzonePosition();
}

init();

window.addEventListener('pagehide', () => {
    void Promise.resolve(sidebarVisibilityListener).then(unlisten => unlisten?.());
    categoryMotion.destroy();
    appIconHydrator.destroy();
    legacyPopupObserver.disconnect();
    interactions.clear();
});
