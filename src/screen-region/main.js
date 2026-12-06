const invoke = (...args) => globalThis.window?.__TAURI__?.core?.invoke?.(...args);

const canvas = document.getElementById('regionCanvas');
const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
const annotCanvas = document.getElementById('regionAnnotCanvas');
const annotContext = annotCanvas.getContext('2d');
const snapGuide = document.getElementById('regionSnapGuide');
const snapLabel = document.getElementById('regionSnapLabel');
const selectionElement = document.getElementById('regionSelection');
const dragBadge = document.getElementById('regionDragBadge');
const loupeElement = document.getElementById('regionLoupe');
const loupeCanvas = document.getElementById('regionLoupeCanvas');
const loupeContext = loupeCanvas.getContext('2d', { alpha: false });
const loupeCoords = document.getElementById('regionLoupeCoords');
const loupeSwatch = document.getElementById('regionLoupeSwatch');
const loupeHex = document.getElementById('regionLoupeHex');
const topbar = document.getElementById('regionTopbar');
const toolbar = document.getElementById('regionToolbar');
const sizeElement = document.getElementById('regionSize');
const radiusInput = document.getElementById('regionRadius');
const radiusValue = document.getElementById('regionRadiusValue');
const shadowInput = document.getElementById('regionShadow');
const colorInput = document.getElementById('regionColor');
const strokeInput = document.getElementById('regionStrokeSize');
const strokeValue = document.getElementById('regionStrokeValue');
const inlineText = document.getElementById('regionInlineText');
const brushCursor = document.getElementById('regionBrushCursor');
const toastElement = document.getElementById('regionToast');
const hint = document.getElementById('regionHint');
const loadingElement = document.getElementById('regionLoading');
const undoButton = document.getElementById('regionUndo');
const redoButton = document.getElementById('regionRedo');
const longMenu = document.getElementById('regionLongMenu');
const longTrigger = document.getElementById('regionLong');
const longModeSelect = document.getElementById('regionLongMode');
const quickPinButton = document.getElementById('regionQuickPin');
const quickCopyButton = document.getElementById('regionQuickCopy');
const quickSaveButton = document.getElementById('regionQuickSave');

const MIN_REGION_SIZE = 12;
const CLICK_DRAG_THRESHOLD = 4;
const PANEL_GAP = 10;
const VIEWPORT_PADDING = 10;
const SHADOW_PADDING = 22;
const MAX_ANNOTATIONS = 200;
const MAX_PEN_POINTS = 4000;
const LOUPE_GRID = 11;
const LOUPE_CELL = 12;

const mosaicBuffer = document.createElement('canvas');
const mosaicContext = mosaicBuffer.getContext('2d', { alpha: false });
const blurBuffer = document.createElement('canvas');
const blurContext = blurBuffer.getContext('2d', { alpha: false });
const sampleComposite = document.createElement('canvas');
const sampleCompositeContext = sampleComposite.getContext('2d', { alpha: false });

const controller = new AbortController();
const { signal } = controller;

let image = null;
let imageObjectUrl = null;
let captureSource = null;
let selection = null;
let snapCandidate = null;
let interaction = null;
let activeTool = 'move';
let annotations = [];
let draftAnnotation = null;
let finishing = false;
let renderQueued = false;
let panelPositionQueued = false;
let loupeQueued = false;
let latestPointer = null;
let latestHex = '#000000';
let toastTimer = null;
let undoStack = [];
let redoStack = [];

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const pointInSelection = (x, y) => selection
    && x >= selection.left && x <= selection.left + selection.width
    && y >= selection.top && y <= selection.top + selection.height;

function sourceScale() {
    return {
        x: canvas.width / Math.max(1, innerWidth),
        y: canvas.height / Math.max(1, innerHeight),
    };
}

function normalizeBox(startX, startY, endX, endY) {
    const left = Math.min(startX, endX);
    const top = Math.min(startY, endY);
    return { left, top, width: Math.abs(endX - startX), height: Math.abs(endY - startY) };
}

function pixelSize(region = selection) {
    if (!region) return { width: 0, height: 0 };
    const scale = sourceScale();
    return {
        width: Math.max(1, Math.round(region.width * scale.x)),
        height: Math.max(1, Math.round(region.height * scale.y)),
    };
}

function showHudToast(message) {
    if (!toastElement) return;
    toastElement.textContent = message;
    toastElement.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastElement.hidden = true; }, 1600);
}

const snapshot = () => ({ selection: selection ? { ...selection } : null, annotations: annotations.slice() });

function recordHistory(before = snapshot()) {
    undoStack.push(before);
    let points = 0;
    for (let index = undoStack.length - 1; index >= 0; index -= 1) {
        points += undoStack[index].annotations.reduce((sum, object) => sum + (object.points?.length || 1), 0);
        if (points > 120000 && index > 0) { undoStack.splice(0, index); break; }
    }
    if (undoStack.length > 40) undoStack.shift();
    redoStack = [];
    updateUndo();
}

function travelHistory(redo = false) {
    if (interaction || !inlineText.hidden || finishing) return;
    const from = redo ? redoStack : undoStack;
    if (!from.length) return;
    (redo ? undoStack : redoStack).push(snapshot());
    const next = from.pop();
    selection = next.selection ? { ...next.selection } : null;
    annotations = next.annotations.slice();
    updateUndo();
    renderSelection();
    queueRender();
}

function updateUndo() {
    undoButton.disabled = undoStack.length === 0;
    redoButton.disabled = redoStack.length === 0;
}

function roundedPath(ctx, x, y, width, height, radius) {
    const safeRadius = clamp(radius, 0, Math.min(width, height) / 2);
    ctx.beginPath();
    if (ctx.roundRect) {
        ctx.roundRect(x, y, width, height, safeRadius);
    } else {
        ctx.moveTo(x + safeRadius, y);
        ctx.arcTo(x + width, y, x + width, y + height, safeRadius);
        ctx.arcTo(x + width, y + height, x, y + height, safeRadius);
        ctx.arcTo(x, y + height, x, y, safeRadius);
        ctx.arcTo(x, y, x + width, y, safeRadius);
        ctx.closePath();
    }
}

/* ==========================================================================
   Smart Window Snapping
   ========================================================================== */

