import { describeShortcutTarget, mountShortcutBinding } from '../../core/shortcutBindingControl.js';
import { toolManifests } from '../../tools/index.js';

let dispose = null;

function buildToolNameMap() {
    const map = Object.create(null);
    for (const tool of toolManifests) {
        if (tool?.id && tool?.name) map[tool.id] = tool.name;
    }
    return map;
}

function keyCaps(accelerator) {
    const keys = String(accelerator || '')
        .replace(/Control/gi, 'Ctrl')
        .replace(/Super/gi, 'Win')
        .replace(/ArrowUp/g, '↑')
        .replace(/ArrowDown/g, '↓')
        .replace(/ArrowLeft/g, '←')
        .replace(/ArrowRight/g, '→')
        .split('+')
        .filter(Boolean);
    const wrap = document.createElement('span');
    wrap.className = 'shortcut-overview-keys';
    for (const key of keys) {
        const kbd = document.createElement('kbd');
        kbd.textContent = key;
        wrap.append(kbd);
    }
    return wrap;
}

function renderOverview(container, bindings, toolNames, callbacks) {
    if (!container) return;
    const list = Array.isArray(bindings) ? bindings : [];
    const header = document.createElement('div');
    header.className = 'shortcut-overview-header';
    const title = document.createElement('div');
    title.className = 'shortcut-overview-title';
    const icon = document.createElement('i');
    icon.className = 'ri-keyboard-box-line';
    const label = document.createElement('span');
    label.textContent = '生效热键总览';
    title.append(icon, label);

    const activeCount = list.filter(item => item.registered !== false).length;
    const conflictCount = list.length - activeCount;
    const summary = document.createElement('span');
    summary.className = `shortcut-overview-summary${conflictCount ? ' has-conflict' : ''}`;
    summary.textContent = list.length
        ? (conflictCount ? `${activeCount} 个已生效 · ${conflictCount} 个冲突` : `共 ${activeCount} 个热键已生效`)
        : '暂未绑定全局热键';
    header.append(title, summary);

    if (!list.length) {
        const empty = document.createElement('div');
        empty.className = 'shortcut-overview-empty';
        empty.textContent = '在上方或任意工具顶部「页面设置」面板录制热键后，将在此集中展示生效状态与冲突排查。';
        container.replaceChildren(header, empty);
        return;
    }

    const itemsWrap = document.createElement('div');
    itemsWrap.className = 'shortcut-overview-list';
    for (const item of list) {
        const row = document.createElement('div');
        row.className = 'shortcut-overview-item';
        const unavailable = item.registered === false;
        row.dataset.status = unavailable ? 'unregistered' : 'ready';

        const nameCol = document.createElement('div');
        nameCol.className = 'shortcut-overview-target';
        const strong = document.createElement('strong');
        strong.textContent = describeShortcutTarget(item.target, toolNames);
        nameCol.append(strong);
        if (unavailable && item.registrationError) {
            const err = document.createElement('small');
            err.textContent = item.registrationError;
            nameCol.append(err);
        }

        const pill = document.createElement('span');
        pill.className = `shortcut-overview-pill ${unavailable ? 'is-conflict' : 'is-ok'}`;
        pill.textContent = unavailable ? '系统占用' : '已激活';

        const actions = document.createElement('div');
        actions.className = 'shortcut-overview-actions';
        if (unavailable && callbacks.onRetry) {
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.className = 'shortcut-overview-btn';
            retry.title = '重新尝试注册该热键';
            retry.textContent = '重试';
            retry.addEventListener('click', () => callbacks.onRetry(item));
            actions.append(retry);
        }
        if (callbacks.onClear) {
            const clear = document.createElement('button');
            clear.type = 'button';
            clear.className = 'shortcut-overview-btn is-danger';
            clear.title = '清除该绑定';
            clear.textContent = '清除';
            clear.addEventListener('click', () => callbacks.onClear(item));
            actions.append(clear);
        }

        row.append(nameCol, keyCaps(item.accelerator), pill, actions);
        itemsWrap.append(row);
    }
    container.replaceChildren(header, itemsWrap);
}

