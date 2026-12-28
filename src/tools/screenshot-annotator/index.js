import '../../css/tools/screenshot-annotator.css';
import { mountSegmentedControl } from '../../core/toolMotion.js';
import { registerTool } from '../toolRegistry.js';
import { template } from './template.js';
import {
    clamp, normalizeRect, objectBounds, hitTestObject, translateObject, resizeObject,
    sanitizeDocument, sanitizeFrame, sanitizeWatermark, History, nextStepNumber, createId, hitTestHandle,
    selectionHandles, constrainPoint, LIMITS,
} from './core.js';
import {
    drawObject, drawSelection, drawHoverOutline, drawSpotlights, drawBackdrop, drawWatermark,
    roundedRectPath, renderDocument, hasActiveFrame, TEXT_FONT_FAMILY,
} from './renderer.js';
import { storeImage, readImage, listRecentImages } from './assets.js';
import {
    visibleRect, canvasDimensions, canvasPoint, applyZoom, fitZoom, changeZoom,
    toggleZoomActualOrFit, beginPan as startStagePan, movePan, endPan, updateBrushCursor,
} from './viewport.js';
import {
    MAX_PIXELS, decodeImage, createThumbnail, decodePngDataUrlToFile, canvasToBlob,
    canvasToDataUrlAsync, downloadBlob, exportFormatSpec,
    revealSavedFile, transformImageFile, transformDocumentGeometry,
} from './io.js';

const invoke = (command, args = {}) => window.__TAURI__?.core?.invoke?.(command, args);
const isQuickHost = () => location.pathname.toLowerCase().endsWith('/quick.html');
const MODES = new Set([
    'select', 'pen', 'highlight', 'rect', 'ellipse', 'line', 'arrow',
    'text', 'step', 'mosaic', 'blur', 'redact', 'spotlight', 'crop',
]);
const KEYS = {
    v: 'select', p: 'pen', h: 'highlight', r: 'rect', e: 'ellipse', l: 'line',
    a: 'arrow', t: 'text', n: 'step', m: 'mosaic', u: 'blur', b: 'redact', k: 'spotlight', c: 'crop',
};
const RESIZE_CURSORS = {
    nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize',
    n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize',
};
const BEAUTIFIER_DEFAULT_KEY = 'dtkit:screenshot-beautifier-default:v1';
const BEAUTIFIER_PRESETS = Object.freeze({
    clean: { cornerRadius: 0, frame: { padding: 0, backdrop: 'none', shadow: false } },
    card: { cornerRadius: 14, frame: { padding: 32, backdrop: 'paper', shadow: true } },
    'sunset-pro': { cornerRadius: 16, frame: { padding: 40, backdrop: 'sunset', shadow: true } },
    'dark-showcase': { cornerRadius: 16, frame: { padding: 40, backdrop: 'obsidian', shadow: true } },
    'minimal-paper': { cornerRadius: 12, frame: { padding: 28, backdrop: 'ocean', shadow: true } },
});

function loadDefaultBeautifier() {
    try {
        const raw = localStorage.getItem(BEAUTIFIER_DEFAULT_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return null;
        return {
            cornerRadius: clamp(parsed.cornerRadius ?? 0, 0, 64),
            frame: sanitizeFrame(parsed.frame),
            watermark: sanitizeWatermark(parsed.watermark),
        };
    } catch {
        return null;
    }
}

function saveDefaultBeautifier(doc) {
    try {
        const payload = {
            cornerRadius: doc.cornerRadius || 0,
            frame: doc.frame || null,
            watermark: doc.watermark || null,
        };
        localStorage.setItem(BEAUTIFIER_DEFAULT_KEY, JSON.stringify(payload));
        return true;
    } catch {
        return false;
    }
}

function clearDefaultBeautifier() {
    try {
        localStorage.removeItem(BEAUTIFIER_DEFAULT_KEY);
    } catch {
        // Ignore storage restrictions
    }
}

let currentView;
const alive = view => currentView === view && !view.controller.signal.aborted;
const clone = value => structuredClone(value);

function cacheNodes(root) {
    const map = Object.create(null);
    root.querySelectorAll('[id]').forEach(el => { map[el.id] = el; });
    return map;
}

function viewportCallbacks(view) {
    return {
        alive,
        onOverlay: renderOverlay,
        onPositionText: positionText,
    };
}

function status(view, text, tone = 'neutral', { revealPath = null } = {}) {
    if (!alive(view)) return;
    const output = view.el.captureStatus;
    output.textContent = text;
    output.dataset.tone = tone;
    view.lastSavedPath = revealPath;
    if (view.el.captureRevealFile) {
        view.el.captureRevealFile.hidden = !revealPath;
    }
}

function sizeReadoutMeta(view) {
    const selected = view.mode === 'select'
        ? view.doc.objects.find(object => object.id === view.selectedId)
        : null;
    const kind = selected?.type || view.mode;
    if (kind === 'text') return { label: '字号', value: `${Math.max(16, view.size * 4)} px` };
    if (kind === 'mosaic') return { label: '块距', value: `${clamp(Math.max(8, view.size * 3), 4, 96)} px` };
    if (kind === 'blur') return { label: '模糊', value: `${Math.round(clamp(Math.max(6, view.size * 1.8), 2, 36))} px` };
    return { label: '粗细', value: `${view.size} px` };
}

function syncStyleControls(view) {
    const { label, value } = sizeReadoutMeta(view);
    if (view.el.captureSizeLabel) view.el.captureSizeLabel.textContent = label;
    view.el.captureSizeValue.textContent = value;
    view.el.captureColor.value = view.color;
    view.el.captureSize.value = String(view.size);
    view.root.querySelectorAll('[data-capture-color]').forEach(button => {
        const selected = button.dataset.captureColor.toLowerCase() === view.color.toLowerCase();
        button.classList.toggle('is-active', selected);
        button.setAttribute('aria-pressed', String(selected));
    });
    view.root.querySelectorAll('[data-shape-style]').forEach(button => {
        const selected = button.dataset.shapeStyle === view.fill;
        button.classList.toggle('is-active', selected);
        button.setAttribute('aria-pressed', String(selected));
    });
    view.root.querySelectorAll('[data-stroke-dash]').forEach(button => {
        const selected = (button.dataset.strokeDash === 'dashed') === view.dashed;
        button.classList.toggle('is-active', selected);
        button.setAttribute('aria-pressed', String(selected));
    });
    view.root.querySelectorAll('[data-arrow-style]').forEach(button => {
        const selected = button.dataset.arrowStyle === view.arrowStyle;
        button.classList.toggle('is-active', selected);
        button.setAttribute('aria-pressed', String(selected));
    });
    view.root.querySelectorAll('[data-text-style]').forEach(button => {
        const selected = button.dataset.textStyle === view.textStyle;
        button.classList.toggle('is-active', selected);
        button.setAttribute('aria-pressed', String(selected));
    });
}

function syncBeautifierControls(view) {
    const frame = view.doc.frame || { padding: 0, backdrop: 'none', shadow: false };
    if (view.el.captureBeautifyPadding) {
        view.el.captureBeautifyPadding.value = String(frame.padding || 0);
        view.el.captureBeautifyPaddingValue.textContent = `${frame.padding || 0} px`;
    }
    if (view.el.captureBeautifyShadow) {
        view.el.captureBeautifyShadow.checked = Boolean(frame.shadow);
    }
    const backdrop = frame.backdrop || 'none';
    view.root.querySelectorAll('[data-backdrop]').forEach(button => {
        const active = button.dataset.backdrop === backdrop;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-pressed', String(active));
    });
    const watermark = view.doc.watermark || { text: '', mode: 'tile', opacity: 0.16 };
    if (view.el.captureWatermarkText && document.activeElement !== view.el.captureWatermarkText) {
        view.el.captureWatermarkText.value = watermark.text || '';
    }
    if (view.el.captureWatermarkMode) {
        view.el.captureWatermarkMode.value = watermark.mode || 'tile';
    }
    if (view.el.captureWatermarkOpacity) {
        const pct = Math.round((watermark.opacity ?? 0.16) * 100);
        view.el.captureWatermarkOpacity.value = String(pct);
        view.el.captureWatermarkOpacityValue.textContent = `${pct}%`;
    }
    if (view.el.captureResetDefaultBeautifier) {
        view.el.captureResetDefaultBeautifier.hidden = !loadDefaultBeautifier();
    }
    view.root.querySelectorAll('[data-beautify-preset]').forEach(button => {
        const preset = BEAUTIFIER_PRESETS[button.dataset.beautifyPreset];
        const active = Boolean(
            preset
            && (view.doc.cornerRadius || 0) === preset.cornerRadius
            && (frame.padding || 0) === preset.frame.padding
            && (frame.backdrop || 'none') === preset.frame.backdrop
            && Boolean(frame.shadow) === Boolean(preset.frame.shadow),
        );
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-pressed', String(active));
    });
}

function showEditor(view, ready) {
    if (view.ready === ready) return;
    view.ready = ready;
    view.root.dataset.ready = String(ready);
    const source = view.root.querySelector('.capture-source-actions');
    const header = view.root.querySelector('.capture-toolbar');
    if (ready) {
        header.insertBefore(source, view.root.querySelector('.capture-actions'));
        view.root.querySelector('.capture-utilities').append(view.el.captureHelp);
    } else {
        view.root.querySelector('.capture-empty-actions').prepend(source);
        header.append(view.el.captureHelp);
    }
}

// Only suppress the annotation pass. Never change the document, crop, history
// or export source, and never reveal the source behind privacy tools.
function comparisonBlock(view) {
    if (!view.image || !view.doc.objects.length) return '添加标注后可对比原图';
    if (view.doc.objects.some(item => ['mosaic', 'redact', 'blur'].includes(item.type))) {
        return '包含马赛克、模糊或遮挡，已禁用原图对比';
    }
    if (view.mode === 'crop' || view.captureBusy || view.loading || view.outputBusy) return '请先完成当前操作';
    return '';
}

function bindComparison(view) {
    const button = view.el.captureCompare;
    const { signal } = view.controller;
    const start = source => {
        if (view.comparing || view.drag || view.active || view.textEdit || comparisonBlock(view)) return;
        view.comparing = source;
        view.el.captureBrushCursor.hidden = true;
        renderBase(view);
    };
    const end = () => {
        if (!view.comparing) return;
        view.comparing = null;
        renderBase(view);
    };
    button.addEventListener('pointerdown', event => {
        if (event.button !== 0 || !event.isPrimary || button.disabled) return;
        button.setPointerCapture(event.pointerId);
        start('pointer-' + event.pointerId);
    }, { signal });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        button.addEventListener(type, event => {
            if (view.comparing === 'pointer-' + event.pointerId) end();
        }, { signal });
    }
    button.addEventListener('keydown', event => {
        if (event.key !== ' ' && event.key !== 'Enter') return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) start(event.key);
    }, { signal });
    button.addEventListener('keyup', event => {
        if (view.comparing === event.key) end();
    }, { signal });
    button.addEventListener('blur', end, { signal });
    window.addEventListener('blur', end, { signal });
    document.addEventListener('visibilitychange', end, { signal });
}

