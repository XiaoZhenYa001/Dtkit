import { arrowHead, clamp, objectBounds, selectionHandles } from './core.js';

const scratchCache = new WeakMap();
const blurScratchCache = new WeakMap();
const dimension = (image, axis) => image?.[axis === 'width' ? 'naturalWidth' : 'naturalHeight'] || image?.[axis] || 0;

export const TEXT_FONT_FAMILY = '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';

export const BEAUTIFIER_BACKDROPS = Object.freeze({
    none: null,
    sunset: ['#f4a261', '#cf6c43', '#9d4330'],
    ocean: ['#2a6f97', '#468faf', '#89c2d9'],
    forest: ['#2d5a47', '#4a7c64', '#86b499'],
    lavender: ['#5e60ce', '#7400b8', '#9b5de5'],
    obsidian: ['#1a1e26', '#2a303c', '#141820'],
    paper: ['#f7f5ef', '#edeae0', '#e3dfd3'],
});

export function getFramePadding(document) {
    const frame = document?.frame;
    if (!frame) return 0;
    const base = Math.max(0, Math.round(frame.padding || 0));
    if (base > 0) return base;
    return frame.shadow ? 24 : 0;
}

export function hasActiveFrame(document) {
    const frame = document?.frame;
    return Boolean(frame && (frame.padding > 0 || (frame.backdrop && frame.backdrop !== 'none') || frame.shadow));
}

function scratchFor(context, cache = scratchCache) {
    const owner = context.canvas;
    if (cache.has(owner)) return cache.get(owner);
    const canvas = owner?.ownerDocument?.createElement('canvas') || (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : null);
    if (!canvas) return null;
    cache.set(owner, canvas);
    return canvas;
}

function isDarkHex(hex) {
    if (typeof hex !== 'string' || !/^#[\da-f]{6}$/i.test(hex)) return true;
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) < 160;
}

export function roundedRectPath(context, x, y, width, height, radius) {
    const r = clamp(radius, 0, Math.min(width, height) / 2);
    context.beginPath();
    if (context.roundRect) context.roundRect(x, y, width, height, r);
    else {
        context.moveTo(x + r, y); context.arcTo(x + width, y, x + width, y + height, r);
        context.arcTo(x + width, y + height, x, y + height, r);
        context.arcTo(x, y + height, x, y, r); context.arcTo(x, y, x + width, y, r); context.closePath();
    }
}

function drawPen(context, object) {
    const points = object.points || [];
    if (!points.length) return;
    context.beginPath();
    if (points.length === 1) { context.arc(points[0].x, points[0].y, Math.max(0.5, object.size / 2), 0, Math.PI * 2); context.fill(); return; }
    context.moveTo(points[0].x, points[0].y);
    for (let index = 1; index < points.length - 1; index++) {
        const current = points[index], next = points[index + 1];
        context.quadraticCurveTo(current.x, current.y, (current.x + next.x) / 2, (current.y + next.y) / 2);
    }
    context.lineTo(points.at(-1).x, points.at(-1).y);
    context.stroke();
}

function sampleBeneath(targetCtx, targetW, targetH, context, sourceImage, composedCanvas, x, y, areaWidth, areaHeight) {
    targetCtx.imageSmoothingEnabled = true;
    const transform = context.getTransform?.();
    if (composedCanvas && transform && !transform.b && !transform.c) {
        targetCtx.drawImage(
            composedCanvas,
            x * transform.a + transform.e,
            y * transform.d + transform.f,
            areaWidth * transform.a,
            areaHeight * transform.d,
            0,
            0,
            targetW,
            targetH,
        );
    } else {
        targetCtx.drawImage(sourceImage, x, y, areaWidth, areaHeight, 0, 0, targetW, targetH);
    }
}