function findSnapWindow(clientX, clientY) {
    const windows = captureSource?.windows;
    if (!Array.isArray(windows) || !windows.length) return null;
    const scale = sourceScale();
    const physicalX = captureSource.x + clientX * scale.x;
    const physicalY = captureSource.y + clientY * scale.y;
    for (const win of windows) {
        if (
            physicalX >= win.x && physicalX <= win.x + win.width
            && physicalY >= win.y && physicalY <= win.y + win.height
        ) {
            const left = clamp((win.x - captureSource.x) / scale.x, 0, innerWidth);
            const top = clamp((win.y - captureSource.y) / scale.y, 0, innerHeight);
            const right = clamp((win.x + win.width - captureSource.x) / scale.x, 0, innerWidth);
            const bottom = clamp((win.y + win.height - captureSource.y) / scale.y, 0, innerHeight);
            const width = right - left;
            const height = bottom - top;
            if (width >= MIN_REGION_SIZE && height >= MIN_REGION_SIZE) {
                return { left, top, width, height, physWidth: win.width, physHeight: win.height };
            }
        }
    }
    return null;
}

function renderSnapGuide(rect) {
    snapCandidate = rect;
    if (!rect || selection || finishing) {
        snapGuide.hidden = true;
        return;
    }
    snapGuide.hidden = false;
    snapGuide.style.transform = `translate3d(${Math.round(rect.left)}px,${Math.round(rect.top)}px,0)`;
    snapGuide.style.width = `${Math.round(rect.width)}px`;
    snapGuide.style.height = `${Math.round(rect.height)}px`;
    snapLabel.textContent = `窗口 ${rect.physWidth} × ${rect.physHeight}`;
}

/* ==========================================================================
   Pixel Magnifier Loupe & Color Eyedropper
   ========================================================================== */

function hideLoupe() {
    loupeElement.hidden = true;
}

function queueLoupeUpdate(clientX, clientY, altKey = false) {
    latestPointer = { x: clientX, y: clientY, altKey };
    if (loupeQueued) return;
    loupeQueued = true;
    requestAnimationFrame(renderLoupeFrame);
}