function updateControls(view) {
    if (!alive(view)) return;
    const ready = Boolean(view.image);
    const blocked = view.captureBusy || view.loading;
    showEditor(view, ready);
    const reason = comparisonBlock(view);
    view.el.captureCompare.disabled = Boolean(reason);
    view.el.captureCompare.title = reason || '按住查看标注前的画面，松开恢复';
    view.el.captureCompare.setAttribute('aria-pressed', String(Boolean(view.comparing)));
    view.el.captureEmptyLong.disabled = blocked || !view.nativeReady;
    if (!ready) {
        const loading = view.el.captureLoading;
        loading.dataset.state = blocked ? 'loading' : 'ready';
        loading.querySelector(':scope > strong').textContent = view.captureBusy
            ? '正在截取屏幕…'
            : view.loading ? '正在载入图片…' : '拖入图片开始标注';
        loading.querySelector(':scope > span').textContent = view.captureBusy
            ? '在屏幕上拖动选择范围，Esc 取消。'
            : view.loading ? '正在准备画布，请稍候。' : '也可以按 Ctrl + V 粘贴剪贴板里的图片';
    }
    const disableCanvasTools = !ready || blocked || view.outputBusy;
    for (const id of [
        'capturePin', 'captureSave', 'captureCopy', 'captureOcr', 'captureZoomOut', 'captureZoomIn',
        'captureZoomFit', 'captureZoomToggle', 'captureCanvasTrigger', 'captureClear',
        'captureRotateCw', 'captureFlipH', 'captureFlipV',
    ]) {
        const el = view.el[id];
        if (!el) continue;
        el.disabled = disableCanvasTools
            || (['capturePin', 'captureSave', 'captureCopy', 'captureOcr'].includes(id) && view.mode === 'crop')
            || (id === 'capturePin' && !view.nativeReady)
            || (id === 'captureOcr' && view.ocrBusy);
    }
    view.el.captureUndo.disabled = !ready || blocked || !view.history?.canUndo;
    view.el.captureRedo.disabled = !ready || blocked || !view.history?.canRedo;
    view.el.captureDelete.disabled = !view.doc.objects.some(object => object.id === view.selectedId) || blocked;
    view.el.captureAgain.disabled = view.captureBusy || view.loading || !view.nativeReady;
    view.el.captureImport.disabled = blocked;
    view.el.captureLong.disabled = blocked || !view.nativeReady;
    view.el.captureAgainLabel.textContent = view.captureBusy ? '截图中…' : ready ? '重新截图' : '开始截图';
    view.el.captureSelectionActions.hidden = !view.selectedId || view.mode === 'crop';
    view.el.captureCropActions.hidden = view.mode !== 'crop' || !ready;
    view.el.captureCropApply.disabled = !view.cropDraft || view.cropDraft.width < 2 || view.cropDraft.height < 2;
    view.el.captureDimensions.textContent = ready
        ? `${Math.round(view.doc.crop.width)} × ${Math.round(view.doc.crop.height)} px · ${view.doc.objects.length} 个标注`
        : '图像仅在本机处理';
    view.el.captureCornerRadius.value = String(view.doc.cornerRadius);
    view.el.captureCornerRadiusValue.textContent = `${view.doc.cornerRadius} px`;
    view.el.captureCanvas.dataset.annotationCount = String(view.doc.objects.length);
    view.el.captureCanvas.dataset.selectedIndex = String(view.doc.objects.findIndex(object => object.id === view.selectedId));
    view.el.captureCanvas.dataset.cornerRadius = String(view.doc.cornerRadius);
    view.root.dataset.busy = String(blocked);

    const spec = exportFormatSpec(view.el.captureExportFormat?.value);
    if (view.el.captureSaveLabel) {
        view.el.captureSaveLabel.textContent = `保存 ${spec.label}`;
    }

    syncStyleControls(view);
    syncBeautifierControls(view);
}

/* ==========================================================================
   Canvas Rendering (Base + Overlay + RAF Coalescing)
   ========================================================================== */

function renderBase(view) {
    view.baseFrame = 0;
    if (!alive(view) || !view.image) return;
    const { crop, pad, width, height } = canvasDimensions(view);
    const canvas = view.el.captureCanvas;
    const overlay = view.el.captureOverlay;
    const resized = canvas.width !== width || canvas.height !== height;
    if (resized) {
        canvas.width = width;
        canvas.height = height;
        overlay.width = width;
        overlay.height = height;
    }
    const context = canvas.getContext('2d');
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.save();

    const showFrame = view.mode !== 'crop' && hasActiveFrame(view.doc);
    if (showFrame) {
        const frame = view.doc.frame;
        if (frame.backdrop && frame.backdrop !== 'none') {
            drawBackdrop(context, width, height, frame.backdrop);
        }
        if (frame.shadow) {
            context.save();
            context.shadowColor = 'rgba(15, 22, 34, 0.34)';
            context.shadowBlur = Math.max(20, Math.round(pad * 0.72));
            context.shadowOffsetY = Math.max(8, Math.round(pad * 0.28));
            context.fillStyle = '#ffffff';
            roundedRectPath(context, pad, pad, crop.width, crop.height, view.doc.cornerRadius || 0);
            context.fill();
            context.restore();
        }
        context.translate(pad, pad);
    }

    if (view.mode !== 'crop') {
        roundedRectPath(context, 0, 0, crop.width, crop.height, view.doc.cornerRadius || 0);
        context.clip();
    }
    context.translate(-crop.x, -crop.y);
    context.drawImage(view.image, 0, 0);

    if (view.comparing && comparisonBlock(view)) view.comparing = null;
    const objects = view.comparing ? [] : view.doc.objects;
    const hiddenId = view.textEdit?.id || view.drag?.object?.id;
    const spotlights = objects.filter(object => object.type === 'spotlight' && object.id !== hiddenId);
    if (spotlights.length) {
        drawSpotlights(context, spotlights, crop);
    }
    for (const object of objects) {
        if (object.id === hiddenId || object.type === 'spotlight') continue;
        drawObject(context, object, view.image);
    }
    context.restore();
    if (view.mode !== 'crop' && view.doc.watermark) {
        drawWatermark(context, view.doc.watermark, width, height);
    }

    if (resized) {
        if (view.zoomMode === 'fit') fitZoom(view, false, viewportCallbacks(view));
        else applyZoom(view, viewportCallbacks(view));
    } else {
        renderOverlay(view);
    }
    updateControls(view);
}

function scheduleBase(view) {
    if (!view.baseFrame) {
        view.baseFrame = requestAnimationFrame(() => renderBase(view));
    }
}

function renderOverlay(view) {
    view.renderFrame = 0;
    if (!alive(view) || !view.image) return;
    const canvas = view.el.captureOverlay;
    const ctx = canvas.getContext('2d');
    const { crop, pad } = canvasDimensions(view);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (view.comparing) return;
    ctx.save();
    ctx.translate(pad - crop.x, pad - crop.y);

    if (view.active) {
        drawObject(ctx, view.active, view.image, view.el.captureCanvas);
    }
    if (view.mode === 'crop') {
        const selection = view.cropDraft || view.doc.crop;
        ctx.fillStyle = 'rgba(11, 15, 22, 0.58)';
        ctx.beginPath();
        ctx.rect(0, 0, view.image.width, view.image.height);
        ctx.rect(selection.x, selection.y, selection.width, selection.height);
        ctx.fill('evenodd');

        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6 / view.zoom;
        ctx.setLineDash([5 / view.zoom, 4 / view.zoom]);
        ctx.strokeRect(selection.x, selection.y, selection.width, selection.height);
        ctx.setLineDash([]);

        ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
        ctx.lineWidth = 1 / view.zoom;
        for (let i = 1; i < 3; i++) {
            ctx.beginPath();
            ctx.moveTo(selection.x + (selection.width * i) / 3, selection.y);
            ctx.lineTo(selection.x + (selection.width * i) / 3, selection.y + selection.height);
            ctx.moveTo(selection.x, selection.y + (selection.height * i) / 3);
            ctx.lineTo(selection.x + selection.width, selection.y + (selection.height * i) / 3);
            ctx.stroke();
        }
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#cf6c43';
        ctx.lineWidth = 1.5 / view.zoom;
        const handleSize = 8 / view.zoom;
        for (const handle of selectionHandles(selection)) {
            ctx.fillRect(handle.x - handleSize / 2, handle.y - handleSize / 2, handleSize, handleSize);
            ctx.strokeRect(handle.x - handleSize / 2, handle.y - handleSize / 2, handleSize, handleSize);
        }
        view.el.captureCropSize.textContent = `${Math.round(selection.width)} × ${Math.round(selection.height)} px`;
    } else {
        if (view.mode === 'select' && !view.drag && view.hoveredId && view.hoveredId !== view.selectedId) {
            const hovered = view.doc.objects.find(object => object.id === view.hoveredId);
            if (hovered) drawHoverOutline(ctx, hovered, { zoom: view.zoom });
        }
        const selected = view.active?.id === view.selectedId
            ? view.active
            : view.doc.objects.find(object => object.id === view.selectedId);
        if (selected && !view.textEdit) {
            drawSelection(ctx, selected, { zoom: view.zoom });
        }
    }
    ctx.restore();
}

