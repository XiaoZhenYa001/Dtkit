import { createPageId } from './state.js';
import { invokeCommand, formatIpcError, isTauriRuntime } from './ipc.js';
import { mountShortcutBinding } from './shortcutBindingControl.js';
import { showToast } from './utils.js';
import '../css/tool-pages.css';
import { createToolLoading } from './toolLoading.js';

import { WORKSPACE_KEY, MAX_JOURNAL_BYTES, validId } from './toolWorkspace.js';
export { readToolWorkspace } from './toolWorkspace.js';

export function createToolPageHost({ contentArea, getTool, appState, onNewPage, onRename }) {
    const frames = new Map();
    const retainedFrames = 8;
    const hostController = new AbortController();
    const { signal } = hostController;
    let visit = 0;
    let trimming = false;
    let currentId = null;
    let powerSuspended = false;
    let shortcutDisposer = null;
    let snapshots = new Map();
    let container = document.getElementById('dynamicToolContainer');
    if (!container) { container = document.createElement('section'); container.id = 'dynamicToolContainer'; contentArea.append(container); }
    container.className = 'view tool-page-host';
    const toolbar = document.createElement('aside'); toolbar.className = 'tool-page-toolbar';
    toolbar.id = 'toolPageControls'; toolbar.hidden = true;
    toolbar.setAttribute('aria-label', '页面设置');
    const toolbarHeader = document.createElement('div'); toolbarHeader.className = 'tool-page-toolbar__header';
    const toolbarTitle = document.createElement('strong'); toolbarTitle.className = 'tool-page-toolbar__title'; toolbarTitle.textContent = '页面设置';
    const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'tool-page-toolbar__toggle';
    toggle.hidden = true;
    toggle.setAttribute('data-tool-page-toggle', ''); toggle.setAttribute('aria-controls', 'toolPageControls');
    toggle.setAttribute('aria-expanded', 'false'); toggle.setAttribute('aria-label', '打开页面设置'); toggle.title = '页面设置';
    const toggleIcon = document.createElement('i'); toggleIcon.className = 'ri-settings-3-line'; toggleIcon.setAttribute('aria-hidden', 'true');
    const toggleLabel = document.createElement('span'); toggleLabel.textContent = '页面设置';
    toggle.append(toggleIcon, toggleLabel);
    document.querySelector('.tab-container').append(toggle);
    const close = document.createElement('button'); close.type = 'button'; close.className = 'tool-page-toolbar__close';
    close.setAttribute('aria-label', '关闭页面设置'); close.title = '关闭页面设置'; close.innerHTML = '<i class="ri-close-line" aria-hidden="true"></i>';
    toolbarHeader.append(toolbarTitle, close);
    const controls = document.createElement('div'); controls.className = 'tool-page-controls';
    const toolSection = document.createElement('section'); toolSection.className = 'tool-page-section'; toolSection.hidden = true;
    const pageSection = document.createElement('section'); pageSection.className = 'tool-page-section';
    const pageTitle = document.createElement('h3'); pageTitle.textContent = '页面与窗口';
    const shortcut = document.createElement('div'); shortcut.className = 'tool-page-shortcut';
    const actions = document.createElement('div'); actions.className = 'tool-page-actions';
    const createButton = (label, attribute, icon) => {
        const button = document.createElement('button'); button.type = 'button'; button.setAttribute(attribute, '');
        button.title = label; button.setAttribute('aria-label', label);
        const glyph = document.createElement('i'); glyph.className = icon;
        glyph.setAttribute('aria-hidden', 'true');
        const text = document.createElement('span'); text.textContent = label;
        button.append(glyph, text); actions.append(button);
        button.addEventListener('click', () => setPanelOpen(false), { signal });
        return button;
    };
    const newPage = createButton('新建同类页面', 'data-tool-page-new', 'ri-add-line');
    const rename = createButton('重命名', 'data-tool-page-rename', 'ri-edit-line');
    const windowButton = createButton('独立窗口', 'data-tool-page-window', 'ri-arrow-right-up-line');
    const launcherButton = createButton('创建启动入口', 'data-tool-page-launcher', 'ri-link');
    const sleepButton = createButton('主界面休眠', 'data-tool-page-sleep', 'ri-moon-line');
    pageSection.append(pageTitle, actions);
    controls.append(toolSection, shortcut, pageSection); toolbar.append(toolbarHeader, controls); container.append(toolbar);
    function renderToolSection() {
        const runtime = frames.get(currentId)?.frame.contentWindow?.__DTKIT_TOOL_PAGE__;
        const panel = runtime?.getPagePanel?.();
        toolSection.replaceChildren(); toolSection.hidden = !panel;
        if (!panel) return;
        for (const [className, value] of [['tool-page-section__summary', panel.summary], ['tool-page-section__status', panel.status], ['tool-page-section__hint', panel.hint]]) {
            if (!value) continue;
            const text = document.createElement('p'); text.className = className; text.textContent = value; toolSection.append(text);
        }
        const toolActions = document.createElement('div'); toolActions.className = 'tool-page-actions';
        for (const action of panel.actions || []) {
            const button = document.createElement('button'); button.type = 'button'; button.dataset.toolAction = action.id;
            const glyph = document.createElement('i'); glyph.className = action.icon; glyph.setAttribute('aria-hidden', 'true');
            const label = document.createElement('span'); label.textContent = action.label;
            button.append(glyph, label); toolActions.append(button);
            button.addEventListener('click', () => {
                setPanelOpen(false);
                Promise.resolve(runtime.runPageAction(action.id)).catch(error => showToast(`操作失败：${formatIpcError(error)}`, 'error'));
            });
        }
        toolSection.append(toolActions);
    }
    function setPanelOpen(open, restoreFocus = true) {
        if (open && !currentId) return;
        if (!open) shortcut.querySelector('.is-recording')?.click();
        toolbar.hidden = !open;
        toggle.setAttribute('aria-expanded', String(open));
        if (open) {
            renderToolSection();
            toolbar.querySelector('.tool-page-actions button:not(:disabled), .shortcut-binding__record:not(:disabled), button')?.focus();
        } else if (restoreFocus && !toggle.hidden) toggle.focus();
    }
    toggle.addEventListener('click', () => setPanelOpen(toolbar.hidden), { signal });
    close.addEventListener('click', () => setPanelOpen(false), { signal });
    const dismissOnEscape = event => {
        if (event.key !== 'Escape' || toolbar.hidden) return;
        event.preventDefault(); setPanelOpen(false);
    };
    document.addEventListener('keydown', dismissOnEscape, { signal });
    document.addEventListener('pointerdown', event => {
        if (!toolbar.hidden && !toolbar.contains(event.target) && !toggle.contains(event.target)) setPanelOpen(false, false);
    }, { signal });
    document.addEventListener('focusin', event => {
        if (!toolbar.hidden && !toolbar.contains(event.target) && !toggle.contains(event.target)) setPanelOpen(false, false);
    }, { signal });
    const native = isTauriRuntime();
    [windowButton, launcherButton, sleepButton].forEach(button => { button.disabled = !native; });
    newPage.addEventListener('click', () => { const entry = frames.get(currentId); if (entry) onNewPage(entry.toolId); }, { signal });
    rename.addEventListener('click', () => onRename?.(), { signal });
    windowButton.addEventListener('click', async () => {
        const entry = frames.get(currentId); if (!entry) return;
        try { await invokeCommand('open_quick_host', { target: { kind: 'tool', toolId: entry.toolId } }, { required: true }); }
        catch (error) { showToast(`打开独立窗口失败：${formatIpcError(error)}`, 'error'); }
    }, { signal });
    launcherButton.title = '创建桌面快捷方式，下次只启动这个工具';
    launcherButton.addEventListener('click', async () => {
        const entry = frames.get(currentId); if (!entry || launcherButton.disabled) return;
        launcherButton.disabled = true;
        try {
            const path = await invokeCommand('create_tool_launcher', { toolId: entry.toolId }, { required: true });
            showToast(`已创建工具启动入口：${path}`);
        } catch (error) { showToast(`创建启动入口失败：${formatIpcError(error)}`, 'error'); }
        finally { launcherButton.disabled = false; }
    }, { signal });
    sleepButton.addEventListener('click', () => invokeCommand('sleep_main_window', {}, { required: true }).catch(error => showToast(`休眠失败：${formatIpcError(error)}`, 'error')), { signal });

    function lifecycle(entry, suspended) {
        entry.suspended = suspended;
        const runtime = entry.frame.contentWindow?.__DTKIT_TOOL_PAGE__;
        if (runtime) runtime.setSuspended(suspended);
        else entry.frame.contentWindow?.postMessage({ type: 'dtkit-tool-page-lifecycle', instanceId: entry.instanceId, suspended }, location.origin);
    }
    function hide(keepInstanceId = null) {
        setPanelOpen(false, false);
        if (!keepInstanceId) toggle.hidden = true;
        for (const entry of frames.values()) {
            if (keepInstanceId && entry.instanceId === keepInstanceId) continue;
            lifecycle(entry, true);
            entry.frame.hidden = true;
            entry.loading.element.hidden = true;
        }
        if (!keepInstanceId) {
            container.classList.remove('view--active');
            contentArea.classList.remove('content-area--tool-page');
            currentId = null;
            shortcutDisposer?.(); shortcutDisposer = null;
        }
    }
    function show(tab) {
        const tool = getTool(tab.toolId);
        if (!tool || tool.enabled === false || tool.status === 'planned') return;
        if (!validId(tab.instanceId)) {
            tab.instanceId = createPageId();
            const history = tab.history[tab.historyIndex]; if (history?.toolId === tab.toolId) history.instanceId = tab.instanceId;
        }
        let entry = frames.get(tab.instanceId);
        if (!entry) {
            const frame = document.createElement('iframe'); frame.className = 'tool-page-frame';
            frame.dataset.instanceId = tab.instanceId; frame.dataset.toolId = tab.toolId;
            frame.title = tab.title; frame.hidden = true;
            frame.inert = true;
            const url = new URL('tool-page.html', location.href);
            url.searchParams.set('toolId', tab.toolId); url.searchParams.set('instanceId', tab.instanceId);
            frame.src = url.href;
            let loadController = null;
            frame.addEventListener('load', () => {
                loadController?.abort();
                loadController = new AbortController();
                const frameSignal = loadController.signal;
                frame.contentDocument?.addEventListener('pointerdown', () => setPanelOpen(false, false), { signal: frameSignal });
                frame.contentDocument?.addEventListener('keydown', dismissOnEscape, { signal: frameSignal });
            }, { signal });
            const loading = createToolLoading({ toolId: tool.id, name: tool.name, icon: tool.icon, retry: () => {
                entry.ready = false; frame.inert = true; frame.src = url.href;
                if (entry.instanceId === currentId) container.setAttribute('aria-busy', 'true');
            } });
            entry = {
                frame, loading, ready: false, toolId: tab.toolId, instanceId: tab.instanceId, suspended: true,
                cleanupLoadListeners: () => { loadController?.abort(); loadController = null; }
            };
            frames.set(tab.instanceId, entry); container.append(frame, loading.element);
        }
        const sameInstance = currentId === tab.instanceId;
        entry.lastUsed = ++visit;
        currentId = tab.instanceId;
        toolbarTitle.textContent = `${tool.name} · 页面设置`;
        toggle.hidden = false;
        if (!sameInstance || !shortcut.childElementCount) {
            shortcutDisposer?.(); shortcutDisposer = null;
            shortcut.replaceChildren();
            if (tool.surface !== 'internal') shortcutDisposer = mountShortcutBinding(shortcut, {
                label: tool.name, icon: tool.icon, compact: true, target: { kind: 'tool', toolId: tool.id }
            });
            shortcut.hidden = tool.surface === 'internal';
        }
        container.classList.add('view--active'); contentArea.classList.add('content-area--tool-page');
        for (const other of frames.values()) {
            if (other === entry) continue;
            lifecycle(other, true);
            other.frame.hidden = true;
            other.loading.element.hidden = true;
        }
        // Restore scroll only after the host and the sole active frame have layout.
        entry.frame.hidden = false;
        entry.loading.element.hidden = entry.ready;
        entry.loading.element.dataset.paused = String(powerSuspended);
        container.setAttribute('aria-busy', String(!entry.ready));
        lifecycle(entry, powerSuspended);
        trimFrames();
    }
    async function trimFrames() {
        if (trimming || frames.size <= retainedFrames) return;
        trimming = true;
        try {
            const oldest = [...frames.values()].sort((a, b) => a.lastUsed - b.lastUsed);
            for (const entry of oldest) {
                if (frames.size <= retainedFrames) break;
                const runtime = entry.frame.contentWindow?.__DTKIT_TOOL_PAGE__;
                if (entry.instanceId === currentId || !entry.ready || !runtime?.snapshot().canRelease) continue;
                await runtime.flush();
                if (entry.instanceId === currentId || frames.get(entry.instanceId) !== entry) continue;
                const snapshot = runtime.snapshot();
                if (!snapshot.canRelease) continue;
                const hadSnapshot = snapshots.has(entry.instanceId);
                const previousSnapshot = snapshots.get(entry.instanceId);
                snapshots.set(entry.instanceId, snapshot);
                try {
                    // Persist synchronously before destroying this DOM. Quota/write failure rolls back snapshot.
                    writeJournal();
                } catch (error) {
                    if (hadSnapshot) snapshots.set(entry.instanceId, previousSnapshot);
                    else snapshots.delete(entry.instanceId);
                    throw error;
                }
                frames.delete(entry.instanceId);
                entry.cleanupLoadListeners?.();
                const disposing = runtime.dispose();
                entry.frame.remove(); entry.loading.dispose();
                await disposing;
            }
        } catch (error) { console.warn('旧页面暂未释放，内容仍保留', error); }
        finally { trimming = false; }
    }
    async function remove(id, { skipPersist = false } = {}) {
        const entry = frames.get(id); if (!entry) return;
        frames.delete(id); snapshots.delete(id); entry.frame.hidden = true;
        entry.cleanupLoadListeners?.();
        try { await entry.frame.contentWindow?.__DTKIT_TOOL_PAGE__?.dispose(); }
        finally {
            entry.frame.remove();
            entry.loading.dispose();
            if (!skipPersist) persist().catch(error => console.error('工具页面记录保存失败', error));
        }
    }
    async function prepareCloseTab(tabId) {
        const tab = appState.tabs.find(item => item.id === tabId);
        const ids = new Set((tab?.history || []).map(item => item.instanceId));
        if (tab?.instanceId) ids.add(tab.instanceId);
        try {
            for (const id of ids) await frames.get(id)?.frame.contentWindow?.__DTKIT_TOOL_PAGE__?.flush();
            return true;
        } catch (error) {
            showToast(`页面保存失败，已保留编辑内容：${formatIpcError(error)}`, 'error'); return false;
        }
    }
    function prune(excludeTabId = null) {
        const referenced = new Set();
        for (const tab of appState.tabs) {
            if (tab.id === excludeTabId) continue;
            for (const item of tab.history) if (validId(item.instanceId) && getTool(item.toolId)?.enabled !== false) referenced.add(item.instanceId);
            if (validId(tab.instanceId) && getTool(tab.toolId)?.enabled !== false) referenced.add(tab.instanceId);
        }
        const removals = [];
        for (const id of [...frames.keys()]) {
            if (!referenced.has(id)) removals.push(remove(id, { skipPersist: true }));
        }
        let snapshotPruned = false;
        for (const id of [...snapshots.keys()]) {
            if (!referenced.has(id)) {
                snapshots.delete(id);
                snapshotPruned = true;
            }
        }
        if (removals.length) {
            Promise.allSettled(removals).then(() => persist().catch(error => console.error('工具页面记录保存失败', error)));
        } else if (snapshotPruned) {
            persist().catch(error => console.error('工具页面记录保存失败', error));
        }
    }
    async function persist({ prepareSleep = false } = {}) {
        let canRelease = true;
        for (const [id, entry] of frames) {
            const runtime = entry.frame.contentWindow?.__DTKIT_TOOL_PAGE__;
            if (!entry.ready || !runtime?.ready) { canRelease = false; continue; }
            const value = prepareSleep ? await runtime.flush() : runtime.snapshot();
            snapshots.set(id, value); if (!value.canRelease) canRelease = false;
        }
        writeJournal();
        return canRelease;
    }
    function writeJournal() {
        const journal = JSON.stringify({ version: 1, tabs: appState.tabs, activeTabId: appState.activeTabId, pages: [...snapshots.values()] });
        if (journal.length > MAX_JOURNAL_BYTES) throw new Error('页面草稿超过本机保存上限，已保留休眠界面');
        localStorage.setItem(WORKSPACE_KEY, journal);
    }
    const receive = event => {
        if (event.origin !== location.origin || !['dtkit-tool-page-ready', 'dtkit-tool-page-stage', 'dtkit-tool-page-failed'].includes(event.data?.type)) return;
        const entry = frames.get(event.data.instanceId);
        if (!entry || event.source !== entry.frame.contentWindow) return;
        if (event.data.type === 'dtkit-tool-page-stage') { entry.loading.stage(event.data.stage); return; }
        if (event.data.type === 'dtkit-tool-page-failed') { entry.loading.fail(event.data.message); if (entry.instanceId === currentId) container.setAttribute('aria-busy', 'false'); return; }
        entry.ready = true; entry.frame.inert = false; entry.loading.finish();
        if (entry.instanceId === currentId) container.setAttribute('aria-busy', 'false');
        lifecycle(entry, entry.suspended);
        if (entry.instanceId === currentId) renderToolSection();
        trimFrames();
    };
    window.addEventListener('message', receive, { signal });
    window.addEventListener('dtkit:power-state', event => {
        powerSuspended = Boolean(event.detail?.suspended);
        for (const entry of frames.values()) { lifecycle(entry, entry.instanceId !== currentId || powerSuspended); entry.loading.element.dataset.paused = String(powerSuspended); }
    }, { signal });
    window.addEventListener('dtkit:alarm-sync-status', event => {
        for (const entry of frames.values()) entry.frame.contentWindow?.postMessage({
            type: 'dtkit-tool-page-event', name: 'dtkit:alarm-sync-status', detail: event.detail, instanceId: entry.instanceId
        }, location.origin);
    }, { signal });
    window.addEventListener('pagehide', () => { persist().catch(error => console.error('工具页面保存失败', error)); }, { signal });
    function dispose() {
        hostController.abort();
        shortcutDisposer?.(); shortcutDisposer = null;
        for (const entry of frames.values()) {
            entry.cleanupLoadListeners?.();
            entry.frame.contentWindow?.__DTKIT_TOOL_PAGE__?.dispose?.();
            entry.frame.remove();
            entry.loading.dispose();
        }
        frames.clear();
        toggle.remove();
        toolbar.remove();
    }
    const host = { show, hide, prune, persist, prepareCloseTab, dispose, restore(pages) { snapshots = pages || new Map(); }, snapshotFor: id => snapshots.get(id) };
    window.__DTKIT_TOOL_WORKSPACE__ = host;
    return host;
}