function renderLoupeFrame() {
    loupeQueued = false;
    if (!image || finishing || !latestPointer || !inlineText.hidden) {
        hideLoupe();
        return;
    }
    const { x, y } = latestPointer;
    const isSelectingOrResizing = interaction?.kind === 'select' || interaction?.kind === 'resize';
    const isIdleHover = !selection && !interaction;
    if (!isSelectingOrResizing && !isIdleHover) {
        hideLoupe();
        return;
    }
    const scale = sourceScale();
    const sx = clamp(Math.floor(x * scale.x), 0, Math.max(0, canvas.width - 1));
    const sy = clamp(Math.floor(y * scale.y), 0, Math.max(0, canvas.height - 1));
    const half = Math.floor(LOUPE_GRID / 2);

    loupeContext.fillStyle = '#0d1017';
    loupeContext.fillRect(0, 0, loupeCanvas.width, loupeCanvas.height);
    loupeContext.imageSmoothingEnabled = false;

    const srcLeft = clamp(sx - half, 0, canvas.width);
    const srcTop = clamp(sy - half, 0, canvas.height);
    const srcRight = clamp(sx + half + 1, 0, canvas.width);
    const srcBottom = clamp(sy + half + 1, 0, canvas.height);
    const srcW = srcRight - srcLeft;
    const srcH = srcBottom - srcTop;
    if (srcW > 0 && srcH > 0) {
        const dstX = (srcLeft - (sx - half)) * LOUPE_CELL;
        const dstY = (srcTop - (sy - half)) * LOUPE_CELL;
        loupeContext.drawImage(canvas, srcLeft, srcTop, srcW, srcH, dstX, dstY, srcW * LOUPE_CELL, srcH * LOUPE_CELL);
    }

    // Center pixel highlight box
    loupeContext.strokeStyle = '#ffffff';
    loupeContext.lineWidth = 1.5;
    loupeContext.strokeRect(half * LOUPE_CELL + 0.75, half * LOUPE_CELL + 0.75, LOUPE_CELL - 1.5, LOUPE_CELL - 1.5);

    const pixel = context.getImageData(sx, sy, 1, 1).data;
    latestHex = `#${[pixel[0], pixel[1], pixel[2]].map(v => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
    loupeSwatch.style.setProperty('--loupe-color', latestHex);
    loupeHex.textContent = latestHex;
    if (selection && isSelectingOrResizing) {
        const dims = pixelSize();
        loupeCoords.textContent = `${dims.width} × ${dims.height}  (${sx}, ${sy})`;
    } else {
        loupeCoords.textContent = `X ${sx}  Y ${sy}`;
    }

    loupeElement.hidden = false;
    const loupeW = loupeElement.offsetWidth || 146;
    const loupeH = loupeElement.offsetHeight || 198;
    const offset = 20;
    let lx = x + offset;
    let ly = y + offset;
    if (lx + loupeW > innerWidth - VIEWPORT_PADDING) lx = x - loupeW - offset;
    if (ly + loupeH > innerHeight - VIEWPORT_PADDING) ly = y - loupeH - offset;
    lx = clamp(lx, VIEWPORT_PADDING, Math.max(VIEWPORT_PADDING, innerWidth - loupeW - VIEWPORT_PADDING));
    ly = clamp(ly, VIEWPORT_PADDING, Math.max(VIEWPORT_PADDING, innerHeight - loupeH - VIEWPORT_PADDING));
    loupeElement.style.transform = `translate3d(${Math.round(lx)}px,${Math.round(ly)}px,0)`;
}

/* ==========================================================================
   Floating Panels & Selection Overlay
   ========================================================================== */

function placeFloatingPanel(element, preferredX, preferredY) {
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const x = clamp(preferredX, VIEWPORT_PADDING, Math.max(VIEWPORT_PADDING, innerWidth - width - VIEWPORT_PADDING));
    const y = clamp(preferredY, VIEWPORT_PADDING, Math.max(VIEWPORT_PADDING, innerHeight - height - VIEWPORT_PADDING));
    element.style.transform = `translate3d(${Math.round(x)}px,${Math.round(y)}px,0)`;
    return { x, y, width, height };
}

function positionPanels() {
    panelPositionQueued = false;
    if (!selection || topbar.hidden || toolbar.hidden) return;
    const centerX = selection.left + selection.width / 2;
    const topHeight = topbar.offsetHeight;
    const toolHeight = toolbar.offsetHeight;
    const above = selection.top - PANEL_GAP;
    const below = selection.top + selection.height + PANEL_GAP;
    let topY = above - topHeight;
    let toolY = below;
    if (topY < VIEWPORT_PADDING) topY = selection.top + PANEL_GAP;
    if (toolY + toolHeight > innerHeight - VIEWPORT_PADDING) {
        toolY = selection.top + selection.height - toolHeight - PANEL_GAP;
    }
    const topRect = placeFloatingPanel(topbar, centerX - topbar.offsetWidth / 2, topY);
    if (Math.abs(toolY - topY) < Math.max(topHeight, toolHeight)) {
        toolY = topRect.y + topRect.height + PANEL_GAP;
    }
    placeFloatingPanel(toolbar, centerX - toolbar.offsetWidth / 2, toolY);
}

function queuePositionPanels() {
    if (panelPositionQueued) return;
    panelPositionQueued = true;
    requestAnimationFrame(positionPanels);
}

function renderDragBadge() {
    const show = Boolean(selection && (interaction?.kind === 'select' || interaction?.kind === 'resize') && selection.width >= 2 && selection.height >= 2);
    dragBadge.hidden = !show;
    if (!show) return;
    const size = pixelSize();
    dragBadge.textContent = `${size.width} × ${size.height}`;
    const bx = clamp(selection.left, VIEWPORT_PADDING, Math.max(VIEWPORT_PADDING, innerWidth - (dragBadge.offsetWidth || 88) - VIEWPORT_PADDING));
    const by = selection.top >= 36 ? selection.top - 32 : selection.top + 8;
    dragBadge.style.transform = `translate3d(${Math.round(bx)}px,${Math.round(by)}px,0)`;
}

function renderSelection() {
    const hasSelection = Boolean(selection && selection.width >= 1 && selection.height >= 1);
    document.body.classList.toggle('has-selection', hasSelection);
    if (!hasSelection) {
        selectionElement.hidden = true;
        topbar.hidden = true;
        toolbar.hidden = true;
        dragBadge.hidden = true;
        return;
    }
    snapGuide.hidden = true;
    selectionElement.hidden = false;
    selectionElement.setAttribute('aria-hidden', 'false');
    selectionElement.dataset.state = interaction?.kind === 'select' ? 'selecting' : 'adjusting';
    selectionElement.classList.toggle('has-shadow', shadowInput.checked);
    selectionElement.style.transform = `translate3d(${Math.round(selection.left)}px,${Math.round(selection.top)}px,0)`;
    selectionElement.style.width = `${Math.round(selection.width)}px`;
    selectionElement.style.height = `${Math.round(selection.height)}px`;
    selectionElement.style.setProperty('--selection-radius', `${radiusInput.value}px`);
    const size = pixelSize();
    sizeElement.textContent = `${size.width} × ${size.height}`;
    renderDragBadge();
    const adjusting = selectionElement.dataset.state === 'adjusting';
    topbar.hidden = !adjusting;
    toolbar.hidden = !adjusting;
    if (adjusting) queuePositionPanels();
}

/* ==========================================================================
   Dual-Canvas Annotation Renderer (Zero 4K Background Repaint)
   ========================================================================== */

function ensureBufferSize(buffer, width, height) {
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    if (buffer.width !== w) buffer.width = w;
    if (buffer.height !== h) buffer.height = h;
}

function sampleRegionInto(targetCtx, targetW, targetH, box, scale) {
    const sx = clamp(Math.floor(box.left * scale.x), 0, Math.max(0, canvas.width - 1));
    const sy = clamp(Math.floor(box.top * scale.y), 0, Math.max(0, canvas.height - 1));
    const sw = Math.max(1, Math.min(canvas.width - sx, Math.ceil(box.width * scale.x)));
    const sh = Math.max(1, Math.min(canvas.height - sy, Math.ceil(box.height * scale.y)));
    ensureBufferSize(sampleComposite, sw, sh);
    sampleCompositeContext.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
    // Preserve annotations already rendered onto the annotation canvas beneath this privacy mark.
    sampleCompositeContext.drawImage(annotCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
    targetCtx.imageSmoothingEnabled = true;
    targetCtx.drawImage(sampleComposite, 0, 0, sw, sh, 0, 0, targetW, targetH);
}

function drawArrow(ctx, object) {
    const { x1, y1, x2, y2, color, size } = object;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.hypot(dx, dy);
    if (dist < 1) return;
    const angle = Math.atan2(dy, dx);
    const headLen = Math.min(dist * 0.55, Math.max(12, size * 3.4));
    const headWidth = headLen * 0.68;
    const shaftEnd = Math.max(0, dist - headLen * 0.72);
    const ex = x1 + Math.cos(angle) * shaftEnd;
    const ey = y1 + Math.sin(angle) * shaftEnd;

    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = size;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(ex, ey);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(
        x2 - headLen * Math.cos(angle) + (headWidth / 2) * Math.sin(angle),
        y2 - headLen * Math.sin(angle) - (headWidth / 2) * Math.cos(angle),
    );
    ctx.lineTo(
        x2 - headLen * 0.78 * Math.cos(angle),
        y2 - headLen * 0.78 * Math.sin(angle),
    );
    ctx.lineTo(
        x2 - headLen * Math.cos(angle) - (headWidth / 2) * Math.sin(angle),
        y2 - headLen * Math.sin(angle) + (headWidth / 2) * Math.cos(angle),
    );
    ctx.closePath();
    ctx.fill();
}

function drawMosaic(ctx, object) {
    const box = normalizeBox(object.x1, object.y1, object.x2, object.y2);
    if (box.width < 2 || box.height < 2) return;
    const scale = sourceScale();
    const block = Math.max(4, Math.round(object.size * 1.8));
    const mw = Math.max(1, Math.ceil(box.width / block));
    const mh = Math.max(1, Math.ceil(box.height / block));
    ensureBufferSize(mosaicBuffer, mw, mh);
    sampleRegionInto(mosaicContext, mw, mh, box, scale);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(mosaicBuffer, 0, 0, mw, mh, box.left, box.top, box.width, box.height);
    ctx.restore();
}

function drawBlur(ctx, object) {
    const box = normalizeBox(object.x1, object.y1, object.x2, object.y2);
    if (box.width < 2 || box.height < 2) return;
    const scale = sourceScale();
    const strength = Math.max(4, Math.round(object.size * 1.6));
    const downFactor = Math.max(2, Math.round(strength / 2.2));
    const bw = Math.max(2, Math.ceil((box.width * scale.x) / downFactor));
    const bh = Math.max(2, Math.ceil((box.height * scale.y) / downFactor));
    ensureBufferSize(blurBuffer, bw, bh);
    sampleRegionInto(blurContext, bw, bh, box, scale);
    ctx.save();
    ctx.beginPath();
    ctx.rect(box.left, box.top, box.width, box.height);
    ctx.clip();
    ctx.imageSmoothingEnabled = true;
    if ('filter' in ctx) ctx.filter = `blur(${Math.max(2, Math.round(strength * 0.45))}px)`;
    ctx.drawImage(blurBuffer, 0, 0, bw, bh, box.left - 4, box.top - 4, box.width + 8, box.height + 8);
    ctx.restore();
}

function drawAnnotation(ctx, object) {
    if (!object) return;
    ctx.save();
    ctx.strokeStyle = object.color;
    ctx.fillStyle = object.color;
    ctx.lineWidth = object.size;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (object.type === 'pen' || object.type === 'highlight') {
        if (object.type === 'highlight') {
            ctx.globalAlpha = 0.34;
            ctx.lineWidth = object.size * 3.6;
        }
        if (object.points.length === 1) {
            ctx.beginPath();
            ctx.arc(object.points[0].x, object.points[0].y, ctx.lineWidth / 2, 0, Math.PI * 2);
            ctx.fill();
        } else if (object.points.length > 1) {
            ctx.beginPath();
            ctx.moveTo(object.points[0].x, object.points[0].y);
            for (let index = 1; index < object.points.length; index += 1) {
                const point = object.points[index];
                const previous = object.points[index - 1];
                ctx.quadraticCurveTo(previous.x, previous.y, (previous.x + point.x) / 2, (previous.y + point.y) / 2);
            }
            const last = object.points.at(-1);
            ctx.lineTo(last.x, last.y);
            ctx.stroke();
        }
    } else if (object.type === 'rect') {
        const box = normalizeBox(object.x1, object.y1, object.x2, object.y2);
        ctx.strokeRect(box.left, box.top, box.width, box.height);
    } else if (object.type === 'ellipse') {
        const box = normalizeBox(object.x1, object.y1, object.x2, object.y2);
        ctx.beginPath();
        ctx.ellipse(box.left + box.width / 2, box.top + box.height / 2, box.width / 2, box.height / 2, 0, 0, Math.PI * 2);
        ctx.stroke();
    } else if (object.type === 'line') {
        ctx.beginPath();
        ctx.moveTo(object.x1, object.y1);
        ctx.lineTo(object.x2, object.y2);
        ctx.stroke();
    } else if (object.type === 'mask') {
        const box = normalizeBox(object.x1, object.y1, object.x2, object.y2);
        ctx.fillRect(box.left, box.top, box.width, box.height);
    } else if (object.type === 'step') {
        const radius = Math.max(12, object.size * 2.8);
        ctx.beginPath();
        ctx.arc(object.x, object.y, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = Math.max(1.5, radius / 9);
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.font = `700 ${radius * 1.05}px "Segoe UI","Microsoft YaHei",sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(object.number), object.x, object.y + 0.5);
    } else if (object.type === 'arrow') {
        drawArrow(ctx, object);
    } else if (object.type === 'text') {
        const fontSize = Math.max(14, object.size * 3.2);
        ctx.font = `700 ${fontSize}px "Segoe UI","Microsoft YaHei",sans-serif`;
        ctx.textBaseline = 'top';
        const lineHeight = Math.round(fontSize * 1.35);
        object.text.split('\n').forEach((line, index) => ctx.fillText(line, object.x, object.y + index * lineHeight));
    } else if (object.type === 'mosaic') {
        drawMosaic(ctx, object);
    } else if (object.type === 'blur') {
        drawBlur(ctx, object);
    }
    ctx.restore();
}