function scheduleOverlay(view) {
    if (!view.renderFrame) {
        view.renderFrame = requestAnimationFrame(() => renderOverlay(view));
    }
}

/* ==========================================================================
   Document Mutations & Selection
   ========================================================================== */

function commit(view, document, message) {
    view.doc = sanitizeDocument(document, view.image.width, view.image.height);
    view.history.push(view.doc);
    view.active = null;
    view.drag = null;
    if (!view.doc.objects.some(object => object.id === view.selectedId)) view.selectedId = null;
    renderBase(view);
    if (message) status(view, message);
}

function addObject(view, object) {
    if (view.doc.objects.length >= LIMITS.objects) {
        status(view, '标注数量已达上限，请先删除部分标注', 'warning');
        renderBase(view);
        return;
    }
    if (
        object.type === 'pen'
        && view.doc.objects.reduce((total, item) => total + (item.points?.length || 0), 0) >= LIMITS.points
    ) {
        status(view, '笔迹已达上限，请先删除部分笔迹', 'warning');
        renderBase(view);
        return;
    }
    view.selectedId = object.id;
    commit(view, { ...view.doc, objects: [...view.doc.objects, object] });
}

function selectMode(view, mode, { imageChanged = false } = {}) {
    if (!MODES.has(mode)) return;
    commitInlineText(view);
    const changedCrop = (view.mode === 'crop') !== (mode === 'crop');
    // Ordinary tool changes only affect selection handles. Avoid rasterizing
    // the full image and every privacy effect again on large captures.
    const redraw = imageChanged || changedCrop || view.drag || view.comparing;
    view.comparing = null;
    view.mode = mode;
    view.active = null;
    view.drag = null;
    view.hoveredId = null;
    view.cropDraft = mode === 'crop' && view.image ? clone(view.doc.crop) : null;
    view.root.querySelectorAll('[data-capture-mode]').forEach(button => {
        const selected = button.dataset.captureMode === mode;
        button.classList.toggle('is-active', selected);
        button.setAttribute('aria-pressed', String(selected));
    });
    view.el.captureCanvas.dataset.mode = mode;
    view.el.captureOverlay.dataset.mode = mode;
    view.el.captureOverlay.style.cursor = '';
    view.root.dataset.mode = mode;
    view.root.querySelector('.capture-mode.is-active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    view.el.captureBrushCursor.hidden = true;
    if (mode !== 'select') view.selectedId = null;
    if (view.image && redraw) {
        renderBase(view);
        if (changedCrop) fitZoom(view, false, viewportCallbacks(view));
    } else {
        if (view.image) renderOverlay(view);
        updateControls(view);
    }
    if (mode === 'crop') status(view, '拖动框选，选区内移动或拖动手柄调整；Enter 应用，Esc 取消。');
    else if (mode === 'spotlight') status(view, '拖动框选需要高亮聚焦的区域，其余区域将自动压暗。');
    else if (mode === 'blur') status(view, '拖动框选敏感区域以应用柔和的高斯模糊。');
}

function cropHit(view, point) {
    const rect = view.cropDraft;
    if (!rect || rect.width < 2 || rect.height < 2) return null;
    const handle = hitTestHandle(rect, point, { zoom: view.zoom });
    if (handle) return handle;
    const full = rect.x === 0 && rect.y === 0 && rect.width === view.image.width && rect.height === view.image.height;
    return !full && point.x > rect.x && point.x < rect.x + rect.width && point.y > rect.y && point.y < rect.y + rect.height
        ? 'move'
        : null;
}

function proportionalResizeBounds(bounds, handle, point) {
    let left = handle.includes('w') ? point.x : bounds.x;
    let top = handle.includes('n') ? point.y : bounds.y;
    let right = handle.includes('e') ? point.x : bounds.x + bounds.width;
    let bottom = handle.includes('s') ? point.y : bounds.y + bounds.height;
    const ratio = bounds.width / Math.max(1, bounds.height);
    const width = Math.abs(right - left);
    const height = Math.abs(bottom - top);
    if (width > height * ratio) {
        const nextH = width / ratio;
        if (handle.includes('n') && !handle.includes('s')) top = bottom - nextH;
        else bottom = top + nextH;
    } else {
        const nextW = height * ratio;
        if (handle.includes('w') && !handle.includes('e')) left = right - nextW;
        else right = left + nextW;
    }
    return normalizeRect({ x: left, y: top }, { x: right, y: bottom });
}

/* ==========================================================================
   Pointer Handling
   ========================================================================== */

function pointerDown(view, event) {
    if (view.comparing) return;
    if (!view.image || event.button !== 0 || view.captureBusy || view.pan || view.spacePressed || event.ctrlKey) return;
    commitInlineText(view);
    cancelAnimationFrame(view.zoomFrame);
    view.zoomFrame = 0;
    const point = canvasPoint(view, event);
    const selected = view.doc.objects.find(object => object.id === view.selectedId);

    if (view.mode === 'select') {
        const handle = selected && hitTestHandle(selected, point, { zoom: view.zoom });
        const object = handle
            ? selected
            : [...view.doc.objects].reverse().find(item => hitTestObject(item, point, 7 / view.zoom));
        view.selectedId = object?.id || null;
        view.hoveredId = null;
        if (object) {
            view.color = object.color;
            view.size = clamp(object.size, 2, 40);
            view.fill = object.fill ? 'fill' : 'outline';
            view.dashed = Boolean(object.dashed);
            if (object.type === 'arrow') view.arrowStyle = object.arrowStyle === 'filled' ? 'filled' : 'open';
            if (object.type === 'text') view.textStyle = object.textStyle || 'plain';
            view.drag = {
                pointerId: event.pointerId,
                start: point,
                object: clone(object),
                bounds: objectBounds(object),
                handle: typeof handle === 'string' ? handle : handle?.name,
            };
            view.active = clone(object);
        }
        renderBase(view);
    } else if (view.mode === 'text') {
        event.preventDefault();
        const existing = [...view.doc.objects].reverse().find(item => item.type === 'text' && hitTestObject(item, point, 4 / view.zoom));
        startInlineText(view, point, existing);
        return;
    } else if (view.mode === 'step') {
        addObject(view, {
            id: createId(),
            type: 'step',
            ...point,
            size: view.size,
            number: nextStepNumber(view.doc.objects),
            color: view.color,
        });
        return;
    } else {
        view.selectedId = null;
        view.drag = { pointerId: event.pointerId, start: point };
        if (view.mode === 'crop') {
            view.drag.crop = clone(view.cropDraft);
            view.drag.handle = cropHit(view, point);
            if (!view.drag.handle) view.cropDraft = { ...point, width: 0, height: 0 };
        } else {
            const base = {
                id: createId(),
                type: view.mode,
                color: view.color,
                size: view.size,
                fill: view.fill === 'fill',
                ...point,
            };
            if (view.dashed && ['rect', 'ellipse', 'line', 'arrow'].includes(view.mode)) base.dashed = true;
            if (view.mode === 'arrow' && view.arrowStyle === 'filled') base.arrowStyle = 'filled';
            if (view.mode === 'pen') base.points = [point];
            else if (view.mode === 'line' || view.mode === 'arrow') { base.x2 = point.x; base.y2 = point.y; }
            else { base.width = 0; base.height = 0; }
            view.active = base;
        }
        renderOverlay(view);
        updateControls(view);
    }

    if (view.drag) {
        view.el.captureOverlay.setPointerCapture(event.pointerId);
        event.preventDefault();
    }
}

function pointerMove(view, event) {
    if (!view.image) return;
    updateBrushCursor(view, event);

    if (view.mode === 'select' && !view.pan && !view.spacePressed) {
        const point = canvasPoint(view, event);
        const selected = view.doc.objects.find(object => object.id === view.selectedId);
        const handle = selected && hitTestHandle(selected, point, { zoom: view.zoom });
        const hit = handle ? selected : [...view.doc.objects].reverse().find(object => hitTestObject(object, point, 7 / view.zoom));
        view.el.captureOverlay.style.cursor = view.drag
            ? (RESIZE_CURSORS[view.drag.handle] || 'grabbing')
            : RESIZE_CURSORS[handle] || (hit ? 'move' : 'default');
        if (!view.drag) {
            const nextHovered = hit?.id || null;
            if (nextHovered !== view.hoveredId) {
                view.hoveredId = nextHovered;
                scheduleOverlay(view);
            }
        }
    } else if (view.mode === 'crop' && !view.pan && !view.spacePressed) {
        const hit = view.drag ? view.drag.handle : cropHit(view, canvasPoint(view, event));
        view.el.captureOverlay.style.cursor = RESIZE_CURSORS[hit] || (hit === 'move' ? (view.drag ? 'grabbing' : 'move') : 'crosshair');
    }

    if (!view.drag || event.pointerId !== view.drag.pointerId) return;
    const point = canvasPoint(view, event);
    const drag = view.drag;

    if (view.mode === 'select') {
        if (drag.handle) {
            const bounds = drag.bounds;
            const nextRect = event.shiftKey
                ? proportionalResizeBounds(bounds, drag.handle, point)
                : normalizeRect(
                    { x: drag.handle.includes('w') ? point.x : bounds.x, y: drag.handle.includes('n') ? point.y : bounds.y },
                    { x: drag.handle.includes('e') ? point.x : bounds.x + bounds.width, y: drag.handle.includes('s') ? point.y : bounds.y + bounds.height },
                );
            view.active = resizeObject(drag.object, bounds, nextRect);
        } else {
            view.active = translateObject(drag.object, point.x - drag.start.x, point.y - drag.start.y);
        }
    } else if (view.mode === 'crop') {
        if (drag.handle === 'move') {
            view.cropDraft = {
                ...drag.crop,
                x: clamp(drag.crop.x + point.x - drag.start.x, 0, view.image.width - drag.crop.width),
                y: clamp(drag.crop.y + point.y - drag.start.y, 0, view.image.height - drag.crop.height),
            };
        } else if (drag.handle) {
            const rect = drag.crop;
            const left = drag.handle.includes('w') ? point.x : rect.x;
            const top = drag.handle.includes('n') ? point.y : rect.y;
            const right = drag.handle.includes('e') ? point.x : rect.x + rect.width;
            const bottom = drag.handle.includes('s') ? point.y : rect.y + rect.height;
            view.cropDraft = normalizeRect({ x: left, y: top }, { x: right, y: bottom });
        } else {
            const dx = point.x - drag.start.x;
            const dy = point.y - drag.start.y;
            const signX = Math.sign(dx || 1);
            const signY = Math.sign(dy || 1);
            const side = Math.min(
                Math.max(Math.abs(dx), Math.abs(dy)),
                signX < 0 ? drag.start.x : view.image.width - drag.start.x,
                signY < 0 ? drag.start.y : view.image.height - drag.start.y,
            );
            const end = event.shiftKey
                ? { x: drag.start.x + signX * side, y: drag.start.y + signY * side }
                : point;
            view.cropDraft = normalizeRect(drag.start, end);
        }
    } else if (view.active.type === 'pen') {
        const coalesced = event.getCoalescedEvents?.();
        const samples = coalesced?.length ? coalesced : [event];
        for (const sample of samples) {
            const next = canvasPoint(view, sample);
            const last = view.active.points.at(-1);
            if (Math.hypot(next.x - last.x, next.y - last.y) >= 0.5) {
                if (view.active.points.length >= 4000) {
                    view.active.points = view.active.points.filter((_, index) => index % 2 === 0);
                }
                view.active.points.push(next);
            }
        }
    } else if (view.active.type === 'line' || view.active.type === 'arrow') {
        const end = event.shiftKey ? constrainPoint(drag.start, point) : point;
        view.active.x2 = end.x;
        view.active.y2 = end.y;
    } else {
        Object.assign(view.active, normalizeRect(drag.start, point, event.shiftKey));
    }
    scheduleOverlay(view);
}

function pointerUp(view, event, cancelled = false) {
    if (!view.drag || view.drag.pointerId !== event.pointerId) return;
    if (!cancelled) pointerMove(view, event);
    const active = view.active;
    const drag = view.drag;
    view.drag = null;
    view.active = null;
    const overlay = view.el.captureOverlay;
    if (overlay.hasPointerCapture(event.pointerId)) overlay.releasePointerCapture(event.pointerId);
    if (cancelled) {
        if (view.mode === 'crop') view.cropDraft = drag.crop;
        renderBase(view);
        return;
    }
    if (view.mode === 'crop') {
        updateControls(view);
        renderOverlay(view);
        return;
    }
    if (view.mode === 'select' && active) {
        commit(view, { ...view.doc, objects: view.doc.objects.map(object => (object.id === active.id ? active : object)) });
    } else if (active) {
        const bounds = objectBounds(active);
        if (active.type === 'pen' || Math.max(bounds.width, bounds.height) > 2) addObject(view, active);
        else renderBase(view);
    } else if (drag) {
        renderBase(view);
    }
}

/* ==========================================================================
   Inline Text Editing (with Live Style Support)
   ========================================================================== */

function positionText(view) {
    if (!view.textEdit || !view.image) return;
    const input = view.el.captureInlineText;
    const { crop, pad } = canvasDimensions(view);
    const edit = view.textEdit;
    const style = getComputedStyle(input);
    const insetX = parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth);
    const insetY = parseFloat(style.paddingTop) + parseFloat(style.borderTopWidth);
    input.style.left = `${(edit.x - crop.x + pad) * view.zoom - insetX}px`;
    input.style.top = `${(edit.y - crop.y + pad) * view.zoom - insetY}px`;
    input.style.fontSize = `${edit.fontSize * view.zoom}px`;
    input.style.color = edit.color;
    input.dataset.textStyle = edit.textStyle || 'plain';
    input.style.width = `${Math.max(100, Math.min((crop.x + crop.width - edit.x) * view.zoom, 480))}px`;
    input.style.height = 'auto';
    input.style.height = `${Math.max(30, input.scrollHeight + input.offsetHeight - input.clientHeight)}px`;
}

