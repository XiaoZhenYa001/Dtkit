const invoke = (cmd, args = {}) => window.__TAURI__?.core?.invoke?.(cmd, args);
const currentWindow = window.__TAURI__?.window?.getCurrentWindow?.();

const shell = document.getElementById('pinShell');
const dragSurface = document.getElementById('pinDragSurface');
const imageEl = document.getElementById('pinImage');
const osdEl = document.getElementById('pinOsd');
const topBtn = document.getElementById('pinTopBtn');
const resetBtn = document.getElementById('pinResetBtn');
const scaleText = document.getElementById('pinScaleText');
const opacityInput = document.getElementById('pinOpacity');
const opacityText = document.getElementById('pinOpacityText');
const copyBtn = document.getElementById('pinCopyBtn');
const saveBtn = document.getElementById('pinSaveBtn');
const closeBtn = document.getElementById('pinCloseBtn');
const contextMenu = document.getElementById('pinContextMenu');

const controller = new AbortController();
const { signal } = controller;

const MIN_SCALE = 0.25;
const MAX_SCALE = 3.0;

let payload = null;
let alwaysOnTop = true;
let opacity = 1.0;
let zoomScale = 1.0;
let osdTimer = null;
let sizeDebounce = null;
let unlistenResized = null;
let closing = false;
let lastDownAt = 0;
let lastDownX = 0;
let lastDownY = 0;
let dragCandidate = null;

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function showOsd(message) {
    if (!osdEl) return;
    osdEl.textContent = message;
    osdEl.hidden = false;
    if (osdTimer) clearTimeout(osdTimer);
    osdTimer = setTimeout(() => {
        osdTimer = null;
        if (osdEl) osdEl.hidden = true;
    }, 1000);
}

function hideContextMenu() {
    if (contextMenu) contextMenu.hidden = true;
}

function syncPinStateUi() {
    if (topBtn) {
        topBtn.classList.toggle('is-active', alwaysOnTop);
        topBtn.setAttribute('aria-pressed', String(alwaysOnTop));
        topBtn.title = alwaysOnTop ? '已置顶 · 点击取消置顶 (T)' : '未置顶 · 点击恢复置顶 (T)';
    }
    const pct = Math.round(opacity * 100);
    if (opacityInput) opacityInput.value = String(pct);
    if (opacityText) opacityText.textContent = `${pct}%`;
    shell?.style.setProperty('--pin-opacity', String(opacity));
    if (scaleText) scaleText.textContent = `${Math.round(zoomScale * 100)}%`;
}

async function applyOpacity(nextOpacity, announce = true) {
    const clamped = clamp(Math.round(nextOpacity * 20) / 20, 0.25, 1.0);
    opacity = clamped;
    syncPinStateUi();
    if (announce) showOsd(`透明度 ${Math.round(clamped * 100)}%`);
    try {
        const persisted = await invoke('set_screenshot_pin_opacity', { opacity: clamped });
        opacity = Number(persisted) || clamped;
        syncPinStateUi();
    } catch {
        // Keep responsive visual state even if IPC fails
    }
}

async function toggleAlwaysOnTop() {
    const target = !alwaysOnTop;
    try {
        alwaysOnTop = Boolean(await invoke('set_screenshot_pin_always_on_top', { alwaysOnTop: target }));
        syncPinStateUi();
        showOsd(alwaysOnTop ? '已置顶' : '已取消置顶');
    } catch (error) {
        showOsd(String(error || '置顶切换失败'));
    }
}

async function applyZoomScale(nextScale, announce = true) {
    if (!payload) return;
    zoomScale = clamp(nextScale, MIN_SCALE, MAX_SCALE);
    const width = Math.round(payload.initialWidth * zoomScale);
    const height = Math.round(payload.initialHeight * zoomScale);
    syncPinStateUi();
    if (announce) showOsd(`${Math.round(zoomScale * 100)}%`);
    if (sizeDebounce) clearTimeout(sizeDebounce);
    sizeDebounce = setTimeout(() => {
        sizeDebounce = null;
        invoke('set_screenshot_pin_size', { width, height }).catch(() => {});
    }, 16);
}

async function copyImage() {
    if (!payload) return;
    try {
        await invoke('copy_screenshot_to_clipboard', { dataUrl: payload.dataUrl });
        showOsd('已复制到剪贴板');
    } catch (error) {
        showOsd(`复制失败：${error?.message || error}`);
    }
}

async function saveImage() {
    if (!payload) return;
    try {
        const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
        const filename = `DtKit-贴图-${stamp}.png`;
        await invoke('save_annotated_screenshot', { filename, dataUrl: payload.dataUrl });
        showOsd('已保存到图片目录');
    } catch (error) {
        showOsd(`保存失败：${error?.message || error}`);
    }
}

async function closePin() {
    if (closing) return;
    closing = true;
    try {
        await invoke('close_screenshot_pin');
    } catch {
        try {
            await currentWindow?.close?.();
        } catch {
            closing = false;
        }
    }
}

function showContextMenuAt(x, y) {
    if (!contextMenu) return;
    contextMenu.hidden = false;
    const rect = contextMenu.getBoundingClientRect();
    const left = clamp(x, 6, Math.max(6, window.innerWidth - rect.width - 6));
    const top = clamp(y, 6, Math.max(6, window.innerHeight - rect.height - 6));
    contextMenu.style.left = `${left}px`;
    contextMenu.style.top = `${top}px`;
}

async function init() {
    try {
        payload = await invoke('get_screenshot_pin_data');
        alwaysOnTop = Boolean(payload.alwaysOnTop);
        opacity = clamp(Number(payload.opacity) || 1.0, 0.25, 1.0);
        if (payload.title) document.title = payload.title;
        imageEl.src = payload.dataUrl;
        syncPinStateUi();
    } catch (error) {
        showOsd(`加载失败：${error?.message || error}`);
    }
}