function renderAnnotations() {
    renderQueued = false;
    if (!image) return;
    annotContext.setTransform(1, 0, 0, 1, 0, 0);
    annotContext.clearRect(0, 0, annotCanvas.width, annotCanvas.height);
    if (!annotations.length && !draftAnnotation) return;
    const scale = sourceScale();
    annotContext.save();
    annotContext.scale(scale.x, scale.y);
    if (selection) {
        roundedPath(annotContext, selection.left, selection.top, selection.width, selection.height, Number(radiusInput.value));
        annotContext.clip();
    }
    annotations.forEach(object => drawAnnotation(annotContext, object));
    drawAnnotation(annotContext, draftAnnotation);
    annotContext.restore();
}

function queueRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(renderAnnotations);
}

/* ==========================================================================
   Tool & Annotation State
   ========================================================================== */

function annotationAtStart(type, x, y) {
    const base = { type, color: colorInput.value, size: Number(strokeInput.value) };
    if (type === 'pen' || type === 'highlight') return { ...base, points: [{ x, y }] };
    if (type === 'step') {
        const nextNum = Math.max(0, ...annotations.filter(object => object.type === 'step').map(object => object.number)) + 1;
        return { ...base, x, y, number: nextNum };
    }
    return { ...base, x1: x, y1: y, x2: x, y2: y };
}

function translateAnnotation(object, dx, dy) {
    if (object.type === 'pen' || object.type === 'highlight') {
        return { ...object, points: object.points.map(point => ({ x: point.x + dx, y: point.y + dy })) };
    }
    if (object.type === 'text' || object.type === 'step') {
        return { ...object, x: object.x + dx, y: object.y + dy };
    }
    return { ...object, x1: object.x1 + dx, y1: object.y1 + dy, x2: object.x2 + dx, y2: object.y2 + dy };
}

function setTool(tool) {
    if (!inlineText.hidden) commitInlineText();
    activeTool = tool;
    document.body.dataset.tool = tool;
    toolbar.querySelectorAll('[data-tool]').forEach(button => {
        const active = button.dataset.tool === tool;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-pressed', String(active));
    });
    brushCursor.hidden = true;
}

function appendAnnotation(object) {
    recordHistory();
    annotations.push(object);
    if (annotations.length > MAX_ANNOTATIONS) annotations.splice(0, annotations.length - MAX_ANNOTATIONS);
    updateUndo();
}

function startInlineText(x, y) {
    inlineText.hidden = false;
    inlineText.value = '';
    inlineText.style.left = `${x}px`;
    inlineText.style.top = `${y}px`;
    inlineText.style.fontSize = `${Math.max(14, Number(strokeInput.value) * 3.2)}px`;
    inlineText.style.height = 'auto';
    inlineText.style.setProperty('--annotation-color', colorInput.value);
    inlineText.dataset.x = String(x);
    inlineText.dataset.y = String(y);
    hideLoupe();
    inlineText.focus();
}

function commitInlineText() {
    if (inlineText.hidden) return;
    const text = inlineText.value.trim();
    if (text) {
        appendAnnotation({
            type: 'text',
            x: Number(inlineText.dataset.x),
            y: Number(inlineText.dataset.y),
            text,
            color: colorInput.value,
            size: Number(strokeInput.value),
        });
    }
    inlineText.hidden = true;
    inlineText.value = '';
    updateUndo();
    queueRender();
}