function startInlineText(view, point, existing) {
    commitInlineText(view);
    view.textEdit = existing
        ? clone(existing)
        : {
            id: createId(),
            type: 'text',
            ...point,
            text: '',
            fontSize: Math.max(16, view.size * 4),
            size: view.size,
            color: view.color,
            ...(view.textStyle !== 'plain' ? { textStyle: view.textStyle } : {}),
        };
    const input = view.el.captureInlineText;
    input.value = view.textEdit.text;
    input.hidden = false;
    view.selectedId = existing?.id || null;
    renderBase(view);
    positionText(view);
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
}

function measureTextDimensions(view, text, fontSize) {
    const context = view.el.captureCanvas.getContext('2d');
    context.font = `600 ${fontSize}px ${TEXT_FONT_FAMILY}`;
    const lines = text.split('\n');
    return {
        width: Math.max(fontSize, ...lines.map(line => context.measureText(line).width)),
        height: lines.length * fontSize * 1.35,
    };
}

function commitInlineText(view, cancel = false) {
    if (!view.textEdit) return;
    const edit = view.textEdit;
    const input = view.el.captureInlineText;
    view.textEdit = null;
    input.hidden = true;
    if (cancel || !view.image) {
        renderBase(view);
        return;
    }
    const text = input.value.slice(0, 2000);
    const exists = view.doc.objects.some(object => object.id === edit.id);
    if (!text.trim()) {
        if (exists) commit(view, { ...view.doc, objects: view.doc.objects.filter(object => object.id !== edit.id) });
        else renderBase(view);
        return;
    }
    const measured = measureTextDimensions(view, text, edit.fontSize);
    const object = { ...edit, text, width: measured.width, height: measured.height };
    if (exists) {
        view.selectedId = edit.id;
        commit(view, { ...view.doc, objects: view.doc.objects.map(item => (item.id === edit.id ? object : item)) });
    } else {
        addObject(view, object);
    }
}

/* ==========================================================================
   History, Selection Actions & Property Updates
   ========================================================================== */

function undo(view, redo = false) {
    if (!view.image || view.captureBusy) return;
    commitInlineText(view);
    const document = redo ? view.history.redo() : view.history.undo();
    if (!document) return;
    view.doc = document;
    view.selectedId = null;
    view.active = null;
    view.drag = null;
    view.hoveredId = null;
    view.cropDraft = view.mode === 'crop' ? clone(view.doc.crop) : null;
    renderBase(view);
    if (view.zoomMode === 'fit') fitZoom(view, false, viewportCallbacks(view));
    else applyZoom(view, viewportCallbacks(view));
    status(view, redo ? '已重做' : '已撤销');
}

function deleteSelected(view) {
    commitInlineText(view);
    if (!view.selectedId) return;
    commit(view, { ...view.doc, objects: view.doc.objects.filter(object => object.id !== view.selectedId) }, '已删除选中标注，可撤销');
}

function duplicateSelected(view) {
    const object = view.doc.objects.find(item => item.id === view.selectedId);
    if (!object) return;
    const copy = translateObject(object, 16, 16);
    copy.id = createId();
    if (copy.type === 'step') copy.number = nextStepNumber(view.doc.objects);
    addObject(view, copy);
    status(view, '已复制标注');
}

function reorderSelected(view, front) {
    const object = view.doc.objects.find(item => item.id === view.selectedId);
    if (!object) return;
    const remaining = view.doc.objects.filter(item => item.id !== object.id);
    commit(
        view,
        { ...view.doc, objects: front ? [...remaining, object] : [object, ...remaining] },
        front ? '已置于顶层' : '已置于底层',
    );
}

function applyProperty(view, patch, { immediate = false } = {}) {
    syncStyleControls(view);
    if (view.textEdit) {
        if (patch.color) view.textEdit.color = patch.color;
        if (patch.size) {
            view.textEdit.size = patch.size;
            view.textEdit.fontSize = Math.max(16, patch.size * 4);
        }
        if ('textStyle' in patch) {
            if (patch.textStyle === 'plain') delete view.textEdit.textStyle;
            else view.textEdit.textStyle = patch.textStyle;
        }
        positionText(view);
        return;
    }
    const object = view.doc.objects.find(item => item.id === view.selectedId);
    if (object && view.mode === 'select') {
        const changed = { ...object, ...patch };
        if (object.type === 'text' && patch.size) {
            changed.fontSize = Math.max(16, patch.size * 4);
            const measured = measureTextDimensions(view, changed.text, changed.fontSize);
            changed.width = measured.width;
            changed.height = measured.height;
        }
        if (object.type === 'mosaic' && patch.size) {
            changed.pixelSize = clamp(Math.max(8, patch.size * 3), 4, 96);
        }
        if (object.type === 'blur' && patch.size) {
            changed.blurRadius = clamp(Math.max(6, patch.size * 1.8), 2, 36);
        }
        if ('dashed' in patch && !['rect', 'ellipse', 'line', 'arrow'].includes(object.type)) {
            delete changed.dashed;
        }
        if ('arrowStyle' in patch && object.type !== 'arrow') {
            delete changed.arrowStyle;
        }
        if ('textStyle' in patch) {
            if (object.type !== 'text' || patch.textStyle === 'plain') delete changed.textStyle;
        }
        view.doc = { ...view.doc, objects: view.doc.objects.map(item => (item.id === object.id ? changed : item)) };
        if (immediate) renderBase(view);
        else scheduleBase(view);
    }
}

function finishProperty(view) {
    if (view.image && !view.textEdit) commit(view, view.doc);
}

function updateBeautifier(view, patch, { commitNow = false } = {}) {
    if (!view.image) return;
    const current = view.doc.frame || { padding: 0, backdrop: 'none', shadow: false };
    const next = { ...current, ...patch };
    if (patch.backdrop && patch.backdrop !== 'none' && !next.padding) {
        next.padding = 36;
    }
    if (patch.shadow && !next.padding) {
        next.padding = 28;
    }
    const sanitized = sanitizeFrame(next);
    const nextDoc = { ...view.doc };
    if (sanitized) nextDoc.frame = sanitized;
    else delete nextDoc.frame;
    if (commitNow) {
        commit(view, nextDoc);
    } else {
        view.doc = nextDoc;
        syncBeautifierControls(view);
        scheduleBase(view);
    }
}

