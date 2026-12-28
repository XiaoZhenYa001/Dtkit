/**
 * 应用状态管理 - 单例模式
 * 所有模块共享同一个状态对象
 */
import { invokeCommand } from './ipc.js';

export const VIEW_BADGES = Object.freeze({
    toolLibrary: '工作台',
    favorites: '收藏夹',
    settings: '设置'
});

export const TOOL_CATEGORY_BADGES = Object.freeze({
    dev: '开发',
    design: '设计',
    utility: '日常',
    other: '其他'
});

function readStoredFavorites() {
    try {
        const parsed = JSON.parse(localStorage.getItem('dtkit_favorites') || '[]');
        if (!Array.isArray(parsed)) return [];
        return [...new Set(parsed.filter(item => typeof item === 'string' && item.length > 0)
            .map(item => item === 'memo' ? 'sticky-notes' : item))];
    } catch {
        return [];
    }
}

// 创建默认初始标签
function createDefaultTab() {
    return {
        id: 'toolLibrary',
        title: '工具库',
        icon: 'ri-apps-2-line',
        badge: VIEW_BADGES.toolLibrary,
        toolId: null,
        viewType: 'toolLibrary', // toolLibrary | favorites | settings
        active: true,
        history: [{ toolId: null, viewType: 'toolLibrary' }],
        historyIndex: 0
    };
}

let legacyDownloadPathAtStartup = localStorage.getItem('dtkit_downloadPath');

// 应用状态单例
const appState = {
    tabs: [createDefaultTab()],
    activeTabId: 'toolLibrary',
    currentView: 'toolLibrary',
    currentToolId: null,
    searchQuery: '',
    favorites: readStoredFavorites(),
    // 设置项
    settings: {
        downloadPath: localStorage.getItem('dtkit_downloadPath') || 'D:\\Program Files\\DtKit\\Downloads'
    }
};

// ============================================
// 状态持久化方法
// ============================================

/**
 * 保存收藏列表到 localStorage
 */
export function saveFavorites() {
    try {
        localStorage.setItem('dtkit_favorites', JSON.stringify(appState.favorites));
    } catch (error) {
        console.warn('[DtKit] 保存收藏列表失败', error);
    }
}

/**
 * 保存下载路径到 localStorage
 */
export function saveDownloadPath(path) {
    appState.settings.downloadPath = path;
    try {
        localStorage.setItem('dtkit_downloadPath', path);
    } catch (error) {
        console.warn('[DtKit] 保存下载路径失败', error);
    }
}

/**
 * 获取下载路径
 */
export function getDownloadPath() {
    return appState.settings.downloadPath;
}

export async function syncManagedStorageLayout() {
    const layout = await invokeCommand('get_storage_layout', {}, { fallback: null });
    if (layout?.downloads) saveDownloadPath(layout.downloads);
    return layout;
}

export function getLegacyDownloadPathAtStartup() {
    return legacyDownloadPathAtStartup;
}

export function markLegacyDownloadPathMigrated() {
    legacyDownloadPathAtStartup = null;
}

/**
 * 切换收藏状态
 */
export function toggleFavorite(toolId) {
    const index = appState.favorites.indexOf(toolId);
    if (index > -1) {
        appState.favorites.splice(index, 1);
    } else {
        appState.favorites.push(toolId);
    }
    saveFavorites();
}

/**
 * 检查是否已收藏
 */
export function isFavorited(toolId) {
    return appState.favorites.includes(toolId);
}

/**
 * 清空收藏
 */
export function clearFavorites() {
    appState.favorites = [];
    saveFavorites();
}

/**
 * 获取当前活动标签
 */
export function getActiveTab() {
    return appState.tabs.find(t => t.id === appState.activeTabId);
}

/**
 * 创建新标签的默认配置
 */
export function createNewTabConfig() {
    return {
        id: createPageId('tab'),
        title: '工具库',
        icon: 'ri-apps-2-line',
        badge: VIEW_BADGES.toolLibrary,
        toolId: null,
        viewType: 'toolLibrary', // toolLibrary | favorites | settings
        active: false,
        history: [{ toolId: null, viewType: 'toolLibrary' }],
        historyIndex: 0
    };
}

let pageSequence = 0;
export function createPageId(prefix = 'page') {
    return `${prefix}_${globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}_${++pageSequence}`}`;
}

// 导出状态单例
export default appState;

// 将 getDownloadPath 挂载到 window 供其他地方使用
if (typeof window !== 'undefined') window.getDownloadPath = getDownloadPath;