function cancelInlineText() {
    inlineText.hidden = true;
    inlineText.value = '';
}

function updateBrushCursor(clientX, clientY) {
    if ((activeTool === 'pen' || activeTool === 'highlight') && selection && pointInSelection(clientX, clientY)) {
        const diameter = activeTool === 'highlight'
            ? Math.max(14, Number(strokeInput.value) * 3.6)
            : Math.max(6, Number(strokeInput.value));
        brushCursor.hidden = false;
        brushCursor.style.width = `${diameter}px`;
        brushCursor.style.height = `${diameter}px`;
        brushCursor.style.transform = `translate3d(${clientX - diameter / 2}px,${clientY - diameter / 2}px,0)`;
    } else {
        brushCursor.hidden = true;
    }
}

/* ==========================================================================
   Output Composition & Capture Actions
   ========================================================================== */

function selectedSourceRect() {
    if (!selection || selection.width < MIN_REGION_SIZE || selection.height < MIN_REGION_SIZE) return null;
    const scale = sourceScale();
    const sourceX = clamp(Math.floor(selection.left * scale.x), 0, canvas.width - 1);
    const sourceY = clamp(Math.floor(selection.top * scale.y), 0, canvas.height - 1);
    return {
        sourceX,
        sourceY,
        width: Math.min(canvas.width - sourceX, Math.max(1, Math.round(selection.width * scale.x))),
        height: Math.min(canvas.height - sourceY, Math.max(1, Math.round(selection.height * scale.y))),
        scale,
    };
}

function composeSelectionCanvas(rect) {
    const { sourceX, sourceY, width, height, scale } = rect;
    const shadow = shadowInput.checked;
    const padding = shadow ? SHADOW_PADDING : 0;
    const output = document.createElement('canvas');
    output.width = width + padding * 2;
    output.height = height + padding * 2;
    const outputContext = output.getContext('2d');
    const radius = Number(radiusInput.value) * Math.min(scale.x, scale.y);
    if (shadow) {
        outputContext.save();
        outputContext.shadowColor = 'rgba(9,16,27,.42)';
        outputContext.shadowBlur = 18;
        outputContext.shadowOffsetY = 7;
        outputContext.fillStyle = '#ffffff';
        roundedPath(outputContext, padding, padding, width, height, radius);
        outputContext.fill();
        outputContext.restore();
    }
    outputContext.save();
    roundedPath(outputContext, padding, padding, width, height, radius);
    outputContext.clip();
    outputContext.drawImage(canvas, sourceX, sourceY, width, height, padding, padding, width, height);
    if (annotations.length) {
        outputContext.drawImage(annotCanvas, sourceX, sourceY, width, height, padding, padding, width, height);
    }
    outputContext.restore();
    return output;
}

function canvasToPngDataUrl(targetCanvas) {
    return new Promise((resolve, reject) => {
        if (!targetCanvas.toBlob) {
            resolve(targetCanvas.toDataURL('image/png'));
            return;
        }
        targetCanvas.toBlob(blob => {
            if (!blob) {
                reject(new Error('生成截图数据失败'));
                return;
            }
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(reader.error || new Error('读取截图数据失败'));
            reader.readAsDataURL(blob);
        }, 'image/png');
    });
}

async function finish(payload = {}) {
    if (finishing) return;
    finishing = true;
    selectionElement.classList.add('is-capturing');
    topbar.hidden = true;
    toolbar.hidden = true;
    brushCursor.hidden = true;
    dragBadge.hidden = true;
    hideLoupe();
    try {
        await invoke('finish_screen_region_capture', payload);
    } catch (error) {
        finishing = false;
        selectionElement.classList.remove('is-capturing');
        loadingElement.hidden = false;
        loadingElement.textContent = String(error);
    }
}

function cancel() {
    finish({ dataUrl: null, width: null, height: null, x: null, y: null });
}

function closeLongMenu() {
    longMenu.hidden = true;
    longTrigger.setAttribute('aria-expanded', 'false');
}

function startLongCaptureFromSelection(direction) {
    if (finishing || !['vertical', 'horizontal'].includes(direction)) return;
    const rect = selectedSourceRect();
    if (!rect) return;
    cancelInlineText();
    closeLongMenu();
    finish({
        dataUrl: null,
        width: rect.width,
        height: rect.height,
        x: captureSource.x + rect.sourceX,
        y: captureSource.y + rect.sourceY,
        longDirection: direction,
        longMode: longModeSelect.value,
        maxSegments: 12,
    });
}

async function confirmSelection() {
    if (!selection || finishing || selection.width < MIN_REGION_SIZE || selection.height < MIN_REGION_SIZE) return;
    commitInlineText();
    renderAnnotations();
    const rect = selectedSourceRect();
    if (!rect) return;
    if (captureSource?.longDirection) {
        finish({
            dataUrl: null,
            width: rect.width,
            height: rect.height,
            x: captureSource.x + rect.sourceX,
            y: captureSource.y + rect.sourceY,
        });
        return;
    }
    const output = composeSelectionCanvas(rect);
    try {
        const dataUrl = await canvasToPngDataUrl(output);
        await finish({ dataUrl, width: output.width, height: output.height });
    } catch (error) {
        showHudToast(`导出失败：${error?.message || error}`);
    }
}

async function quickExport(kind) {
    if (!selection || finishing || captureSource?.longDirection) return;
    if (selection.width < MIN_REGION_SIZE || selection.height < MIN_REGION_SIZE) return;
    commitInlineText();
    renderAnnotations();
    const rect = selectedSourceRect();
    if (!rect) return;
    quickPinButton.disabled = true;
    quickCopyButton.disabled = true;
    quickSaveButton.disabled = true;
    try {
        const output = composeSelectionCanvas(rect);
        const dataUrl = await canvasToPngDataUrl(output);
        if (kind === 'pin') {
            await invoke('pin_screenshot', { dataUrl, title: '区域贴图' });
            showHudToast('已钉在桌面');
        } else if (kind === 'copy') {
            await invoke('copy_screenshot_to_clipboard', { dataUrl });
            showHudToast('已复制到剪贴板');
        } else {
            const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
            const filename = `DtKit-截图-${stamp}.png`;
            await invoke('save_annotated_screenshot', { filename, dataUrl });
            showHudToast(`已保存 ${filename}`);
        }
        setTimeout(() => cancel(), 180);
    } catch (error) {
        quickPinButton.disabled = false;
        quickCopyButton.disabled = false;
        quickSaveButton.disabled = false;
        const label = kind === 'pin' ? '贴图' : kind === 'copy' ? '复制' : '保存';
        showHudToast(`${label}失败：${error?.message || error}`);
    }
}

