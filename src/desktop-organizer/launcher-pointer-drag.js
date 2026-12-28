// Keep internal rearrangement in the WebView. Native file dragging hands the
// gesture to Windows and may stop delivering DOM dragover events.
export function bindLauncherPointerDrag({ root, lists, start, hover, drop, cancel, reducedMotion }) {
    let pointer = null, ghost = null, frame = 0, suppressClick = false;

    function reset() {
        const current = pointer;
        pointer = null;
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        if (ghost) { suppressClick = true; ghost.remove(); ghost = null; }
        if (current && lists.hasPointerCapture(current.id)) lists.releasePointerCapture(current.id);
    }
    function paint(time) {
        frame = 0;
        if (!pointer || !ghost) return;
        const { x, y } = pointer;
        const bounds = root.getBoundingClientRect();
        const viewport = lists.getBoundingClientRect();
        const left = Math.max(4, Math.min(x - bounds.left + 14, bounds.width - pointer.ghostWidth - 4));
        const top = y + 48 < bounds.bottom ? y - bounds.top + 12 : y - bounds.top - 42;
        // Keep the drop coordinates exact; only the floating copy deforms.
        const dt = Math.min(50, Math.max(4, time - pointer.time));
        const follow = 1 - Math.exp(-dt / 32);
        pointer.vx += ((x - pointer.lastX) / dt - pointer.vx) * follow;
        pointer.vy += ((y - pointer.lastY) / dt - pointer.vy) * follow;
        const speed = Math.hypot(pointer.vx, pointer.vy);
        const stretch = reducedMotion() || speed < .02 ? 0 : .055 * Math.tanh(speed / 1.2);
        const length = 1 + stretch, width = 1 / length;
        const nx = speed ? pointer.vx / speed : 1, ny = speed ? pointer.vy / speed : 0;
        const skew = (length - width) * nx * ny;
        const xx = width + (length - width) * nx * nx, yy = width + (length - width) * ny * ny;
        ghost.style.transform = `translate3d(${left}px,${top}px,0) matrix(${xx},${skew},${skew},${yy},0,0)`;
        pointer.time = time; pointer.lastX = x; pointer.lastY = y;
        if (stretch > 0) frame = requestAnimationFrame(paint);
        if (x >= viewport.left && x <= viewport.right && y >= viewport.top && y < viewport.bottom) {
            const edge = Math.min(36, viewport.height / 4);
            const velocity = Math.max(0, y - viewport.bottom + edge) - Math.max(0, viewport.top + edge - y);
            const previous = lists.scrollTop;
            if (velocity) lists.scrollTop += Math.sign(velocity) * Math.ceil(Math.abs(velocity) / 3);
            if (!frame && lists.scrollTop !== previous) frame = requestAnimationFrame(paint);
        }
        hover(document.elementFromPoint(x, y), x, y);
    }
    lists.addEventListener('pointerdown', event => {
        if (pointer || !event.isPrimary || event.button !== 0 || event.pointerType === 'touch') return;
        const node = event.target.closest('.launcher-card[data-id]');
        if (!node || event.target.closest('.pin-button')) return;
        suppressClick = false;
        pointer = { id: event.pointerId, node, startX: event.clientX, startY: event.clientY };
    });
    document.addEventListener('pointermove', event => {
        if (!pointer || event.pointerId !== pointer.id) return;
        if (!(event.buttons & 1)) { cancel(); return; }
        pointer.x = event.clientX; pointer.y = event.clientY;
        if (!ghost) {
            if (Math.hypot(pointer.x - pointer.startX, pointer.y - pointer.startY) < 6) return;
            const node = pointer.node;
            if (!start(node)) { reset(); return; }
            lists.setPointerCapture(pointer.id);
            ghost = document.createElement('div');
            ghost.className = 'drag-ghost';
            ghost.style.willChange = 'transform';
            ghost.inert = true; ghost.setAttribute('aria-hidden', 'true');
            ghost.append(node.querySelector('.file-art').cloneNode(true), node.querySelector('.file-name').cloneNode(true));
            root.append(ghost);
            pointer.ghostWidth = ghost.offsetWidth;
            pointer.time = performance.now() - 16;
            pointer.vx = pointer.vy = 0;
            pointer.lastX = pointer.startX; pointer.lastY = pointer.startY;
        }
        event.preventDefault();
        if (!frame) frame = requestAnimationFrame(paint);
    });
    document.addEventListener('pointerup', event => {
        if (!pointer || event.pointerId !== pointer.id) return;
        if (!ghost) { reset(); return; }
        drop(document.elementFromPoint(event.clientX, event.clientY), event.clientX, event.clientY);
    });
    function interrupted(event) {
        if (pointer?.id === event.pointerId) cancel();
    }
    lists.addEventListener('lostpointercapture', interrupted);
    document.addEventListener('pointercancel', interrupted);
    window.addEventListener('blur', cancel);
    root.addEventListener('pointerdown', () => { suppressClick = false; }, true);
    root.addEventListener('click', event => {
        if (suppressClick && event.detail) { event.preventDefault(); event.stopImmediatePropagation(); }
    }, true);
    root.addEventListener('dragstart', event => event.preventDefault());
    return reset;
}