function updateWatermark(view, patch, { commitNow = false } = {}) {
    if (!view.image) return;
    const current = view.doc.watermark || {
        text: view.el.captureWatermarkText?.value || '',
        mode: view.el.captureWatermarkMode?.value || 'tile',
        opacity: (Number(view.el.captureWatermarkOpacity?.value) || 16) / 100,
    };
    const next = { ...current, ...patch };
    const sanitized = sanitizeWatermark(next);
    const nextDoc = { ...view.doc };
    if (sanitized) nextDoc.watermark = sanitized;
    else delete nextDoc.watermark;
    if (commitNow) {
        commit(view, nextDoc);
    } else {
        view.doc = nextDoc;
        syncBeautifierControls(view);
        scheduleBase(view);
    }
}

function applyPreset(view, presetKey) {
    const preset = BEAUTIFIER_PRESETS[presetKey];
    if (!view.image || !preset) return;
    const nextDoc = { ...view.doc, cornerRadius: preset.cornerRadius };
    const frame = sanitizeFrame(preset.frame);
    if (frame) nextDoc.frame = frame;
    else delete nextDoc.frame;
    commit(view, nextDoc, '已应用美化预设');
}

function applyCrop(view, reset = false) {
    if (!view.image) return;
    const crop = reset ? { x: 0, y: 0, width: view.image.width, height: view.image.height } : view.cropDraft;
    if (!crop || crop.width < 2 || crop.height < 2) return;
    commit(view, { ...view.doc, crop }, reset ? '已恢复完整画面' : '裁剪已应用，可撤销');
    selectMode(view, 'select');
    fitZoom(view, false, viewportCallbacks(view));
}

async function applyImageTransform(view, kind) {
    if (!view.image || view.loading || view.captureBusy || view.outputBusy) return;
    commitInlineText(view);
    closeMenus(view);
    const prevW = view.image.width;
    const prevH = view.image.height;
    const nextDoc = transformDocumentGeometry(view.doc, prevW, prevH, kind);
    try {
        const transformedFile = await transformImageFile(view.image, kind, view.imageName);
        await loadImage(view, transformedFile, { document: nextDoc, statusMessage: '图像方向已更新' });
    } catch (error) {
        status(view, `图像变换失败：${String(error.message || error)}`, 'error');
    }
}

/* ==========================================================================
   Recent Captures Quick-Restore Strip
   ========================================================================== */

async function refreshRecentStrip(view) {
    const strip = view.el.captureRecentStrip;
    const list = view.el.captureRecentList;
    if (!strip || !list) return;
    const items = await listRecentImages(5);
    if (!alive(view)) return;
    list.replaceChildren();
    if (!items.length) {
        strip.hidden = true;
        return;
    }
    strip.hidden = false;
    for (const item of items) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'capture-recent-card';
        button.title = `恢复 ${item.name}${item.width && item.height ? ` (${item.width} × ${item.height})` : ''}`;

        const preview = document.createElement('span');
        preview.className = 'capture-recent-thumb';
        if (item.thumb) {
            const img = document.createElement('img');
            img.src = item.thumb;
            img.alt = '';
            preview.append(img);
        }
        const meta = document.createElement('span');
        meta.className = 'capture-recent-meta';
        const name = document.createElement('strong');
        name.textContent = item.name || '截图.png';
        const dims = document.createElement('small');
        dims.textContent = item.width && item.height ? `${item.width} × ${item.height}` : '本地缓存';
        meta.append(name, dims);

        button.append(preview, meta);
        button.addEventListener('click', async () => {
            const file = await readImage(item.id);
            if (!alive(view)) return;
            if (!file) {
                status(view, '该缓存图片已过期', 'warning');
                void refreshRecentStrip(view);
                return;
            }
            view.imageJob = loadImage(view, file, { assetId: item.id });
        }, { signal: view.controller.signal });
        list.append(button);
    }
}

/* ==========================================================================
   Image Lifecycle, Capture & Async Export
   ========================================================================== */

function releaseBackground(view) {
    if (view.image) {
        view.image.src = '';
        view.image = null;
    }
    if (view.imageUrl) URL.revokeObjectURL(view.imageUrl);
    view.imageUrl = null;
}

async function loadImage(view, file, options = {}) {
    if (!file || !alive(view) || (view.captureBusy && !options.fromCapture)) return;
    if (!/^image\/(png|jpeg|webp|gif|bmp)$/i.test(file.type) || file.size > 50 * 1024 * 1024) {
        status(view, '请选择小于 50 MB 的 PNG、JPEG、WebP、GIF 或 BMP 图片', 'error');
        return;
    }
    commitInlineText(view);
    const generation = ++view.captureGeneration;
    view.loading = true;
    updateControls(view);
    try {
        const decoded = await decodeImage(file);
        if (!alive(view) || generation !== view.captureGeneration) {
            decoded.image.src = '';
            URL.revokeObjectURL(decoded.url);
            return;
        }
        if (decoded.image.width * decoded.image.height > MAX_PIXELS || Math.max(decoded.image.width, decoded.image.height) > 16384) {
            decoded.image.src = '';
            URL.revokeObjectURL(decoded.url);
            throw new Error('图片过大，请使用不超过 3200 万像素、单边不超过 16384 px 的图片');
        }
        releaseBackground(view);
        view.image = decoded.image;
        view.imageUrl = decoded.url;
        view.imageName = file.name || '截图.png';
        view.assetId = options.assetId || null;
        const baseDoc = options.document || (() => {
            const def = loadDefaultBeautifier();
            return def ? { cornerRadius: def.cornerRadius, frame: def.frame, watermark: def.watermark } : {};
        })();
        view.doc = sanitizeDocument(baseDoc, view.image.width, view.image.height);
        view.history = new History(view.doc);
        view.selectedId = null;
        view.hoveredId = null;
        view.textEdit = null;
        view.mode = view.mode === 'crop' ? 'select' : view.mode;
        view.cropDraft = null;
        view.el.captureViewport.hidden = false;
        view.el.captureCanvas.hidden = false;
        view.el.captureLoading.hidden = true;
        view.el.captureOcrPanel.hidden = true;
        view.el.captureOcrText.value = '';
        view.ocrGeneration++;
        selectMode(view, view.mode, { imageChanged: true });
        fitZoom(view, false, viewportCallbacks(view));
        status(view, options.statusMessage || `${view.imageName} · 可直接标注，或拖入图片替换`);

        const thumb = options.assetId ? null : createThumbnail(view.image);
        view.assetJob = options.assetId
            ? Promise.resolve()
            : storeImage(file, {
                name: view.imageName,
                width: view.image.width,
                height: view.image.height,
                thumb,
            }).then(id => {
                if (alive(view) && generation === view.captureGeneration) view.assetId = id;
            }).catch(() => {
                if (alive(view) && generation === view.captureGeneration) {
                    status(view, '图片已打开；本地缓存不可用，关闭页面后需要重新导入', 'warning');
                }
            });
        await view.assetJob;
        return true;
    } catch (error) {
        status(view, String(error.message || error), 'error');
    } finally {
        if (alive(view) && generation === view.captureGeneration) {
            view.loading = false;
            updateControls(view);
        }
    }
}

function cancelCapture(view) {
    const pending = view.pendingCapture;
    if (!pending) return;
    view.pendingCapture = null;
    view.captureGeneration += 1;
    view.captureBusy = false;
    pending.resolve(null);
    void Promise.resolve(invoke('cancel_screen_region_capture', { requestId: pending.requestId })).catch(() => {});
    if (alive(view)) updateControls(view);
}

async function capture(view, options = {}) {
    if (!alive(view) || view.captureBusy || !view.nativeReady) return;
    commitInlineText(view);
    closeMenus(view);
    view.captureBusy = true;
    updateControls(view);
    const generation = view.captureGeneration;
    const requestId = crypto.randomUUID();
    view.captureTaskId = requestId;
    const result = new Promise(resolve => { view.pendingCapture = { requestId, resolve }; });
    try {
        const delayMs = Number(view.el.captureDelay.value) * 1000;
        status(view, delayMs ? `${delayMs / 1000} 秒后截图，请切换到目标内容…` : '在屏幕上拖动选取区域；Esc 取消');
        await invoke('start_screen_region_capture', {
            ...options,
            longMode: options.longMode || 'manual',
            delayMs,
            requestId,
            keepHidden: true,
        });
        const selected = await result;
        if (!alive(view) || generation !== view.captureGeneration) return;
        if (!selected) {
            status(view, '已取消截图');
            return;
        }
        const file = decodePngDataUrlToFile(selected.dataUrl, options.longDirection ? '长截图.png' : '截图.png');
        if (!alive(view) || generation !== view.captureGeneration) return;
        const loaded = await loadImage(view, file, { fromCapture: true });
        if (loaded && typeof selected.warning === 'string' && selected.warning) {
            status(view, selected.warning, 'warning');
        }
    } catch (error) {
        if (alive(view) && view.captureTaskId === requestId && generation === view.captureGeneration) {
            status(view, `截图失败：${String(error.message || error)}`, 'error');
        }
    } finally {
        if (view.pendingCapture?.requestId === requestId) {
            view.pendingCapture.resolve(null);
            view.pendingCapture = null;
        }
        if (alive(view) && view.captureTaskId === requestId) {
            view.captureBusy = false;
            updateControls(view);
        }
    }
}

function clearCapture(view) {
    cancelCapture(view);
    view.captureGeneration += 1;
    view.ocrGeneration++;
    commitInlineText(view, true);
    releaseBackground(view);
    view.doc = { objects: [], crop: { x: 0, y: 0, width: 1, height: 1 }, cornerRadius: 0 };
    view.history = new History(view.doc);
    view.assetId = null;
    view.selectedId = null;
    view.hoveredId = null;
    view.active = null;
    view.drag = null;
    view.cropDraft = null;
    view.el.captureViewport.hidden = true;
    view.el.captureLoading.hidden = false;
    view.el.captureOcrPanel.hidden = true;
    view.el.captureCanvas.width = view.el.captureCanvas.height = 1;
    view.el.captureOverlay.width = view.el.captureOverlay.height = 1;
    updateControls(view);
    status(view, '画面已清空，可重新截图或导入图片');
    void refreshRecentStrip(view);
}

function beginPan(view, event) {
    return startStagePan(view, event);
}

