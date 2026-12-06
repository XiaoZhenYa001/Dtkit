import { renderDocument, getFramePadding, hasActiveFrame } from './renderer.js';

export const MAX_PIXELS = 32_000_000;

const invoke = (command, args = {}) => window.__TAURI__?.core?.invoke?.(command, args);

export function decodeImage(file) {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const image = new Image();
        image.onload = () => {
            image.onload = image.onerror = null;
            resolve({ image, url });
        };
        image.onerror = () => {
            URL.revokeObjectURL(url);
            reject(new Error('无法读取图片，请选择 PNG、JPEG、WebP 或 GIF 图片'));
        };
        image.src = url;
    });
}

export function createThumbnail(image, maxEdge = 168) {
    try {
        const w = image.naturalWidth || image.width || 0;
        const h = image.naturalHeight || image.height || 0;
        if (!w || !h) return null;
        const scale = Math.min(1, maxEdge / Math.max(w, h));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(w * scale));
        canvas.height = Math.max(1, Math.round(h * scale));
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        const data = canvas.toDataURL('image/jpeg', 0.72);
        canvas.width = 1;
        canvas.height = 1;
        return data;
    } catch {
        return null;
    }
}

export function decodePngDataUrlToFile(dataUrl, filename = '截图.png') {
    const prefix = 'data:image/png;base64,';
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith(prefix)) {
        throw new Error('截图图像格式无效');
    }
    const base64 = dataUrl.slice(prefix.length);
    let pixels;
    if (typeof Uint8Array.fromBase64 === 'function') {
        pixels = Uint8Array.fromBase64(base64);
    } else {
        const binary = atob(base64);
        pixels = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index++) {
            pixels[index] = binary.charCodeAt(index);
        }
    }
    return new File([pixels], filename, { type: 'image/png' });
}

export function canvasToBlob(canvas, mime = 'image/png', quality) {
    return new Promise((resolve, reject) => {
        canvas.toBlob(
            blob => (blob ? resolve(blob) : reject(new Error('图片编码失败'))),
            mime,
            quality,
        );
    });
}

export async function canvasToDataUrlAsync(canvas, mime = 'image/png', quality) {
    if (!canvas.toBlob) return canvas.toDataURL(mime, quality);
    const blob = await canvasToBlob(canvas, mime, quality);
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error || new Error('读取图片数据失败'));
        reader.readAsDataURL(blob);
    });
}

export function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function buildExportCanvas(view, scale = Number(view.el.captureExportScale?.value) || 1, { transparent = true } = {}) {
    const crop = view.doc.crop;
    const pad = hasActiveFrame(view.doc) ? getFramePadding(view.doc) : 0;
    const totalW = crop.width + pad * 2;
    const totalH = crop.height + pad * 2;
    if (totalW * totalH * scale * scale > MAX_PIXELS || Math.max(totalW, totalH) * scale > 16384) {
        throw new Error('导出尺寸过大，请在外观设置中选择 1×，或先裁剪图片');
    }
    const canvas = document.createElement('canvas');
    renderDocument(canvas, view.image, view.doc, { scale, transparent });
    return canvas;
}

export function exportFormatSpec(formatValue) {
    if (formatValue === 'jpeg') return { ext: 'jpg', mime: 'image/jpeg', quality: 0.92, label: 'JPEG', transparent: false };
    if (formatValue === 'webp') return { ext: 'webp', mime: 'image/webp', quality: 0.92, label: 'WebP', transparent: true };
    return { ext: 'png', mime: 'image/png', quality: undefined, label: 'PNG', transparent: true };
}

export async function revealSavedFile(path) {
    if (!path || !window.__TAURI__?.core?.invoke) return;
    await invoke('open_file_location', { path });
}

export async function transformImageFile(image, kind, imageName = '截图.png') {
    const w = image.naturalWidth || image.width;
    const h = image.naturalHeight || image.height;
    const rotate = kind === 'rotate-cw';
    const canvas = document.createElement('canvas');
    canvas.width = rotate ? h : w;
    canvas.height = rotate ? w : h;
    const ctx = canvas.getContext('2d');
    ctx.save();
    if (kind === 'rotate-cw') {
        ctx.translate(h, 0);
        ctx.rotate(Math.PI / 2);
    } else if (kind === 'flip-h') {
        ctx.translate(w, 0);
        ctx.scale(-1, 1);
    } else if (kind === 'flip-v') {
        ctx.translate(0, h);
        ctx.scale(1, -1);
    }
    ctx.drawImage(image, 0, 0);
    ctx.restore();
    const blob = await canvasToBlob(canvas, 'image/png');
    canvas.width = 1;
    canvas.height = 1;
    return new File([blob], imageName, { type: 'image/png' });
}

export function transformPoint(x, y, width, height, kind) {
    if (kind === 'rotate-cw') return { x: height - y, y: x };
    if (kind === 'flip-h') return { x: width - x, y };
    if (kind === 'flip-v') return { x, y: height - y };
    return { x, y };
}

export function transformRect(rect, width, height, kind) {
    const p1 = transformPoint(rect.x, rect.y, width, height, kind);
    const p2 = transformPoint(rect.x + rect.width, rect.y + rect.height, width, height, kind);
    return {
        x: Math.min(p1.x, p2.x),
        y: Math.min(p1.y, p2.y),
        width: Math.abs(p2.x - p1.x),
        height: Math.abs(p2.y - p1.y),
    };
}

export function transformDocumentGeometry(doc, width, height, kind) {
    const crop = transformRect(doc.crop, width, height, kind);
    const objects = (doc.objects || []).map(object => {
        if (object.type === 'pen') {
            return { ...object, points: object.points.map(p => transformPoint(p.x, p.y, width, height, kind)) };
        }
        if (object.type === 'line' || object.type === 'arrow') {
            const p1 = transformPoint(object.x, object.y, width, height, kind);
            const p2 = transformPoint(object.x2, object.y2, width, height, kind);
            return { ...object, x: p1.x, y: p1.y, x2: p2.x, y2: p2.y };
        }
        if (object.type === 'step') {
            const p = transformPoint(object.x, object.y, width, height, kind);
            return { ...object, x: p.x, y: p.y };
        }
        if (object.type === 'text') {
            const box = transformRect(
                { x: object.x, y: object.y, width: object.width || 40, height: object.height || 24 },
                width,
                height,
                kind,
            );
            return { ...object, x: box.x, y: box.y };
        }
        const box = transformRect(object, width, height, kind);
        return { ...object, ...box };
    });
    return { ...doc, crop, objects };
}