function drawMosaic(context, object, sourceImage, composedCanvas = context.canvas) {
    if (!sourceImage) return;
    const width = dimension(sourceImage, 'width'), height = dimension(sourceImage, 'height');
    const x = clamp(object.x, 0, width), y = clamp(object.y, 0, height);
    const areaWidth = Math.min(object.width, width - x), areaHeight = Math.min(object.height, height - y);
    if (areaWidth <= 0 || areaHeight <= 0) return;
    const scratch = scratchFor(context, scratchCache), pixelSize = Math.max(4, object.pixelSize || object.size * 3 || 12);
    if (!scratch) { context.fillStyle = '#1c1c1e'; context.fillRect(x, y, areaWidth, areaHeight); return; }
    const targetW = Math.max(1, Math.ceil(areaWidth / pixelSize));
    const targetH = Math.max(1, Math.ceil(areaHeight / pixelSize));
    if (scratch.width !== targetW) scratch.width = targetW;
    if (scratch.height !== targetH) scratch.height = targetH;
    const small = scratch.getContext('2d');
    // Sample the rendered layers beneath this mark, not the unedited image.
    // Otherwise a mosaic over a mask can reveal the original pixels.
    sampleBeneath(small, targetW, targetH, context, sourceImage, composedCanvas, x, y, areaWidth, areaHeight);
    context.globalAlpha = 1;
    context.imageSmoothingEnabled = false;
    context.drawImage(scratch, 0, 0, targetW, targetH, x, y, areaWidth, areaHeight);
}

function drawBlur(context, object, sourceImage, composedCanvas = context.canvas) {
    if (!sourceImage) return;
    const width = dimension(sourceImage, 'width'), height = dimension(sourceImage, 'height');
    const x = clamp(object.x, 0, width), y = clamp(object.y, 0, height);
    const areaWidth = Math.min(object.width, width - x), areaHeight = Math.min(object.height, height - y);
    if (areaWidth <= 0 || areaHeight <= 0) return;
    const scratch = scratchFor(context, blurScratchCache);
    if (!scratch) { context.fillStyle = 'rgba(28,28,30,0.75)'; context.fillRect(x, y, areaWidth, areaHeight); return; }
    const radius = clamp(object.blurRadius || Math.max(6, (object.size || 5) * 1.8), 2, 36);
    const downFactor = Math.max(2, Math.round(radius / 2.2));
    const targetW = Math.max(2, Math.ceil(areaWidth / downFactor));
    const targetH = Math.max(2, Math.ceil(areaHeight / downFactor));
    if (scratch.width !== targetW) scratch.width = targetW;
    if (scratch.height !== targetH) scratch.height = targetH;
    const small = scratch.getContext('2d');
    sampleBeneath(small, targetW, targetH, context, sourceImage, composedCanvas, x, y, areaWidth, areaHeight);
    context.save();
    context.globalAlpha = 1;
    context.beginPath();
    context.rect(x, y, areaWidth, areaHeight);
    context.clip();
    context.imageSmoothingEnabled = true;
    if ('filter' in context) {
        context.filter = `blur(${Math.max(2, Math.round(radius * 0.55))}px)`;
    }
    const bleed = Math.min(12, Math.max(4, Math.round(radius * 0.6)));
    context.drawImage(scratch, 0, 0, targetW, targetH, x - bleed, y - bleed, areaWidth + bleed * 2, areaHeight + bleed * 2);
    context.restore();
}

function drawFilledArrow(context, object) {
    const dx = object.x2 - object.x;
    const dy = object.y2 - object.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1) return;
    const angle = Math.atan2(dy, dx);
    const size = object.size || 5;
    const headLen = Math.min(dist * 0.55, Math.max(14, size * 3.6));
    const headWidth = headLen * 0.72;
    const shaftEnd = Math.max(0, dist - headLen * 0.72);
    const ex = object.x + Math.cos(angle) * shaftEnd;
    const ey = object.y + Math.sin(angle) * shaftEnd;

    context.beginPath();
    context.moveTo(object.x, object.y);
    context.lineTo(ex, ey);
    context.stroke();

    context.beginPath();
    context.moveTo(object.x2, object.y2);
    context.lineTo(
        object.x2 - headLen * Math.cos(angle) + (headWidth / 2) * Math.sin(angle),
        object.y2 - headLen * Math.sin(angle) - (headWidth / 2) * Math.cos(angle),
    );
    context.lineTo(
        object.x2 - headLen * 0.78 * Math.cos(angle),
        object.y2 - headLen * 0.78 * Math.sin(angle),
    );
    context.lineTo(
        object.x2 - headLen * Math.cos(angle) - (headWidth / 2) * Math.sin(angle),
        object.y2 - headLen * Math.sin(angle) + (headWidth / 2) * Math.cos(angle),
    );
    context.closePath();
    context.fill();
}