/* ==========================================================================
   Pointer & Resize Interactions
   ========================================================================== */

function beginSelection(event) {
    const snapped = !event.altKey && snapCandidate ? { ...snapCandidate } : null;
    interaction = {
        kind: 'select',
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        dragged: false,
        snapped,
        before: snapshot(),
    };
    selection = { left: event.clientX, top: event.clientY, width: 0, height: 0 };
    annotations = [];
    canvas.setPointerCapture(event.pointerId);
    renderSelection();
    queueRender();
    queueLoupeUpdate(event.clientX, event.clientY, event.altKey);
}

function beginMove(event) {
    interaction = {
        kind: 'move',
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        original: { ...selection },
        annotations: annotations.slice(),
        before: snapshot(),
    };
    canvas.setPointerCapture(event.pointerId);
    hideLoupe();
}

function beginResize(event, handle) {
    interaction = {
        kind: 'resize',
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        handle,
        original: { ...selection },
        before: snapshot(),
    };
    selectionElement.setPointerCapture(event.pointerId);
    queueLoupeUpdate(event.clientX, event.clientY, event.altKey);
}

function updateResize(event) {
    const { original, handle, startX, startY } = interaction;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    let left = original.left;
    let top = original.top;
    let right = original.left + original.width;
    let bottom = original.top + original.height;
    if (handle.includes('w')) left = clamp(original.left + dx, 0, right - MIN_REGION_SIZE);
    if (handle.includes('e')) right = clamp(right + dx, left + MIN_REGION_SIZE, innerWidth);
    if (handle.includes('n')) top = clamp(original.top + dy, 0, bottom - MIN_REGION_SIZE);
    if (handle.includes('s')) bottom = clamp(bottom + dy, top + MIN_REGION_SIZE, innerHeight);
    selection = { left, top, width: right - left, height: bottom - top };
}

canvas.addEventListener('pointerdown', event => {
    if (!image || event.button !== 0 || finishing || !inlineText.hidden) return;
    if (!selection) {
        beginSelection(event);
        return;
    }
    if (!pointInSelection(event.clientX, event.clientY)) {
        if (activeTool === 'move') beginSelection(event);
        return;
    }
    if (activeTool === 'move') {
        beginMove(event);
        return;
    }
    if (activeTool === 'text') {
        event.preventDefault();
        startInlineText(event.clientX, event.clientY);
        return;
    }
    if (activeTool === 'step') {
        appendAnnotation(annotationAtStart('step', event.clientX, event.clientY));
        queueRender();
        return;
    }
    interaction = { kind: 'draw', pointerId: event.pointerId };
    draftAnnotation = annotationAtStart(activeTool, event.clientX, event.clientY);
    canvas.setPointerCapture(event.pointerId);
    hideLoupe();
    queueRender();
}, { signal });

canvas.addEventListener('pointermove', event => {
    updateBrushCursor(event.clientX, event.clientY);
    if (!interaction) {
        if (!selection && image && !finishing) {
            renderSnapGuide(event.altKey ? null : findSnapWindow(event.clientX, event.clientY));
            queueLoupeUpdate(event.clientX, event.clientY, event.altKey);
        }
        return;
    }
    if (event.pointerId !== interaction.pointerId) return;
    if (interaction.kind === 'select') {
        if (!interaction.dragged && Math.hypot(event.clientX - interaction.startX, event.clientY - interaction.startY) >= CLICK_DRAG_THRESHOLD) {
            interaction.dragged = true;
        }
        if (interaction.dragged) {
            selection = normalizeBox(
                interaction.startX,
                interaction.startY,
                clamp(event.clientX, 0, innerWidth),
                clamp(event.clientY, 0, innerHeight),
            );
            renderSelection();
        }
        queueLoupeUpdate(event.clientX, event.clientY, event.altKey);
    } else if (interaction.kind === 'move') {
        const dx = clamp(event.clientX - interaction.startX, -interaction.original.left, innerWidth - interaction.original.left - interaction.original.width);
        const dy = clamp(event.clientY - interaction.startY, -interaction.original.top, innerHeight - interaction.original.top - interaction.original.height);
        selection = { ...interaction.original, left: interaction.original.left + dx, top: interaction.original.top + dy };
        annotations = interaction.annotations.map(object => translateAnnotation(object, dx, dy));
        renderSelection();
        queueRender();
    } else if (interaction.kind === 'resize') {
        updateResize(event);
        renderSelection();
        queueRender();
        queueLoupeUpdate(event.clientX, event.clientY, event.altKey);
    } else if (interaction.kind === 'draw' && draftAnnotation) {
        const x = clamp(event.clientX, selection.left, selection.left + selection.width);
        const y = clamp(event.clientY, selection.top, selection.top + selection.height);
        if (draftAnnotation.type === 'pen' || draftAnnotation.type === 'highlight') {
            const coalesced = event.getCoalescedEvents?.();
            const events = coalesced?.length ? coalesced : [event];
            events.forEach(sample => {
                if (draftAnnotation.points.length >= MAX_PEN_POINTS) return;
                const next = {
                    x: clamp(sample.clientX, selection.left, selection.left + selection.width),
                    y: clamp(sample.clientY, selection.top, selection.top + selection.height),
                };
                const previous = draftAnnotation.points.at(-1);
                if (!previous || Math.hypot(next.x - previous.x, next.y - previous.y) >= 0.75) {
                    draftAnnotation.points.push(next);
                }
            });
        } else {
            draftAnnotation.x2 = x;
            draftAnnotation.y2 = y;
            if (event.shiftKey) {
                const dx = x - draftAnnotation.x1;
                const dy = y - draftAnnotation.y1;
                if (draftAnnotation.type === 'line' || draftAnnotation.type === 'arrow') {
                    const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
                    const distance = Math.hypot(dx, dy);
                    draftAnnotation.x2 = clamp(draftAnnotation.x1 + Math.cos(angle) * distance, selection.left, selection.left + selection.width);
                    draftAnnotation.y2 = clamp(draftAnnotation.y1 + Math.sin(angle) * distance, selection.top, selection.top + selection.height);
                } else if (draftAnnotation.type === 'rect' || draftAnnotation.type === 'ellipse') {
                    const side = Math.min(
                        Math.max(Math.abs(dx), Math.abs(dy)),
                        dx < 0 ? draftAnnotation.x1 - selection.left : selection.left + selection.width - draftAnnotation.x1,
                        dy < 0 ? draftAnnotation.y1 - selection.top : selection.top + selection.height - draftAnnotation.y1,
                    );
                    draftAnnotation.x2 = draftAnnotation.x1 + (dx < 0 ? -1 : 1) * side;
                    draftAnnotation.y2 = draftAnnotation.y1 + (dy < 0 ? -1 : 1) * side;
                }
            }
        }
        queueRender();
    }
}, { signal });

