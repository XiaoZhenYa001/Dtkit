import { normalizeSpaceSettings } from './space-preferences.js';

export function applyGlassSettings(surface, settings) {
    const values = normalizeSpaceSettings(settings);
    surface.style.setProperty('--glass-opacity', String(values.glassOpacity / 100));
    surface.style.setProperty('--glass-blur', `${values.blur}px`);
    surface.dataset.reducedMotion = String(values.reducedMotion);
}

// A single listener serves the grid, popup and dynamically replaced preview rows.
// Keep the highlight local to the control so blank areas never track the cursor.
export function bindGlassPointer(root, selector) {
    const fine = matchMedia('(hover: hover) and (pointer: fine)');
    const still = matchMedia('(prefers-reduced-motion: reduce)');
    const controller = new AbortController();
    const { signal } = controller;
    let hit = null, frame = 0, clientX = 0;
    function clear() {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        hit?.removeAttribute('data-lens-hit');
        hit?.style.removeProperty('--lens-x');
        hit = null;
    }
    function paint() {
        frame = 0;
        if (!hit?.isConnected || !hit.matches(':hover')) return clear();
        const bounds = hit.getBoundingClientRect();
        if (!bounds.width) return clear();
        hit.style.setProperty('--lens-x', Math.round((clientX - bounds.left) * 100 / bounds.width) + '%');
    }
    function track(event) {
        const next = fine.matches && event.pointerType !== 'touch' && !root.classList.contains('is-dragging')
            ? event.target.closest(selector) : null;
        if (next !== hit) clear();
        if (!next) return;
        if (next.matches(':disabled') || next.closest('[inert],[hidden]')) return clear();
        if (!hit) {
            hit = next;
            hit.setAttribute('data-lens-hit', '');
        }
        if (still.matches || hit.closest('[data-reduced-motion=true]')) return;
        clientX = event.clientX;
        if (!frame) frame = requestAnimationFrame(paint);
    }
    for (const type of ['pointerover', 'pointermove']) root.addEventListener(type, track, { signal, passive: true });
    for (const type of ['pointerleave', 'pointercancel', 'keydown']) root.addEventListener(type, clear, { signal });
    root.addEventListener('scroll', clear, { signal, capture: true });
    window.addEventListener('blur', clear, { signal });
    fine.addEventListener('change', clear, { signal });
    still.addEventListener('change', clear, { signal });
    return { clear, destroy() { clear(); controller.abort(); } };
}