export function drawSpotlights(context, spotlights, area) {
    if (!spotlights.length || !area) return;
    context.save();
    context.fillStyle = 'rgba(13, 17, 25, 0.56)';
    context.beginPath();
    context.rect(area.x, area.y, area.width, area.height);
    for (const spot of spotlights) {
        const r = clamp(Math.min(spot.width, spot.height) * 0.08, 0, 14);
        if (context.roundRect) {
            context.roundRect(spot.x, spot.y, spot.width, spot.height, r);
        } else {
            context.rect(spot.x, spot.y, spot.width, spot.height);
        }
    }
    context.fill('evenodd');
    context.strokeStyle = 'rgba(255, 255, 255, 0.78)';
    context.lineWidth = 1.5;
    for (const spot of spotlights) {
        roundedRectPath(context, spot.x, spot.y, spot.width, spot.height, clamp(Math.min(spot.width, spot.height) * 0.08, 0, 14));
        context.stroke();
    }
    context.restore();
}

export function drawObject(context, object, sourceImage, composedCanvas) {
    if (!object) return;
    context.save();
    context.lineCap = 'round'; context.lineJoin = 'round';
    context.lineWidth = object.size || 5;
    context.fillStyle = object.color || '#ff453a'; context.strokeStyle = object.color || '#ff453a';
    context.globalAlpha = object.type === 'redact' || object.type === 'mosaic' || object.type === 'blur' || object.type === 'spotlight'
        ? 1
        : object.opacity ?? (object.type === 'highlight' ? 0.3 : 1);
    if (object.dashed && (object.type === 'rect' || object.type === 'ellipse' || object.type === 'line' || object.type === 'arrow')) {
        const dash = Math.max(6, (object.size || 5) * 2.4);
        context.setLineDash([dash, dash * 0.72]);
    }
    if (object.type === 'pen') drawPen(context, object);
    else if (object.type === 'rect') {
        if (object.rectRadius > 0) {
            roundedRectPath(context, object.x, object.y, object.width, object.height, object.rectRadius);
            if (object.fill) context.fill();
            else context.stroke();
        } else if (object.fill) {
            context.fillRect(object.x, object.y, object.width, object.height);
        } else {
            context.strokeRect(object.x, object.y, object.width, object.height);
        }
    } else if (object.type === 'ellipse') {
        context.beginPath(); context.ellipse(object.x + object.width / 2, object.y + object.height / 2, object.width / 2, object.height / 2, 0, 0, Math.PI * 2);
        if (object.fill) context.fill(); else context.stroke();
    } else if (object.type === 'line' || object.type === 'arrow') {
        if (object.type === 'arrow' && object.arrowStyle === 'filled') {
            drawFilledArrow(context, object);
        } else {
            context.beginPath(); context.moveTo(object.x, object.y); context.lineTo(object.x2, object.y2);
            if (object.type === 'arrow') {
                for (const head of arrowHead(object)) { context.moveTo(object.x2, object.y2); context.lineTo(head.x, head.y); }
            }
            context.stroke();
        }
    } else if (object.type === 'highlight') {
        context.globalCompositeOperation = 'multiply';
        context.fillRect(object.x, object.y, object.width, object.height);
    } else if (object.type === 'redact') {
        // Privacy masks are opaque even when a restored document contains an alpha color.
        context.fillStyle = /^#[\da-f]{6}$/i.test(object.color || '') ? object.color : '#1c1c1e';
        context.fillRect(object.x, object.y, object.width, object.height);
    } else if (object.type === 'mosaic') drawMosaic(context, object, sourceImage, composedCanvas);
    else if (object.type === 'blur') drawBlur(context, object, sourceImage, composedCanvas);
    else if (object.type === 'spotlight') {
        // Active drag preview on overlay canvas; committed spotlights are composited in drawSpotlights().
        roundedRectPath(context, object.x, object.y, object.width, object.height, clamp(Math.min(object.width, object.height) * 0.08, 0, 14));
        context.fillStyle = 'rgba(255, 255, 255, 0.14)';
        context.fill();
        context.strokeStyle = '#ffffff';
        context.lineWidth = 2;
        context.stroke();
    } else if (object.type === 'text') {
        const fontSize = object.fontSize || Math.max(16, object.size * 4);
        context.font = `600 ${fontSize}px ${TEXT_FONT_FAMILY}`;
        context.textBaseline = 'top';
        const lines = String(object.text || '').split('\n');
        const lineHeight = fontSize * 1.35;
        if (object.textStyle === 'badge') {
            const bounds = objectBounds(object);
            const padX = Math.max(8, fontSize * 0.36);
            const padY = Math.max(4, fontSize * 0.2);
            roundedRectPath(context, bounds.x - padX, bounds.y - padY, bounds.width + padX * 2, bounds.height + padY * 2, Math.max(6, fontSize * 0.28));
            context.fillStyle = object.color || '#cf6c43';
            context.fill();
            context.fillStyle = isDarkHex(object.color || '#cf6c43') ? '#ffffff' : '#1d1d1f';
            lines.forEach((line, index) => context.fillText(line, object.x, object.y + index * lineHeight));
        } else if (object.textStyle === 'outline') {
            context.lineWidth = Math.max(3, fontSize * 0.18);
            context.strokeStyle = isDarkHex(object.color || '#ff453a') ? 'rgba(255,255,255,0.96)' : 'rgba(20,24,31,0.92)';
            context.fillStyle = object.color || '#ff453a';
            lines.forEach((line, index) => {
                const y = object.y + index * lineHeight;
                if (typeof context.strokeText === 'function') context.strokeText(line, object.x, y);
                context.fillText(line, object.x, y);
            });
        } else {
            lines.forEach((line, index) => context.fillText(line, object.x, object.y + index * lineHeight));
        }
    } else if (object.type === 'step') {
        const radius = Math.max(24, object.size * 4) / 2;
        context.beginPath(); context.arc(object.x, object.y, radius, 0, Math.PI * 2); context.fill();
        context.strokeStyle = '#ffffff'; context.lineWidth = Math.max(1.5, radius / 10); context.stroke();
        context.font = `700 ${Math.max(12, radius * (object.number >= 100 ? 0.85 : 1.1))}px ${TEXT_FONT_FAMILY}`;
        context.fillStyle = '#ffffff'; context.textAlign = 'center'; context.textBaseline = 'middle';
        context.fillText(String(object.number || 1), object.x, object.y + radius * 0.025);
    }
    context.restore();
}