function endPointer(event) {
    if (!interaction || event.pointerId !== interaction.pointerId) return;
    const { kind, before, original, dragged, snapped } = interaction;
    interaction = null;
    hideLoupe();
    if (event.type === 'pointercancel') {
        if (before) {
            selection = before.selection;
            annotations = before.annotations;
        }
        draftAnnotation = null;
        renderSelection();
        queueRender();
        return;
    }
    if (kind === 'select') {
        if (!dragged && snapped) {
            selection = { left: snapped.left, top: snapped.top, width: snapped.width, height: snapped.height };
            hint.classList.add('is-dismissed');
            recordHistory(before);
        } else if (!selection || selection.width < MIN_REGION_SIZE || selection.height < MIN_REGION_SIZE) {
            selection = null;
        } else {
            hint.classList.add('is-dismissed');
            recordHistory(before);
        }
        renderSelection();
    } else if (kind === 'draw' && draftAnnotation) {
        appendAnnotation(draftAnnotation);
        draftAnnotation = null;
        queueRender();
    } else {
        if (before && original && selection && ['left', 'top', 'width', 'height'].some(key => selection[key] !== original[key])) {
            recordHistory(before);
        }
        renderSelection();
    }
}

canvas.addEventListener('pointerup', endPointer, { signal });
canvas.addEventListener('pointercancel', endPointer, { signal });
canvas.addEventListener('pointerleave', () => {
    if (!interaction) {
        brushCursor.hidden = true;
        hideLoupe();
    }
}, { signal });

canvas.addEventListener('dblclick', event => {
    if (!pointInSelection(event.clientX, event.clientY)) return;
    if (!inlineText.hidden && !inlineText.value.trim()) cancelInlineText();
    if (inlineText.hidden) confirmSelection();
}, { signal });

selectionElement.querySelectorAll('[data-handle]').forEach(handle => {
    handle.addEventListener('pointerdown', event => {
        if (event.button !== 0 || finishing) return;
        event.preventDefault();
        event.stopPropagation();
        beginResize(event, handle.dataset.handle);
    }, { signal });
});

selectionElement.addEventListener('pointermove', event => {
    if (interaction?.kind !== 'resize' || event.pointerId !== interaction.pointerId) return;
    updateResize(event);
    renderSelection();
    queueRender();
    queueLoupeUpdate(event.clientX, event.clientY, event.altKey);
}, { signal });

selectionElement.addEventListener('pointerup', endPointer, { signal });
selectionElement.addEventListener('pointercancel', endPointer, { signal });

toolbar.addEventListener('pointerdown', event => event.stopPropagation(), { signal });
topbar.addEventListener('pointerdown', event => event.stopPropagation(), { signal });
toolbar.querySelectorAll('[data-tool]').forEach(button => {
    button.addEventListener('click', () => setTool(button.dataset.tool), { signal });
});

longTrigger.addEventListener('click', event => {
    event.stopPropagation();
    const opening = longMenu.hidden;
    longMenu.hidden = !opening;
    longTrigger.setAttribute('aria-expanded', String(opening));
    if (opening) {
        const triggerRect = longTrigger.getBoundingClientRect();
        const menuHeight = longMenu.offsetHeight;
        longMenu.classList.toggle('opens-below', innerHeight - triggerRect.bottom >= menuHeight + 10);
    }
}, { signal });

document.querySelectorAll('[data-region-long-direction]').forEach(button => {
    button.addEventListener('click', event => {
        event.stopPropagation();
        startLongCaptureFromSelection(button.dataset.regionLongDirection);
    }, { signal });
});

document.getElementById('regionConfirm').addEventListener('click', confirmSelection, { signal });
document.getElementById('regionCancel').addEventListener('click', cancel, { signal });
quickPinButton.addEventListener('click', () => quickExport('pin'), { signal });
quickCopyButton.addEventListener('click', () => quickExport('copy'), { signal });
quickSaveButton.addEventListener('click', () => quickExport('save'), { signal });
undoButton.addEventListener('click', () => travelHistory(), { signal });
redoButton.addEventListener('click', () => travelHistory(true), { signal });

radiusInput.addEventListener('input', () => {
    radiusValue.textContent = radiusInput.value;
    renderSelection();
    queueRender();
}, { signal });

shadowInput.addEventListener('change', () => {
    renderSelection();
}, { signal });

colorInput.addEventListener('input', () => {
    document.documentElement.style.setProperty('--annotation-color', colorInput.value);
    if (!inlineText.hidden) inlineText.style.setProperty('--annotation-color', colorInput.value);
}, { signal });

strokeInput.addEventListener('input', () => {
    strokeValue.textContent = strokeInput.value;
}, { signal });

inlineText.addEventListener('input', () => {
    inlineText.style.height = 'auto';
    inlineText.style.height = `${Math.min(180, inlineText.scrollHeight)}px`;
}, { signal });

inlineText.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
        event.stopPropagation();
        cancelInlineText();
    } else if (event.key === 'Enter' && event.ctrlKey) {
        event.preventDefault();
        event.stopPropagation();
        commitInlineText();
    }
}, { signal });

inlineText.addEventListener('blur', commitInlineText, { signal });