function exportedCanvas(view, scale = Number(view.el.captureExportScale?.value) || 1, { transparent = true } = {}) {
    commitInlineText(view);
    const { width, height } = canvasDimensions(view);
    if (width * height * scale * scale > MAX_PIXELS || Math.max(width, height) * scale > 16384) {
        throw new Error('导出尺寸过大，请在外观设置中选择 1×，或先裁剪图片');
    }
    const canvas = document.createElement('canvas');
    renderDocument(canvas, view.image, view.doc, { scale, transparent });
    return canvas;
}

async function output(view, copy = false) {
    if (!view.image || view.outputBusy || view.captureBusy) return;
    if (view.mode === 'crop') {
        status(view, '请先应用或取消裁剪，再输出图片', 'warning');
        return;
    }
    commitInlineText(view);
    view.outputBusy = true;
    updateControls(view);
    const generation = view.captureGeneration;
    let canvas;
    try {
        const format = copy ? exportFormatSpec('png') : exportFormatSpec(view.el.captureExportFormat?.value);
        const scale = Number(view.el.captureExportScale.value) || 1;
        canvas = exportedCanvas(view, scale, { transparent: format.transparent });

        if (copy) {
            if (window.__TAURI__?.core?.invoke) {
                const dataUrl = await canvasToDataUrlAsync(canvas, 'image/png');
                await invoke('copy_screenshot_to_clipboard', { dataUrl });
            } else {
                if (!navigator.clipboard?.write || !globalThis.ClipboardItem) {
                    throw new Error('当前环境不支持图片复制，请保存图片');
                }
                const blob = await canvasToBlob(canvas, 'image/png');
                await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
            }
            if (alive(view) && generation === view.captureGeneration) {
                status(view, '图片已复制到剪贴板，可直接粘贴', 'success');
            }
        } else {
            const stamp = new Date().toISOString().replace(/[:.]/g, '-');
            const filename = `DtKit-${stamp}.${format.ext}`;
            if (window.__TAURI__?.core?.invoke) {
                let path;
                if (format.ext === 'png') {
                    const dataUrl = await canvasToDataUrlAsync(canvas, 'image/png');
                    path = await invoke('save_annotated_screenshot', { filename, dataUrl });
                } else {
                    const blob = await canvasToBlob(canvas, format.mime, format.quality);
                    const bytes = Array.from(new Uint8Array(await blob.arrayBuffer()));
                    path = await invoke('save_exported_screenshot', { filename, data: bytes });
                }
                if (alive(view) && generation === view.captureGeneration) {
                    status(view, `已保存：${path}`, 'success', { revealPath: path });
                }
            } else {
                const blob = await canvasToBlob(canvas, format.mime, format.quality);
                downloadBlob(blob, filename);
                if (alive(view) && generation === view.captureGeneration) {
                    status(view, `${format.label} 已导出`, 'success');
                }
            }
        }
    } catch (error) {
        if (alive(view) && generation === view.captureGeneration) {
            status(view, `${copy ? '复制' : '保存'}失败：${String(error.message || error)}`, 'error');
        }
    } finally {
        if (canvas) { canvas.width = 1; canvas.height = 1; }
        if (alive(view)) {
            view.outputBusy = false;
            updateControls(view);
        }
    }
}

async function pinCurrentImage(view) {
    if (!view.image || view.outputBusy) return;
    if (!window.__TAURI__?.core?.invoke) {
        status(view, '置顶贴图仅在桌面版可用', 'warning');
        return;
    }
    commitInlineText(view);
    view.outputBusy = true;
    updateControls(view);
    const generation = view.captureGeneration;
    let canvas;
    try {
        canvas = exportedCanvas(view, 1, { transparent: true });
        const dataUrl = await canvasToDataUrlAsync(canvas, 'image/png');
        await invoke('pin_screenshot', { dataUrl, title: view.imageName || 'DtKit 贴图' });
        if (alive(view) && generation === view.captureGeneration) {
            status(view, '已将当前成品钉在桌面置顶', 'success');
        }
    } catch (error) {
        if (alive(view) && generation === view.captureGeneration) {
            status(view, `贴图失败：${String(error?.message || error)}`, 'error');
        }
    } finally {
        if (canvas) { canvas.width = 1; canvas.height = 1; }
        if (alive(view)) {
            view.outputBusy = false;
            updateControls(view);
        }
    }
}

async function recognize(view) {
    if (!view.image || view.ocrBusy) return;
    if (!window.__TAURI__?.core?.invoke) {
        status(view, '本地文字识别需要 Windows 桌面版', 'warning');
        return;
    }
    commitInlineText(view);
    const job = ++view.ocrGeneration;
    const generation = view.captureGeneration;
    view.ocrBusy = true;
    updateControls(view);
    status(view, '正在本地识别画面中的文字…');
    let canvas;
    try {
        canvas = exportedCanvas(view, 1);
        const dataUrl = await canvasToDataUrlAsync(canvas, 'image/png');
        const result = await invoke('recognize_screenshot_text', { dataUrl });
        if (!alive(view) || job !== view.ocrGeneration || generation !== view.captureGeneration) return;
        const text = typeof result === 'string' ? result : result?.text || '';
        view.el.captureOcrText.value = text;
        view.el.captureOcrPanel.hidden = false;
        status(
            view,
            text ? '识别完成，可编辑或复制文字' : '未识别到文字，试试更清晰的截图',
            text ? 'success' : 'warning',
        );
    } catch (error) {
        if (alive(view) && job === view.ocrGeneration) {
            status(view, `识别失败：${String(error.message || error)}`, 'error');
        }
    } finally {
        if (canvas) { canvas.width = 1; canvas.height = 1; }
        if (alive(view)) {
            view.ocrBusy = false;
            updateControls(view);
        }
    }
}

/* ==========================================================================
   Menus & Keyboard
   ========================================================================== */

function closeMenus(view, except) {
    view.root.querySelectorAll('.capture-tool-menu').forEach(menu => {
        if (menu.id === except) return;
        menu.hidden = true;
        view.root.querySelector(`[aria-controls="${menu.id}"]`)?.setAttribute('aria-expanded', 'false');
    });
}

