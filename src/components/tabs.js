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
let onReorderTabs = null;
const closingTabs = new Set();
let tabBarObserver = null;
let tabBarListenersBound = false;
let tabBarController = null;
let suppressTabClick = false;
let dragSession = null;

function revealActiveTab() {
    if (dragSession?.dragging) return;
    DOM.tabBar?.querySelector('.tab--active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

export function reorderTab(fromIndex, toIndex) {
    if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex)) return false;
    if (fromIndex < 0 || toIndex < 0 || fromIndex >= appState.tabs.length || toIndex >= appState.tabs.length || fromIndex === toIndex) {
        return false;
    }
    const [moved] = appState.tabs.splice(fromIndex, 1);
    appState.tabs.splice(toIndex, 0, moved);
    return true;
}

function reducedMotion() {
    return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

function flipTabSiblings(tabEls, beforeLefts, excludeEl) {
    if (reducedMotion()) return;
    for (const el of tabEls) {
        if (el === excludeEl || !el.animate) continue;
        const prev = beforeLefts.get(el);
        if (prev === undefined) continue;
        const deltaX = prev - el.getBoundingClientRect().left;
        if (Math.abs(deltaX) < 0.5) continue;
        el.animate(
            [{ transform: `translate3d(${deltaX}px, 0, 0)` }, { transform: 'translate3d(0, 0, 0)' }],
            { duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
        );
    }
}

function cleanupActiveDrag(commit = true) {
    const drag = dragSession;
    if (!drag) return;
    dragSession = null;
    if (drag.scrollFrame !== null) {
        cancelAnimationFrame(drag.scrollFrame);
        drag.scrollFrame = null;
    }
    drag.dragController?.abort();

    if (!drag.dragging) return;
    suppressTabClick = true;
    setTimeout(() => { suppressTabClick = false; }, 120);

    const { tabEl, moved } = drag;
    DOM.tabBar?.classList.remove('is-tab-dragging');
    const finish = () => {
        if (tabEl) {
            tabEl.classList.remove('tab--dragging');
            tabEl.style.transform = '';
        }
        if (commit && moved) onReorderTabs?.();
    };
    const currentTransform = tabEl?.style.transform;
    if (!tabEl || !currentTransform || reducedMotion() || !tabEl.animate) {
        finish();
        return;
    }
    const settle = tabEl.animate(
        [{ transform: currentTransform }, { transform: 'translate3d(0, 0, 0)' }],
        { duration: 150, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
    );
    tabEl.style.transform = '';
    settle.finished.then(finish, finish);
}

function updateTabDragPosition(clientX) {
    const drag = dragSession;
    if (!drag || !drag.dragging || !DOM.tabBar) return;
    drag.currentX = clientX;
    const bar = DOM.tabBar;
    const barRect = bar.getBoundingClientRect();
    const minLeft = barRect.left - 6;
    const maxLeft = Math.max(minLeft, barRect.right - drag.width + 6);
    const visualLeft = Math.min(maxLeft, Math.max(minLeft, clientX - drag.grabOffset));
    const slotLeft = drag.originLeft - bar.scrollLeft;
    drag.tabEl.style.transform = `translate3d(${visualLeft - slotLeft}px, 0, 0)`;

    const siblings = [...bar.querySelectorAll('.tab[data-tab-id]')];
    const fromIndex = siblings.indexOf(drag.tabEl);
    if (fromIndex < 0) return;
    const dragCenter = visualLeft + drag.width / 2;

    let toIndex = fromIndex;
    if (dragCenter < siblings[fromIndex].getBoundingClientRect().left + drag.width / 2) {
        for (let i = fromIndex - 1; i >= 0; i--) {
            const rect = siblings[i].getBoundingClientRect();
            if (dragCenter < rect.left + rect.width / 2) toIndex = i;
            else break;
        }
    } else {
        for (let i = fromIndex + 1; i < siblings.length; i++) {
            const rect = siblings[i].getBoundingClientRect();
            if (dragCenter > rect.left + rect.width / 2) toIndex = i;
            else break;
        }
    }

    if (toIndex !== fromIndex) {
        const beforeLefts = new Map(siblings.map(el => [el, el.getBoundingClientRect().left]));
        const appFrom = appState.tabs.findIndex(item => item.id === drag.tabId);
        const targetId = siblings[toIndex]?.dataset.tabId;
        const appTo = appState.tabs.findIndex(item => item.id === targetId);
        if (appFrom >= 0 && appTo >= 0) {
            reorderTab(appFrom, appTo);
            drag.moved = true;
        }
        const anchor = toIndex > fromIndex ? siblings[toIndex].nextSibling : siblings[toIndex];
        bar.insertBefore(drag.tabEl, anchor);
        drag.tabEl.style.transform = '';
        const newSlotLeft = drag.tabEl.getBoundingClientRect().left;
        drag.originLeft = newSlotLeft + bar.scrollLeft;
        drag.tabEl.style.transform = `translate3d(${visualLeft - newSlotLeft}px, 0, 0)`;
        flipTabSiblings(siblings, beforeLefts, drag.tabEl);
    }
}

function bindTabBarEvents() {
    if (!DOM.tabBar || tabBarListenersBound) return;
    tabBarListenersBound = true;
    tabBarController = new AbortController();
    const { signal } = tabBarController;

    DOM.tabBar.addEventListener('click', event => {
        if (suppressTabClick) {
            suppressTabClick = false;
            event.preventDefault();
            event.stopPropagation();
            return;
        }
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
    }, { capture: true, signal });

    DOM.tabBar.addEventListener('pointerdown', event => {
        if (event.button !== 0 || event.target.closest('.tab__close') || appState.tabs.length < 2) return;
        const tabEl = event.target.closest('.tab[data-tab-id]');
        if (!tabEl) return;
        cleanupActiveDrag(false);
        const dragController = new AbortController();
        dragSession = {
            tabId: tabEl.dataset.tabId,
            pointerId: event.pointerId,
            startX: event.clientX,
            currentX: event.clientX,
            dragging: false,
            moved: false,
            tabEl,
            originLeft: 0,
            width: 0,
            grabOffset: 0,
            scrollFrame: null,
            dragController
        };

        const stepAutoScroll = () => {
            const drag = dragSession;
            if (!drag || !drag.dragging || !DOM.tabBar) return;
            const bar = DOM.tabBar;
            if (bar.scrollWidth > bar.clientWidth) {
                const rect = bar.getBoundingClientRect();
                const edge = 36;
                let delta = 0;
                if (drag.currentX < rect.left + edge) {
                    delta = -Math.ceil(((rect.left + edge - drag.currentX) / edge) * 10);
                } else if (drag.currentX > rect.right - edge) {
                    delta = Math.ceil(((drag.currentX - (rect.right - edge)) / edge) * 10);
                }
                if (delta !== 0) {
                    bar.scrollLeft += delta;
                    updateTabDragPosition(drag.currentX);
                }
            }
            drag.scrollFrame = requestAnimationFrame(stepAutoScroll);
        };

        window.addEventListener('pointermove', moveEvent => {
            const drag = dragSession;
            if (!drag || moveEvent.pointerId !== drag.pointerId) return;
            if (!drag.dragging) {
                if (Math.abs(moveEvent.clientX - drag.startX) < 5) return;
                if (appState.activeTabId !== drag.tabId) {
                    switchTab(drag.tabId);
                }
                const liveEl = DOM.tabBar?.querySelector(`.tab[data-tab-id="${CSS.escape(drag.tabId)}"]`);
                if (!liveEl) {
                    cleanupActiveDrag(false);
                    return;
                }
                drag.tabEl = liveEl;
                const rect = liveEl.getBoundingClientRect();
                drag.originLeft = rect.left + (DOM.tabBar?.scrollLeft || 0);
                drag.width = rect.width;
                drag.grabOffset = drag.startX - rect.left;
                drag.dragging = true;
                DOM.tabBar?.classList.add('is-tab-dragging');
                liveEl.classList.add('tab--dragging');
                drag.scrollFrame = requestAnimationFrame(stepAutoScroll);
            }
            moveEvent.preventDefault();
            updateTabDragPosition(moveEvent.clientX);
        }, { signal: dragController.signal });

        for (const endEvent of ['pointerup', 'pointercancel']) {
            window.addEventListener(endEvent, upEvent => {
                if (!dragSession || upEvent.pointerId !== dragSession.pointerId) return;
                cleanupActiveDrag(endEvent === 'pointerup');
            }, { signal: dragController.signal });
        }
        window.addEventListener('blur', () => cleanupActiveDrag(true), { signal: dragController.signal });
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
            if (event.ctrlKey && event.shiftKey) {
                const targetIndex = event.key === 'ArrowRight'
                    ? Math.min(appState.tabs.length - 1, index + 1)
                    : Math.max(0, index - 1);
                if (reorderTab(index, targetIndex)) {
                    renderTabs();
                    DOM.tabBar?.querySelector(`.tab[data-tab-id="${CSS.escape(tabEl.dataset.tabId)}"]`)?.focus({ preventScroll: true });
                    onReorderTabs?.();
                }
                return;
            }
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
        cleanupActiveDrag(false);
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
    onReorderTabs = callbacks.onReorderTabs;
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
