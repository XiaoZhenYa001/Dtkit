import { clamp } from './core.js';
import { getFramePadding, hasActiveFrame } from './renderer.js';

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function visibleRect(view) {
    return view.mode === 'crop'
        ? { x: 0, y: 0, width: view.image.width, height: view.image.height }
        : view.doc.crop;
}

export function framePad(view) {
    if (view.mode === 'crop' || !hasActiveFrame(view.doc)) return 0;
    return getFramePadding(view.doc);
}

export function canvasDimensions(view) {
    const crop = visibleRect(view);
    const pad = framePad(view);
    return {
        crop,
        pad,
        width: crop.width + pad * 2,
        height: crop.height + pad * 2,
    };
}

export function canvasPoint(view, event) {
    const rect = view.el.captureOverlay.getBoundingClientRect();
    const { crop, pad } = canvasDimensions(view);
    const x = (event.clientX - rect.left) / view.zoom - pad + crop.x;
    const y = (event.clientY - rect.top) / view.zoom - pad + crop.y;
    return {
        x: clamp(x, crop.x, crop.x + crop.width),
        y: clamp(y, crop.y, crop.y + crop.height),
    };
}

export function applyZoom(view, { alive, onOverlay, onPositionText }) {
    if (!alive(view) || !view.image) return;
    const { width, height } = canvasDimensions(view);
    const viewport = view.el.captureViewport;
    viewport.style.width = `${width * view.zoom}px`;
    viewport.style.height = `${height * view.zoom}px`;
    view.el.captureZoomValue.textContent = `${Math.round(view.zoom * 100)}%`;
    onOverlay(view);
    if (view.textEdit) onPositionText(view);
}

export function fitZoom(view, animate = false, callbacks = {}) {
    if (!view.image) return;
    cancelAnimationFrame(view.zoomFrame);
    view.zoomFrame = 0;
    view.zoomMode = 'fit';
    const stage = view.el.captureStage;
    const { width, height } = canvasDimensions(view);
    const availW = Math.max(80, stage.clientWidth - 96);
    const availH = Math.max(80, stage.clientHeight - 96);
    const target = clamp(Math.min(1, availW / width, availH / height), 0.05, 4);
    if (animate) {
        changeZoom(view, target, null, callbacks);
        view.zoomMode = 'fit';
        return;
    }
    view.zoom = target;
    applyZoom(view, callbacks);
}

export function changeZoom(view, target, anchor, callbacks = {}) {
    if (!view.image || view.captureBusy) return;
    cancelAnimationFrame(view.zoomFrame);
    view.zoomFrame = 0;
    view.zoomMode = 'manual';
    const stage = view.el.captureStage;
    const rect = stage.getBoundingClientRect();
    const anchorX = anchor?.clientX ?? rect.left + stage.clientWidth / 2;
    const anchorY = anchor?.clientY ?? rect.top + stage.clientHeight / 2;
    const before = view.el.captureViewport.getBoundingClientRect();
    const imageX = (anchorX - before.left) / view.zoom;
    const imageY = (anchorY - before.top) / view.zoom;
    const from = view.zoom;
    const to = clamp(target, 0.05, 4);
    const start = performance.now();

    const tick = now => {
        if (!callbacks.alive(view)) return;
        const t = reducedMotion() || anchor ? 1 : Math.min(1, (now - start) / 160);
        view.zoom = from + (to - from) * (1 - Math.pow(1 - t, 3));
        applyZoom(view, callbacks);
        const after = view.el.captureViewport.getBoundingClientRect();
        stage.scrollLeft += after.left + imageX * view.zoom - anchorX;
        stage.scrollTop += after.top + imageY * view.zoom - anchorY;
        view.zoomFrame = t < 1 ? requestAnimationFrame(tick) : 0;
    };
    tick(start);
}

export function toggleZoomActualOrFit(view, callbacks = {}) {
    if (!view.image || view.captureBusy) return;
    if (Math.abs(view.zoom - 1) < 0.03) {
        fitZoom(view, true, callbacks);
    } else {
        changeZoom(view, 1, null, callbacks);
    }
}

export function beginPan(view, event) {
    if (!view.image || !(view.spacePressed || event.ctrlKey || event.button === 1)) return;
    if (event.target.closest('textarea,button,input,select')) return;
    event.preventDefault();
    event.stopPropagation();
    const stage = view.el.captureStage;
    view.pan = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        left: stage.scrollLeft,
        top: stage.scrollTop,
    };
    stage.setPointerCapture(event.pointerId);
    stage.dataset.panning = 'true';
}

export function movePan(view, event) {
    if (!view.pan || event.pointerId !== view.pan.id) return;
    const stage = view.el.captureStage;
    stage.scrollLeft = view.pan.left - event.clientX + view.pan.x;
    stage.scrollTop = view.pan.top - event.clientY + view.pan.y;
}

export function endPan(view) {
    view.pan = null;
    view.el.captureStage.dataset.panning = 'false';
}

export function updateBrushCursor(view, event) {
    const cursor = view.el.captureBrushCursor;
    const visible = view.mode === 'pen' && !view.pan && !view.spacePressed;
    cursor.hidden = !visible;
    if (!visible) return;
    const point = canvasPoint(view, event);
    const { crop, pad } = canvasDimensions(view);
    const diameter = Math.max(4, view.size * view.zoom);
    cursor.style.width = `${diameter}px`;
    cursor.style.height = `${diameter}px`;
    const cx = (point.x - crop.x + pad) * view.zoom - diameter / 2;
    const cy = (point.y - crop.y + pad) * view.zoom - diameter / 2;
    cursor.style.transform = `translate3d(${cx}px, ${cy}px, 0)`;
}