export function drawBackdrop(context, width, height, backdropKey) {
    const stops = BEAUTIFIER_BACKDROPS[backdropKey];
    if (!stops || !stops.length) return;
    if (typeof context.createLinearGradient === 'function') {
        const gradient = context.createLinearGradient(0, 0, width, height);
        stops.forEach((color, idx) => gradient.addColorStop(idx / Math.max(1, stops.length - 1), color));
        context.fillStyle = gradient;
    } else {
        context.fillStyle = stops[0];
    }
    context.fillRect(0, 0, width, height);
}

export function drawWatermark(context, watermark, width, height) {
    if (!watermark?.text || !String(watermark.text).trim()) return;
    const text = String(watermark.text).trim().slice(0, 60);
    const alpha = clamp(watermark.opacity ?? 0.16, 0.05, 0.65);
    const shortSide = Math.max(120, Math.min(width, height));
    const fontSize = Math.round(clamp(shortSide * 0.032, 13, 28));

    context.save();
    context.font = `600 ${fontSize}px ${TEXT_FONT_FAMILY}`;
    if (watermark.mode === 'corner') {
        const margin = Math.max(14, Math.round(fontSize * 0.9));
        context.textAlign = 'right';
        context.textBaseline = 'bottom';
        context.globalAlpha = Math.min(0.85, alpha * 2.4);
        context.lineWidth = Math.max(2, fontSize * 0.14);
        context.strokeStyle = 'rgba(15, 23, 42, 0.55)';
        if (typeof context.strokeText === 'function') {
            context.strokeText(text, width - margin, height - margin);
        }
        context.fillStyle = '#ffffff';
        context.fillText(text, width - margin, height - margin);
        context.restore();
        return;
    }

    const measuredWidth = typeof context.measureText === 'function'
        ? Math.max(48, context.measureText(text).width)
        : text.length * fontSize * 0.72;
    const stepX = Math.max(140, measuredWidth + fontSize * 3.4);
    const stepY = Math.max(96, fontSize * 5.2);
    const diag = Math.hypot(width, height);
    context.translate(width / 2, height / 2);
    if (typeof context.rotate === 'function') context.rotate(-Math.PI / 7);
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.globalAlpha = alpha;
    context.fillStyle = '#ffffff';
    context.strokeStyle = 'rgba(15, 23, 42, 0.38)';
    context.lineWidth = 1.25;
    for (let y = -diag * 0.65; y <= diag * 0.65; y += stepY) {
        const rowShift = Math.round(y / stepY) % 2 === 0 ? 0 : stepX * 0.5;
        for (let x = -diag * 0.65 + rowShift; x <= diag * 0.65; x += stepX) {
            if (typeof context.strokeText === 'function') context.strokeText(text, x, y);
            context.fillText(text, x, y);
        }
    }
    context.restore();
}

