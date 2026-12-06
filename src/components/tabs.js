/**
 * 标签页管理组件
 */
import appState, { createNewTabConfig } from '../core/state.js';
import DOM from '../core/dom.js';

// 回调函数引用（由主模块注入）
let onSwitchTab = null;
let onUpdateContentView = null;
let onUpdateBackForwardButtons = null;
let onCloseTab = null;
let onBeforeCloseTab = null;
const closingTabs = new Set();
let tabBarObserver = null;
let tabBarListenersBound = false;
let tabBarController = null;

function revealActiveTab() {
    DOM.tabBar?.querySelector('.tab--active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function bindTabBarEvents() {
    if (!DOM.tabBar || tabBarListenersBound) return;
    tabBarListenersBound = true;
    tabBarController = new AbortController();
    const { signal } = tabBarController;

    DOM.tabBar.addEventListener('click', event => {
        const closeBtn = event.target.closest('.tab__close');
        const tabEl = event.target.closest('.tab[data-tab-id]');
        if (!tabEl) return;
        const { tabId } = tabEl.dataset;
        if (closeBtn) {
            event.stopPropagation();
            void closeTab(tabId);
            return;
        }
        switchTab(tabId);
    }, { signal });

    DOM.tabBar.addEventListener('keydown', event => {
        const tabEl = event.target.closest('.tab[data-tab-id]');
        if (!tabEl) return;
        if (event.key === 'Enter' || event.key === ' ') {
            if (event.target.closest('.tab__close')) return;
            event.preventDefault();
            switchTab(tabEl.dataset.tabId);
        } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
            const index = appState.tabs.findIndex(item => item.id === tabEl.dataset.tabId);
            if (index < 0 || appState.tabs.length < 2) return;
            event.preventDefault();
            const nextIndex = (index + (event.key === 'ArrowRight' ? 1 : -1) + appState.tabs.length) % appState.tabs.length;
            switchTab(appState.tabs[nextIndex].id);
            DOM.tabBar?.querySelector(`.tab[data-tab-id="${CSS.escape(appState.tabs[nextIndex].id)}"]`)?.focus();
        }
    }, { signal });

    DOM.tabBar.addEventListener('mouseup', event => {
        if (event.button !== 1 || appState.tabs.length <= 1) return;
        const tabEl = event.target.closest('.tab[data-tab-id]');
        if (!tabEl) return;
        event.preventDefault();
        void closeTab(tabEl.dataset.tabId);
    }, { signal });

    window.addEventListener('pagehide', () => {
        tabBarObserver?.disconnect();
        tabBarObserver = null;
        tabBarController?.abort();
        tabBarController = null;
        tabBarListenersBound = false;
    }, { once: true });
}

/**
 * 注入回调函数
 */
export function setTabCallbacks(callbacks) {
    onSwitchTab = callbacks.onSwitchTab;
    onUpdateContentView = callbacks.onUpdateContentView;
    onUpdateBackForwardButtons = callbacks.onUpdateBackForwardButtons;
    onCloseTab = callbacks.onCloseTab;
    onBeforeCloseTab = callbacks.onBeforeCloseTab;
    bindTabBarEvents();
    if (DOM.tabBar && !tabBarObserver && typeof ResizeObserver === 'function') {
        tabBarObserver = new ResizeObserver(revealActiveTab);
        tabBarObserver.observe(DOM.tabBar);
    }
}

/**
 * 添加新标签页
 */
export function addTab() {
    const newTab = createNewTabConfig();
    appState.tabs.push(newTab);
    switchTab(newTab.id);
}

/**
 * 关闭标签页
 */
export async function closeTab(tabId) {
    if (closingTabs.has(tabId) || !appState.tabs.some(t => t.id === tabId) || appState.tabs.length === 1) return;
    closingTabs.add(tabId);
    try {
        if (onBeforeCloseTab && await onBeforeCloseTab(tabId) === false) return;
        const index = appState.tabs.findIndex(t => t.id === tabId);
        if (index < 0 || appState.tabs.length === 1) return;

        appState.tabs.splice(index, 1);
        onCloseTab?.(tabId);

        if (appState.activeTabId === tabId && appState.tabs.length > 0) {
            const newIndex = Math.max(0, index - 1);
            switchTab(appState.tabs[newIndex].id);
        } else {
            renderTabs();
        }
    } finally {
        closingTabs.delete(tabId);
    }
}

/**
 * 切换标签页
 */
export function switchTab(tabId) {
    appState.activeTabId = tabId;
    let activeTab = null;
    for (const item of appState.tabs) {
        const isCurrent = item.id === tabId;
        item.active = isCurrent;
        if (isCurrent) activeTab = item;
    }
    if (activeTab) {
        // 根据标签的 viewType 或 toolId 设置 currentView
        if (activeTab.toolId) {
            appState.currentView = activeTab.toolId;
        } else {
            appState.currentView = activeTab.viewType || 'toolLibrary';
        }
    }
    renderTabs();
    if (onUpdateContentView) onUpdateContentView();
    if (onUpdateBackForwardButtons) onUpdateBackForwardButtons();
}

/**
 * 渲染标签栏
 */
export function renderTabs() {
    if (!DOM.tabBar) return;
    bindTabBarEvents();

    const focusedTabId = DOM.tabBar.contains(document.activeElement)
        ? document.activeElement.closest?.('.tab[data-tab-id]')?.dataset?.tabId
        : null;

    const fragment = document.createDocumentFragment();
    const canClose = appState.tabs.length > 1;

    appState.tabs.forEach(tab => {
        const isActive = tab.id === appState.activeTabId;
        const tabEl = document.createElement('div');
        tabEl.className = isActive ? 'tab tab--active' : 'tab';
        tabEl.dataset.tabId = tab.id;
        tabEl.setAttribute('role', 'tab');
        tabEl.setAttribute('aria-selected', String(isActive));
        tabEl.tabIndex = isActive ? 0 : -1;

        const label = document.createElement('div');
        label.className = 'tab__label';
        const icon = document.createElement('span');
        icon.className = 'tab__icon';
        const glyph = document.createElement('i');
        glyph.className = tab.icon;
        glyph.setAttribute('aria-hidden', 'true');
        icon.append(glyph);
        const text = document.createElement('span');
        text.className = 'tab__title';
        text.textContent = tab.title;
        label.append(icon, text);
        tabEl.appendChild(label);

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'tab__close';
        closeBtn.innerHTML = '<i class="ri-close-line" aria-hidden="true"></i>';
        closeBtn.title = `关闭“${tab.title}”`;
        closeBtn.setAttribute('aria-label', `关闭“${tab.title}”`);
        closeBtn.style.display = canClose ? 'flex' : 'none';
        tabEl.appendChild(closeBtn);

        fragment.appendChild(tabEl);
    });

    DOM.tabBar.replaceChildren(fragment);

    if (focusedTabId) {
        const nextFocus = DOM.tabBar.querySelector(`.tab[data-tab-id="${CSS.escape(focusedTabId)}"]`)
            || DOM.tabBar.querySelector('.tab--active');
        nextFocus?.focus({ preventScroll: true });
    }
    revealActiveTab();
}