function toggleMenu(view, menuId, triggerId) {
    const menu = view.el[menuId];
    const trigger = view.el[triggerId];
    if (!menu || !trigger) return;
    const open = menu.hidden;
    closeMenus(view, open ? menuId : null);
    menu.hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
    if (!open) return;
    const rect = trigger.getBoundingClientRect();
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    menu.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, rect.left))}px`;
    menu.style.top = `${Math.max(8, Math.min(innerHeight - height - 8, rect.bottom + 8))}px`;
}

function adjustStrokeStep(view, delta) {
    const next = clamp(view.size + delta, 2, 40);
    if (next === view.size) return;
    view.size = next;
    applyProperty(view, { size: view.size }, { immediate: true });
    finishProperty(view);
}

function keyboard(view, event) {
    if (event.defaultPrevented) return;
    if (view.comparing) {
        if (event.key === 'Escape') {
            view.comparing = null;
            renderBase(view);
        }
        event.preventDefault();
        event.stopPropagation();
        return;
    }
    if (event.isComposing || event.target.closest('input,textarea,select,[contenteditable="true"]') || view.root.querySelector('dialog[open]')) return;
    if (event.target.closest('button') && (event.key === ' ' || event.key === 'Enter')) return;
    const key = event.key.toLowerCase();
    const command = event.ctrlKey || event.metaKey;
    if (command && key === 'z') { event.preventDefault(); undo(view, event.shiftKey); return; }
    if (command && key === 'y') { event.preventDefault(); undo(view, true); return; }
    if (command && key === 's') { event.preventDefault(); void output(view); return; }
    if (command && key === 'c') { event.preventDefault(); void output(view, true); return; }
    if (command && key === 'd') { event.preventDefault(); duplicateSelected(view); return; }
    if (command && key === 'o') { event.preventDefault(); view.el.captureFile.click(); return; }
    if (event.key === ' ' && !event.repeat) {
        event.preventDefault();
        view.spacePressed = true;
        view.el.captureStage.dataset.panReady = 'true';
    }
    if (event.key === 'Escape') {
        const consumed = view.captureBusy || view.mode === 'crop' || view.selectedId || view.drag || view.root.querySelector('.capture-tool-menu:not([hidden])');
        if (consumed) { event.preventDefault(); event.stopPropagation(); }
        closeMenus(view);
        if (view.captureBusy) cancelCapture(view);
        else if (view.mode === 'crop') selectMode(view, 'select');
        else { view.drag = null; view.active = null; view.selectedId = null; renderBase(view); }
    }
    if (view.captureBusy || view.loading) return;
    if (event.key === 'Enter' && view.mode === 'crop') { event.preventDefault(); applyCrop(view); }
    if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); deleteSelected(view); }
    if (!command && !event.altKey && (KEYS[key] || key === 'o')) { event.preventDefault(); selectMode(view, KEYS[key] || 'ellipse'); }
    if (!command && (key === '+' || key === '=' || key === '-')) {
        event.preventDefault();
        changeZoom(view, view.zoom * (key === '-' ? 0.8 : 1.25), null, viewportCallbacks(view));
    }
    if (!command && key === '0') fitZoom(view, true, viewportCallbacks(view));
    if (!command && key === '1') changeZoom(view, 1, null, viewportCallbacks(view));
    if (!command && (event.key === '[' || event.key === ']')) {
        event.preventDefault();
        adjustStrokeStep(view, event.key === ']' ? 2 : -2);
    }
    if (view.mode === 'select' && view.selectedId && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
        event.preventDefault();
        const step = event.shiftKey ? 10 : 1;
        const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
        const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
        commit(view, {
            ...view.doc,
            objects: view.doc.objects.map(object => (object.id === view.selectedId ? translateObject(object, dx, dy) : object)),
        });
    }
}

/* ==========================================================================
   Event Wiring & Tool Lifecycle
   ========================================================================== */

function bindEvents(view) {
    const { signal } = view.controller;
    const on = (id, type, callback, options) => view.el[id]?.addEventListener(type, callback, { signal, ...options });
    const stage = view.el.captureStage;
    const cb = viewportCallbacks(view);

    bindComparison(view);
    mountSegmentedControl(view.root.querySelector('.capture-tools'), { signal });
    on('captureOverlay', 'pointerdown', event => pointerDown(view, event));
    on('captureOverlay', 'pointermove', event => pointerMove(view, event));
    on('captureOverlay', 'pointerup', event => pointerUp(view, event));
    on('captureOverlay', 'pointercancel', event => pointerUp(view, event, true));
    on('captureOverlay', 'pointerleave', () => {
        view.el.captureBrushCursor.hidden = true;
        if (view.hoveredId) {
            view.hoveredId = null;
            scheduleOverlay(view);
        }
    });
    on('captureOverlay', 'dblclick', event => {
        if (view.mode !== 'select') return;
        const point = canvasPoint(view, event);
        const object = [...view.doc.objects].reverse().find(item => item.type === 'text' && hitTestObject(item, point, 6 / view.zoom));
        if (object) {
            event.preventDefault();
            startInlineText(view, point, object);
        }
    });

    stage.addEventListener('pointerdown', event => beginPan(view, event), { signal, capture: true });
    on('captureStage', 'pointermove', event => movePan(view, event));
    on('captureStage', 'pointerup', () => endPan(view));
    on('captureStage', 'pointercancel', () => endPan(view));
    stage.addEventListener('wheel', event => {
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        changeZoom(view, view.zoom * Math.exp(-event.deltaY * 0.002), event, cb);
    }, { signal, passive: false });

    view.root.querySelectorAll('[data-capture-mode]').forEach(button => {
        button.addEventListener('click', () => selectMode(view, button.dataset.captureMode), { signal });
    });

    // Keep inline text editing alive when picking colors or text styles.
    view.root.querySelectorAll('[data-capture-color], [data-text-style]').forEach(button => {
        button.addEventListener('pointerdown', event => {
            if (view.textEdit) event.preventDefault();
        }, { signal });
    });

    view.root.querySelectorAll('[data-shape-style]').forEach(button => {
        button.addEventListener('click', () => {
            view.fill = button.dataset.shapeStyle;
            applyProperty(view, { fill: view.fill === 'fill' }, { immediate: true });
            finishProperty(view);
        }, { signal });
    });

    view.root.querySelectorAll('[data-stroke-dash]').forEach(button => {
        button.addEventListener('click', () => {
            view.dashed = button.dataset.strokeDash === 'dashed';
            applyProperty(view, { dashed: view.dashed }, { immediate: true });
            finishProperty(view);
        }, { signal });
    });

    view.root.querySelectorAll('[data-arrow-style]').forEach(button => {
        button.addEventListener('click', () => {
            view.arrowStyle = button.dataset.arrowStyle;
            applyProperty(view, { arrowStyle: view.arrowStyle }, { immediate: true });
            finishProperty(view);
        }, { signal });
    });

    view.root.querySelectorAll('[data-text-style]').forEach(button => {
        button.addEventListener('click', () => {
            view.textStyle = button.dataset.textStyle;
            applyProperty(view, { textStyle: view.textStyle }, { immediate: true });
            finishProperty(view);
        }, { signal });
    });

    view.root.querySelectorAll('[data-capture-color]').forEach(button => {
        button.addEventListener('click', () => {
            view.color = button.dataset.captureColor;
            applyProperty(view, { color: view.color }, { immediate: true });
            finishProperty(view);
        }, { signal });
    });

    on('captureColor', 'input', event => {
        view.color = event.target.value;
        applyProperty(view, { color: view.color });
    });
    on('captureColor', 'change', () => finishProperty(view));

    on('captureSize', 'input', event => {
        view.size = Number(event.target.value);
        applyProperty(view, { size: view.size });
    });
    on('captureSize', 'change', () => finishProperty(view));

    on('captureCornerRadius', 'input', event => {
        view.doc = { ...view.doc, cornerRadius: Number(event.target.value) };
        view.el.captureCornerRadiusValue.textContent = `${view.doc.cornerRadius} px`;
        scheduleBase(view);
    });
    on('captureCornerRadius', 'change', () => finishProperty(view));

    on('captureBeautifyPadding', 'input', event => {
        updateBeautifier(view, { padding: Number(event.target.value) });
    });
    on('captureBeautifyPadding', 'change', event => {
        updateBeautifier(view, { padding: Number(event.target.value) }, { commitNow: true });
    });
    on('captureBeautifyShadow', 'change', event => {
        updateBeautifier(view, { shadow: event.target.checked }, { commitNow: true });
    });
    view.root.querySelectorAll('[data-backdrop]').forEach(button => {
        button.addEventListener('click', () => {
            updateBeautifier(view, { backdrop: button.dataset.backdrop }, { commitNow: true });
        }, { signal });
    });
    view.root.querySelectorAll('[data-beautify-preset]').forEach(button => {
        button.addEventListener('click', () => {
            applyPreset(view, button.dataset.beautifyPreset);
        }, { signal });
    });
    on('captureSaveDefaultBeautifier', 'click', () => {
        if (!view.image) return;
        if (saveDefaultBeautifier(view.doc)) {
            syncBeautifierControls(view);
            status(view, '已将当前美化和水印样式设为默认', 'success');
        }
    });
    on('captureResetDefaultBeautifier', 'click', () => {
        clearDefaultBeautifier();
        syncBeautifierControls(view);
        status(view, '已清除默认美化样式');
    });
    on('captureWatermarkText', 'input', event => {
        updateWatermark(view, { text: event.target.value });
    });
    on('captureWatermarkText', 'change', event => {
        updateWatermark(view, { text: event.target.value }, { commitNow: true });
    });
    on('captureWatermarkMode', 'change', event => {
        updateWatermark(view, { mode: event.target.value }, { commitNow: true });
    });
    on('captureWatermarkOpacity', 'input', event => {
        updateWatermark(view, { opacity: Number(event.target.value) / 100 });
    });
    on('captureWatermarkOpacity', 'change', event => {
        updateWatermark(view, { opacity: Number(event.target.value) / 100 }, { commitNow: true });
    });

    on('captureRotateCw', 'click', () => void applyImageTransform(view, 'rotate-cw'));
    on('captureFlipH', 'click', () => void applyImageTransform(view, 'flip-h'));
    on('captureFlipV', 'click', () => void applyImageTransform(view, 'flip-v'));
    on('captureExportFormat', 'change', () => updateControls(view));
    on('captureRevealFile', 'click', () => {
        if (view.lastSavedPath) void revealSavedFile(view.lastSavedPath);
    });

    on('captureInlineText', 'input', () => positionText(view));
    on('captureInlineText', 'blur', () => commitInlineText(view));
    on('captureInlineText', 'keydown', event => {
        if (event.isComposing) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            commitInlineText(view, true);
        }
        if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            commitInlineText(view);
        }
    });

    on('captureUndo', 'click', () => undo(view));
    on('captureRedo', 'click', () => undo(view, true));
    on('captureDelete', 'click', () => deleteSelected(view));
    on('captureDuplicate', 'click', () => duplicateSelected(view));
    on('captureBringFront', 'click', () => reorderSelected(view, true));
    on('captureSendBack', 'click', () => reorderSelected(view, false));
    on('captureCropApply', 'click', () => applyCrop(view));
    on('captureCropCancel', 'click', () => selectMode(view, 'select'));
    on('captureCropReset', 'click', () => applyCrop(view, true));
    on('captureClear', 'click', () => clearCapture(view));
    on('captureAgain', 'click', () => void capture(view));
    on('capturePin', 'click', () => void pinCurrentImage(view));
    on('captureCopy', 'click', () => { view.outputJob = output(view, true); });
    on('captureSave', 'click', () => { view.outputJob = output(view); });
    on('captureImport', 'click', () => view.el.captureFile.click());
    on('captureFile', 'change', event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        view.imageJob = loadImage(view, file);
    });
    on('captureEmptyLong', 'click', () => view.el.captureLongDialog.showModal());

    on('captureCanvasTrigger', 'click', () => toggleMenu(view, 'captureCanvasMenu', 'captureCanvasTrigger'));
    on('captureOptionsTrigger', 'click', () => toggleMenu(view, 'captureOptionsMenu', 'captureOptionsTrigger'));
    on('captureShapeOptionsTrigger', 'click', () => toggleMenu(view, 'captureShapeMenu', 'captureShapeOptionsTrigger'));
    on('captureZoomOut', 'click', () => changeZoom(view, view.zoom / 1.25, null, cb));
    on('captureZoomIn', 'click', () => changeZoom(view, view.zoom * 1.25, null, cb));
    on('captureZoomFit', 'click', () => fitZoom(view, true, cb));
    on('captureZoomToggle', 'click', () => toggleZoomActualOrFit(view, cb));

    on('captureLong', 'click', () => { closeMenus(view); view.el.captureLongDialog.showModal(); });
    on('captureLongCancel', 'click', () => view.el.captureLongDialog.close());
    view.root.querySelectorAll('[data-long-direction]').forEach(button => {
        button.addEventListener('click', () => {
            view.longDirection = button.dataset.longDirection;
            view.root.querySelectorAll('[data-long-direction]').forEach(item => {
                item.classList.toggle('is-active', item === button);
                item.setAttribute('aria-pressed', String(item === button));
            });
        }, { signal });
    });
    on('captureLongMode', 'change', () => {
        view.el.captureLongNote.textContent = view.el.captureLongMode.value === 'manual'
            ? '将鼠标放在选区内，自行缓慢向下（横向时向右）滚动，每次保留至少半屏重叠并稍停。Enter 完成，Esc 取消；10 分钟或达到段数上限时结束。'
            : '开始后自动滚动所选区域；到达末端或内容不再变化时结束，Esc 取消。请让目标窗口保持可见。';
    });
    on('captureLongStart', 'click', () => {
        view.el.captureLongDialog.close();
        void capture(view, {
            longDirection: view.longDirection,
            longMode: view.el.captureLongMode.value,
            maxSegments: clamp(Number(view.el.captureLongSegments.value) || 12, 2, 20),
        });
    });

    on('captureOcr', 'click', () => void recognize(view));
    on('captureOcrClose', 'click', () => { view.el.captureOcrPanel.hidden = true; });
    on('captureOcrCopy', 'click', async () => {
        const text = view.el.captureOcrText.value;
        try {
            await navigator.clipboard.writeText(text);
            status(view, '文字已复制', 'success');
        } catch (error) {
            status(view, `文字复制失败：${String(error.message || error)}`, 'error');
        }
    });
    on('captureHelp', 'click', () => view.el.captureHelpDialog.showModal());

    view.root.addEventListener('dragover', event => {
        if ([...event.dataTransfer.types].includes('Files')) {
            event.preventDefault();
            view.root.classList.add('is-dragover');
        }
    }, { signal });
    view.root.addEventListener('dragleave', event => {
        if (!view.root.contains(event.relatedTarget)) view.root.classList.remove('is-dragover');
    }, { signal });
    view.root.addEventListener('drop', event => {
        event.preventDefault();
        view.root.classList.remove('is-dragover');
        const files = [...event.dataTransfer.files];
        view.imageJob = loadImage(view, files.find(file => file.type.startsWith('image/')) || files[0]);
    }, { signal });

    document.addEventListener('paste', event => {
        if (event.target.closest('input,textarea,[contenteditable="true"]')) return;
        const file = [...event.clipboardData.files].find(item => item.type.startsWith('image/'));
        if (file) {
            event.preventDefault();
            view.imageJob = loadImage(view, file);
        }
    }, { signal });

    document.addEventListener('pointerdown', event => {
        if (!event.target.closest('.capture-tool-group')) closeMenus(view);
    }, { signal });
    document.addEventListener('keydown', event => keyboard(view, event), { signal });
    document.addEventListener('keyup', event => {
        if (event.key === ' ') {
            view.spacePressed = false;
            stage.dataset.panReady = 'false';
            endPan(view);
        }
    }, { signal });
    window.addEventListener('blur', () => {
        view.spacePressed = false;
        stage.dataset.panReady = 'false';
        endPan(view);
        view.el.captureBrushCursor.hidden = true;
        if (view.drag) {
            view.active = null;
            view.drag = null;
            renderBase(view);
        }
    }, { signal });
    window.addEventListener('dtkit:power-state', event => {
        if (event.detail?.suspended) {
            view.comparing = null;
            view.active = null;
            view.drag = null;
            view.spacePressed = false;
            endPan(view);
            commitInlineText(view);
            renderBase(view);
        }
    }, { signal });
}

async function init() {
    destroy();
    const root = document.querySelector('.capture-shell');
    if (!root) return;
    const doc = { objects: [], crop: { x: 0, y: 0, width: 1, height: 1 }, cornerRadius: 0 };
    const view = {
        root,
        el: cacheNodes(root),
        controller: new AbortController(),
        doc,
        history: new History(doc),
        image: null,
        imageUrl: null,
        imageName: null,
        assetId: null,
        lastSavedPath: null,
        mode: 'pen',
        color: '#cf6c43',
        size: 5,
        fill: 'outline',
        dashed: false,
        arrowStyle: 'open',
        textStyle: 'plain',
        zoom: 1,
        zoomMode: 'fit',
        captureGeneration: 0,
        ocrGeneration: 0,
        captureBusy: false,
        outputBusy: false,
        ocrBusy: false,
        loading: false,
        nativeReady: false,
        pendingCapture: null,
        active: null,
        drag: null,
        selectedId: null,
        hoveredId: null,
        cropDraft: null,
        textEdit: null,
        pan: null,
        spacePressed: false,
        renderFrame: 0,
        baseFrame: 0,
        zoomFrame: 0,
        longDirection: 'vertical',
        assetJob: Promise.resolve(),
        imageJob: Promise.resolve(),
        outputJob: Promise.resolve(),
    };
    currentView = view;
    bindEvents(view);
    selectMode(view, 'pen');
    view.observer = new ResizeObserver(() => {
        if (alive(view) && view.zoomMode === 'fit') fitZoom(view, false, viewportCallbacks(view));
    });
    view.observer.observe(view.el.captureStage);
    void refreshRecentStrip(view);

    if (window.__TAURI__?.event?.listen) {
        try {
            const unlisten = await window.__TAURI__.event.listen('screen-region-captured', event => {
                if (!alive(view) || !view.pendingCapture || event.payload?.requestId !== view.pendingCapture.requestId) return;
                const pending = view.pendingCapture;
                view.pendingCapture = null;
                pending.resolve(event.payload.cancelled ? null : event.payload.capture || null);
            });
            if (!alive(view)) {
                unlisten?.();
                return;
            }
            view.unlisten = unlisten;
            view.nativeReady = true;
        } catch (error) {
            if (alive(view)) status(view, `截图通道暂不可用，可导入图片：${String(error.message || error)}`, 'warning');
        }
    } else {
        status(view, '可导入、拖入或粘贴图片；屏幕截图需使用桌面版');
    }
    if (!alive(view)) return;
    updateControls(view);
    if (isQuickHost() && view.nativeReady) {
        const action = new URLSearchParams(location.search).get('captureAction');
        if (action === 'long') {
            void capture(view, {
                longDirection: view.longDirection,
                longMode: view.el.captureLongMode?.value || 'manual',
                maxSegments: clamp(Number(view.el.captureLongSegments?.value) || 12, 2, 20),
            });
        } else {
            void capture(view);
        }
    }
}

function serialize() {
    const view = currentView;
    if (!view) return null;
    return {
        version: 2,
        assetId: view.assetId,
        imageName: view.imageName,
        document: clone(view.doc),
        mode: view.mode,
        color: view.color,
        size: view.size,
        fill: view.fill,
        dashed: view.dashed,
        arrowStyle: view.arrowStyle,
        textStyle: view.textStyle,
        textEdit: view.textEdit ? { ...clone(view.textEdit), text: view.el.captureInlineText.value.slice(0, 2000) } : null,
        cropDraft: view.cropDraft ? clone(view.cropDraft) : null,
        ocr: { open: !view.el.captureOcrPanel.hidden, text: view.el.captureOcrText.value.slice(0, 50000) },
        exportScale: view.el.captureExportScale.value,
        exportFormat: view.el.captureExportFormat?.value || 'png',
        delay: view.el.captureDelay.value,
        zoom: view.zoom,
        zoomMode: view.zoomMode,
    };
}

async function restore(snapshot) {
    const view = currentView;
    if (!view || snapshot?.version !== 2) return;
    cancelCapture(view);
    let generation = ++view.captureGeneration;
    view.loading = false;
    const ownsRestore = () => alive(view) && generation === view.captureGeneration;

    if (typeof snapshot.color === 'string' && /^#[\da-f]{6}$/i.test(snapshot.color)) {
        view.color = snapshot.color;
    }
    view.size = clamp(Number(snapshot.size) || 5, 2, 40);
    view.fill = snapshot.fill === 'fill' ? 'fill' : 'outline';
    view.dashed = Boolean(snapshot.dashed);
    view.arrowStyle = snapshot.arrowStyle === 'filled' ? 'filled' : 'open';
    view.textStyle = ['plain', 'badge', 'outline'].includes(snapshot.textStyle) ? snapshot.textStyle : 'plain';
    if (['1', '2'].includes(snapshot.exportScale)) view.el.captureExportScale.value = snapshot.exportScale;
    if (['png', 'jpeg', 'webp'].includes(snapshot.exportFormat) && view.el.captureExportFormat) {
        view.el.captureExportFormat.value = snapshot.exportFormat;
    }
    if (['0', '3', '5', '10'].includes(snapshot.delay)) view.el.captureDelay.value = snapshot.delay;
    syncStyleControls(view);

    if (snapshot.assetId) {
        try {
            const file = await readImage(snapshot.assetId);
            if (!ownsRestore()) return;
            if (!file) {
                status(view, '原图缓存已过期，请重新导入图片', 'warning');
                updateControls(view);
                return;
            }
            const loading = loadImage(view, file, { assetId: snapshot.assetId, document: snapshot.document });
            generation = view.captureGeneration;
            if (!await loading || !ownsRestore()) return;
        } catch {
            if (ownsRestore()) {
                status(view, '无法恢复原图，请重新导入图片', 'warning');
                updateControls(view);
            }
            return;
        }
    }
    if (!ownsRestore()) return;
    selectMode(view, MODES.has(snapshot.mode) ? snapshot.mode : 'pen');
    if (view.image && view.mode === 'crop' && snapshot.cropDraft) {
        view.cropDraft = sanitizeDocument({ crop: snapshot.cropDraft }, view.image.width, view.image.height).crop;
        renderOverlay(view);
    }
    if (view.image && snapshot.textEdit?.type === 'text') {
        const draft = sanitizeDocument({ objects: [{ ...snapshot.textEdit, text: 'draft' }] }, view.image.width, view.image.height).objects[0];
        if (draft) {
            draft.text = String(snapshot.textEdit.text || '').slice(0, 2000);
            startInlineText(view, draft, draft);
        }
    }
    if (view.image && snapshot.ocr?.open) {
        view.el.captureOcrText.value = String(snapshot.ocr.text || '').slice(0, 50000);
        view.el.captureOcrPanel.hidden = false;
    }
    if (view.image && snapshot.zoomMode === 'manual') {
        changeZoom(view, Number(snapshot.zoom) || 1, null, viewportCallbacks(view));
    }
}

async function flush() {
    const view = currentView;
    if (!view) return;
    commitInlineText(view);
    await Promise.allSettled([view.imageJob, view.assetJob, view.outputJob]);
}

function destroy() {
    const view = currentView;
    if (!view) return;
    cancelCapture(view);
    view.captureGeneration += 1;
    view.ocrGeneration++;
    view.controller.abort();
    view.observer?.disconnect();
    view.unlisten?.();
    cancelAnimationFrame(view.renderFrame);
    cancelAnimationFrame(view.baseFrame);
    cancelAnimationFrame(view.zoomFrame);
    releaseBackground(view);
    view.root.querySelectorAll('canvas').forEach(canvas => { canvas.width = canvas.height = 1; });
    currentView = null;
}

registerTool({
    id: 'screenshot-annotator',
    name: '截图与标注',
    icon: 'ri-screenshot-2-line',
    colorClass: 'tool-card__icon--orange',
    category: 'design',
    status: 'ready',
    description: '区域与长截图、智能吸附、模糊聚焦、画布美化、图片变换、本地 OCR 与多格式导出。',
    template,
    init,
    destroy,
    serialize,
    restore,
    flush,
});