/** Export only image content. Editor controls and selection never enter this canvas. */
export function renderDocument(canvas, image, document, { scale = 1, transparent = true } = {}) {
    const crop = document.crop || { x: 0, y: 0, width: dimension(image, 'width'), height: dimension(image, 'height') };
    const ratio = clamp(scale, 0.1, 4);
    const frame = document.frame;
    const frameActive = hasActiveFrame(document);
    const pad = frameActive ? getFramePadding(document) : 0;
    const totalW = crop.width + pad * 2;
    const totalH = crop.height + pad * 2;
    canvas.width = Math.max(1, Math.round(totalW * ratio));
    canvas.height = Math.max(1, Math.round(totalH * ratio));
    const context = canvas.getContext('2d');
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (!transparent) { context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height); }
    context.save();
    context.scale(ratio, ratio);

    if (frameActive) {
        if (frame.backdrop && frame.backdrop !== 'none') {
            drawBackdrop(context, totalW, totalH, frame.backdrop);
        }
        if (frame.shadow) {
            context.save();
            context.shadowColor = 'rgba(15, 22, 34, 0.34)';
            context.shadowBlur = Math.max(20, Math.round(pad * 0.72));
            context.shadowOffsetY = Math.max(8, Math.round(pad * 0.28));
            context.fillStyle = '#ffffff';
            roundedRectPath(context, pad, pad, crop.width, crop.height, document.cornerRadius || 0);
            context.fill();
            context.restore();
        }
        context.translate(pad, pad);
    }

    roundedRectPath(context, 0, 0, crop.width, crop.height, document.cornerRadius || 0);
    context.clip();
    context.translate(-crop.x, -crop.y);
    context.drawImage(image, 0, 0);

    const objects = document.objects || [];
    const spotlights = objects.filter(object => object.type === 'spotlight');
    if (spotlights.length) {
        drawSpotlights(context, spotlights, crop);
    }
    for (const object of objects) {
        if (object.type === 'spotlight') continue;
        drawObject(context, object, image);
    }
    context.restore();
    if (document.watermark) {
        context.save();
        context.scale(ratio, ratio);
        drawWatermark(context, document.watermark, totalW, totalH);
        context.restore();
    }
    return canvas;
}

export function drawHoverOutline(context, object, { zoom = 1 } = {}) {
    if (!object) return;
    const bounds = objectBounds(object), inverse = 1 / Math.max(0.1, zoom);
    context.save();
    context.strokeStyle = 'rgba(207, 108, 67, 0.72)';
    context.lineWidth = 1.4 * inverse;
    context.strokeRect(bounds.x - 2 * inverse, bounds.y - 2 * inverse, bounds.width + 4 * inverse, bounds.height + 4 * inverse);
    context.restore();
}

export function drawSelection(context, object, { zoom = 1 } = {}) {
    const bounds = objectBounds(object), inverse = 1 / Math.max(0.1, zoom);
    context.save();
    context.strokeStyle = '#cf6c43';
    context.lineWidth = 1.5 * inverse;
    context.setLineDash([4.5 * inverse, 3 * inverse]);
    context.strokeRect(bounds.x, bounds.y, bounds.width, bounds.height);
    context.setLineDash([]);
    context.fillStyle = '#ffffff';
    context.lineWidth = 1.5 * inverse;
    for (const handle of selectionHandles(object)) {
        const radius = 3.8 * inverse;
        context.beginPath();
        context.arc(handle.x, handle.y, radius, 0, Math.PI * 2);
        context.fill();
        context.stroke();
    }
    context.restore();
}