class ShortcutManager {
    init() {
        const container = document.getElementById('shortcutBindings');
        if (!container || dispose) return;
        const toolNames = buildToolNameMap();
        const actionContainer = document.getElementById('shortcutActionBindings');
        const overviewContainer = document.getElementById('shortcutOverview');
        const controller = new AbortController();
        const { signal } = controller;

        const palette = document.createElement('div');
        const space = document.createElement('div');
        container.replaceChildren(palette, space);

        const disposePalette = mountShortcutBinding(palette, {
            label: '万能命令面板',
            icon: 'ri-terminal-box-line',
            compact: false,
            toolNames,
            target: { kind: 'palette' },
        });
        const disposeSpace = mountShortcutBinding(space, {
            label: '桌面空间',
            icon: 'ri-layout-grid-line',
            compact: false,
            hint: '独立呼出或收起横向玻璃文件面板',
            toolNames,
            target: { kind: 'desktopSpace' },
        });

        const extraDisposers = [];
        if (actionContainer) {
            const regionEl = document.createElement('div');
            const longEl = document.createElement('div');
            actionContainer.replaceChildren(regionEl, longEl);
            extraDisposers.push(
                mountShortcutBinding(regionEl, {
                    label: '区域截图',
                    icon: 'ri-focus-3-line',
                    compact: false,
                    hint: '直接进入屏幕选区截图、标注与贴图',
                    toolNames,
                    target: { kind: 'action', actionId: 'screenshot-region' },
                }),
                mountShortcutBinding(longEl, {
                    label: '长截图',
                    icon: 'ri-layout-row-line',
                    compact: false,
                    hint: '一键开启长截图滚动拼接流程',
                    toolNames,
                    target: { kind: 'action', actionId: 'screenshot-long' },
                }),
            );
        }

        const invoke = window.__TAURI__?.core?.invoke;
        const notifyOverview = bindings => {
            if (!signal.aborted) {
                renderOverview(overviewContainer, bindings, toolNames, overviewCallbacks);
            }
        };
        const refreshOverview = async () => {
            if (!invoke) {
                notifyOverview([]);
                return;
            }
            try {
                const list = await invoke('get_shortcut_bindings');
                notifyOverview(list);
            } catch {
                notifyOverview([]);
            }
        };
        const overviewCallbacks = {
            onRetry: async item => {
                if (!invoke) return;
                try {
                    const updated = await invoke('upsert_shortcut_binding', {
                        binding: { accelerator: item.accelerator, target: item.target, enabled: true },
                    });
                    notifyOverview(updated);
                    window.dispatchEvent(new CustomEvent('dtkit:shortcut-bindings-changed', { detail: { bindings: updated } }));
                } catch (error) {
                    window.showToast?.(`重试失败：${error}`, 'error');
                }
            },
            onClear: async item => {
                if (!invoke) return;
                try {
                    const updated = await invoke('remove_shortcut_binding', { target: item.target });
                    notifyOverview(updated);
                    window.dispatchEvent(new CustomEvent('dtkit:shortcut-bindings-changed', { detail: { bindings: updated } }));
                } catch (error) {
                    window.showToast?.(`清除失败：${error}`, 'error');
                }
            },
        };

        window.addEventListener('dtkit:shortcut-bindings-changed', event => {
            if (Array.isArray(event.detail?.bindings)) notifyOverview(event.detail.bindings);
            else void refreshOverview();
        }, { signal });

        let unlistenNative = null;
        const listen = window.__TAURI__?.event?.listen;
        if (typeof listen === 'function') {
            Promise.resolve(listen('shortcut-bindings-changed', event => notifyOverview(event.payload)))
                .then(unlisten => {
                    if (signal.aborted) unlisten?.();
                    else unlistenNative = unlisten;
                })
                .catch(() => {});
        }
        void refreshOverview();

        dispose = () => {
            controller.abort();
            unlistenNative?.();
            disposePalette();
            disposeSpace();
            for (const fn of extraDisposers) fn();
        };
        window.addEventListener('pagehide', () => this.destroy(), { once: true });
        const status = document.getElementById('shortcutStatus');
        if (status) status.textContent = '桌面空间启用后首次绑定 Ctrl + Alt + D。各工具的专属快捷键位于页面设置面板。';
    }

    destroy() {
        dispose?.();
        dispose = null;
    }
}

export const shortcutManager = new ShortcutManager();