dragSurface?.addEventListener('pointerdown', event => {
    hideContextMenu();
    if (event.button !== 0) return;
    const now = performance.now();
    if (now - lastDownAt <= 360 && Math.hypot(event.screenX - lastDownX, event.screenY - lastDownY) <= 8) {
        lastDownAt = 0;
        dragCandidate = null;
        event.preventDefault();
        void closePin();
        return;
    }
    lastDownAt = now;
    lastDownX = event.screenX;
    lastDownY = event.screenY;
    dragCandidate = { pointerId: event.pointerId, startX: event.screenX, startY: event.screenY };
    try { dragSurface.setPointerCapture?.(event.pointerId); } catch {}
}, { signal });

dragSurface?.addEventListener('pointermove', event => {
    if (!dragCandidate || event.pointerId !== dragCandidate.pointerId) return;
    if (Math.hypot(event.screenX - dragCandidate.startX, event.screenY - dragCandidate.startY) >= 4) {
        dragCandidate = null;
        lastDownAt = 0;
        try { dragSurface.releasePointerCapture?.(event.pointerId); } catch {}
        shell?.setAttribute('data-dragging', 'true');
        currentWindow?.startDragging?.().catch(() => {}).finally(() => {
            shell?.setAttribute('data-dragging', 'false');
        });
    }
}, { signal });

for (const name of ['pointerup', 'pointercancel']) {
    dragSurface?.addEventListener(name, event => {
        if (!dragCandidate || event.pointerId !== dragCandidate.pointerId) return;
        try { dragSurface.releasePointerCapture?.(event.pointerId); } catch {}
        dragCandidate = null;
    }, { signal });
}

dragSurface?.addEventListener('dblclick', () => {
    lastDownAt = 0;
    dragCandidate = null;
    void closePin();
}, { signal });

shell?.addEventListener('wheel', event => {
    if (!payload) return;
    event.preventDefault();
    if (event.altKey) {
        const step = event.deltaY < 0 ? 0.05 : -0.05;
        applyOpacity(opacity + step);
        return;
    }
    const factor = event.deltaY < 0 ? 1.1 : 1 / 1.1;
    applyZoomScale(zoomScale * factor);
}, { passive: false, signal });

shell?.addEventListener('contextmenu', event => {
    event.preventDefault();
    showContextMenuAt(event.clientX, event.clientY);
}, { signal });

contextMenu?.addEventListener('click', event => {
    const button = event.target.closest('button[data-pin-action]');
    if (!button) return;
    const action = button.dataset.pinAction;
    hideContextMenu();
    if (action === 'toggle-top') toggleAlwaysOnTop();
    else if (action === 'reset-size') applyZoomScale(1.0);
    else if (action === 'opacity-100') applyOpacity(1.0);
    else if (action === 'opacity-75') applyOpacity(0.75);
    else if (action === 'opacity-50') applyOpacity(0.5);
    else if (action === 'copy') copyImage();
    else if (action === 'save') saveImage();
    else if (action === 'close') closePin();
}, { signal });

topBtn?.addEventListener('click', () => toggleAlwaysOnTop(), { signal });
resetBtn?.addEventListener('click', () => applyZoomScale(1.0), { signal });
opacityInput?.addEventListener('input', () => {
    applyOpacity(Number(opacityInput.value) / 100, false);
}, { signal });
copyBtn?.addEventListener('click', () => copyImage(), { signal });
saveBtn?.addEventListener('click', () => saveImage(), { signal });
closeBtn?.addEventListener('click', () => closePin(), { signal });

document.addEventListener('pointerdown', event => {
    if (contextMenu && !contextMenu.hidden && !event.target.closest('#pinContextMenu')) {
        hideContextMenu();
    }
}, { capture: true, signal });

document.addEventListener('keydown', event => {
    const key = event.key.toLowerCase();
    if (event.key === 'Escape') {
        if (contextMenu && !contextMenu.hidden) {
            hideContextMenu();
            return;
        }
        closePin();
    } else if ((event.ctrlKey || event.metaKey) && key === 'c') {
        event.preventDefault();
        copyImage();
    } else if ((event.ctrlKey || event.metaKey) && key === 's') {
        event.preventDefault();
        saveImage();
    } else if (!event.ctrlKey && !event.metaKey && !event.altKey) {
        if (key === 't') {
            event.preventDefault();
            toggleAlwaysOnTop();
        } else if (key === '0') {
            event.preventDefault();
            applyZoomScale(1.0);
        } else if (event.key === '[') {
            event.preventDefault();
            applyOpacity(opacity - 0.1);
        } else if (event.key === ']') {
            event.preventDefault();
            applyOpacity(opacity + 0.1);
        }
    }
}, { signal });

currentWindow?.onResized?.(({ payload: physical }) => {
    if (!payload || !physical?.width) return;
    const sf = window.devicePixelRatio || 1;
    const logicalW = physical.width / sf;
    zoomScale = clamp(logicalW / payload.initialWidth, MIN_SCALE, MAX_SCALE);
    if (scaleText) scaleText.textContent = `${Math.round(zoomScale * 100)}%`;
})?.then(unlisten => {
    unlistenResized = unlisten;
}).catch(() => {});

window.addEventListener('pagehide', () => {
    controller.abort();
    if (osdTimer) clearTimeout(osdTimer);
    if (sizeDebounce) clearTimeout(sizeDebounce);
    if (typeof unlistenResized === 'function') unlistenResized();
}, { once: true });

init();