document.addEventListener('keydown', event => {
    if (event.defaultPrevented) return;
    if (event.key === 'Alt' && !selection && !interaction) {
        renderSnapGuide(null);
    }
    if (event.key !== 'Escape' && event.target.closest('textarea,input,select,[contenteditable="true"]')) return;
    const key = event.key.toLowerCase();
    if (event.key === 'Escape' && !longMenu.hidden) {
        closeLongMenu();
    } else if (event.key === 'Escape') {
        cancel();
    } else if (event.key === 'Enter' && !event.ctrlKey && !event.altKey && !event.shiftKey && inlineText.hidden) {
        confirmSelection();
    } else if ((event.ctrlKey || event.metaKey) && (key === 'z' || key === 'y')) {
        event.preventDefault();
        travelHistory(key === 'y' || event.shiftKey);
    } else if ((event.ctrlKey || event.metaKey) && key === 'a') {
        event.preventDefault();
        recordHistory();
        selection = { left: 0, top: 0, width: innerWidth, height: innerHeight };
        renderSelection();
        queueRender();
        hint.classList.add('is-dismissed');
    } else if ((event.ctrlKey || event.metaKey) && key === 'c' && selection && !captureSource?.longDirection) {
        event.preventDefault();
        quickExport('copy');
    } else if ((event.ctrlKey || event.metaKey) && key === 's' && selection && !captureSource?.longDirection) {
        event.preventDefault();
        quickExport('save');
    } else if (event.key === 'F3' && selection && !captureSource?.longDirection) {
        event.preventDefault();
        quickExport('pin');
    } else if (!event.ctrlKey && !event.metaKey && !event.altKey) {
        if (key === 'c' && !loupeElement.hidden) {
            event.preventDefault();
            navigator.clipboard?.writeText?.(latestHex).then(
                () => showHudToast(`已复制颜色 ${latestHex}`),
                () => showHudToast(`色值 ${latestHex}`),
            );
            return;
        }
        if (event.key === '[' || event.key === ']') {
            event.preventDefault();
            const next = clamp(Number(strokeInput.value) + (event.key === ']' ? 2 : -2), Number(strokeInput.min), Number(strokeInput.max));
            strokeInput.value = String(next);
            strokeValue.textContent = String(next);
            return;
        }
        const tools = {
            v: 'move', r: 'rect', e: 'ellipse', a: 'arrow', l: 'line',
            p: 'pen', h: 'highlight', t: 'text', n: 'step', m: 'mosaic', u: 'blur', b: 'mask',
        };
        const tool = tools[key];
        if (tool && !captureSource?.longDirection) {
            event.preventDefault();
            setTool(tool);
        } else if (selection && event.key.startsWith('Arrow') && !interaction) {
            event.preventDefault();
            recordHistory();
            const amount = event.shiftKey ? 10 : 1;
            const dx = clamp((event.key === 'ArrowRight' ? amount : event.key === 'ArrowLeft' ? -amount : 0), -selection.left, innerWidth - selection.left - selection.width);
            const dy = clamp((event.key === 'ArrowDown' ? amount : event.key === 'ArrowUp' ? -amount : 0), -selection.top, innerHeight - selection.top - selection.height);
            selection = { ...selection, left: selection.left + dx, top: selection.top + dy };
            annotations = annotations.map(object => translateAnnotation(object, dx, dy));
            renderSelection();
            queueRender();
        }
    }
}, { signal });

document.addEventListener('keyup', event => {
    if (event.key === 'Alt' && !selection && !interaction && latestPointer) {
        renderSnapGuide(findSnapWindow(latestPointer.x, latestPointer.y));
    }
}, { signal });

document.addEventListener('pointerdown', event => {
    if (!event.target.closest('#regionLongControl')) closeLongMenu();
}, { capture: true, signal });

document.addEventListener('contextmenu', event => {
    if (event.target.closest('textarea,input')) return;
    event.preventDefault();
    if (!inlineText.hidden) {
        cancelInlineText();
        return;
    }
    if (selection && !finishing) {
        recordHistory();
        selection = null;
        annotations = [];
        draftAnnotation = null;
        setTool('move');
        renderSelection();
        queueRender();
        return;
    }
    cancel();
}, { signal });

window.addEventListener('resize', () => {
    if (selection) {
        selection.left = clamp(selection.left, 0, Math.max(0, innerWidth - selection.width));
        selection.top = clamp(selection.top, 0, Math.max(0, innerHeight - selection.height));
        renderSelection();
    }
    queueRender();
}, { signal });

window.addEventListener('pagehide', () => {
    clearTimeout(toastTimer);
    controller.abort();
    if (imageObjectUrl) {
        URL.revokeObjectURL(imageObjectUrl);
        imageObjectUrl = null;
    }
    if (image) {
        image.src = '';
        image = null;
    }
    captureSource = null;
    annotations = [];
    undoStack = [];
    redoStack = [];
    for (const c of [canvas, annotCanvas, mosaicBuffer, blurBuffer, sampleComposite]) {
        c.width = 1;
        c.height = 1;
    }
}, { once: true });

/* ==========================================================================
   Fast Binary Capture Bootstrap (Zero-Base64 + Fallback)
   ========================================================================== */

async function loadCaptureSource() {
    try {
        const meta = await invoke('get_screen_region_capture_meta');
        if (meta && meta.width && meta.height) {
            const raw = await invoke('get_screen_region_capture_bytes');
            const bytes = raw instanceof ArrayBuffer
                ? new Uint8Array(raw)
                : ArrayBuffer.isView(raw)
                    ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
                    : Array.isArray(raw) && raw.length
                        ? new Uint8Array(raw)
                        : null;
            if (bytes && bytes.byteLength > 0) {
                const blob = new Blob([bytes], { type: 'image/png' });
                imageObjectUrl = URL.createObjectURL(blob);
                return { meta, src: imageObjectUrl };
            }
        }
    } catch {
        // Fall back to legacy base64 command for compatibility / test mocks.
    }
    const legacy = await invoke('get_screen_region_capture');
    if (!legacy || !legacy.dataUrl) {
        throw new Error('未能获取屏幕截图数据');
    }
    return { meta: legacy, src: legacy.dataUrl };
}

try {
    const { meta, src } = await loadCaptureSource();
    captureSource = meta;
    longModeSelect.value = meta.longMode === 'automatic' ? 'automatic' : 'manual';
    if (meta.longDirection) {
        document.body.classList.add('is-long-mode');
        hint.querySelector('strong').textContent = '选择长截图滚动范围';
        hint.querySelector('span').textContent = meta.longMode === 'manual'
            ? '确认后自行滚动，稍停采集；Enter 完成，Esc 取消'
            : '松开后调整范围，确认才开始自动滚动拼接';
    }
    const nextImage = new Image();
    nextImage.onload = () => {
        image = nextImage;
        canvas.width = meta.width;
        canvas.height = meta.height;
        annotCanvas.width = meta.width;
        annotCanvas.height = meta.height;
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        setTool('move');
        loadingElement.hidden = true;
        // Reveal the overlay window right after the first painted desktop frame.
        requestAnimationFrame(() => {
            invoke('show_screen_region_overlay')?.catch?.(() => {});
        });
    };
    nextImage.onerror = cancel;
    nextImage.src = src;
} catch (error) {
    loadingElement.textContent = String(error);
}
