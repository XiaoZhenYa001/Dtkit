// Keep internal rearrangement in the WebView. Native file dragging hands the
// gesture to Windows and may stop delivering DOM dragover events.
export function bindLauncherPointerDrag({ root, lists, start, hover, drop, cancel }) {
    let pointer = null, ghost = null, frame = 0, suppressClick = false;

    function reset() {
        const current = pointer;
        pointer = null;
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        if (ghost) { suppressClick = true; ghost.remove(); ghost = null; }
        if (current && lists.hasPointerCapture(current.id)) lists.releasePointerCapture(current.id);
    }
    function paint() {
        frame = 0;
        if (!pointer || !ghost) return;
        const { x, y } = pointer;
        const bounds = root.getBoundingClientRect();
        const left = Math.max(4, Math.min(x - bounds.left + 14, bounds.width - pointer.ghostWidth - 4));
        const top = y + 48 < bounds.bottom ? y - bounds.top + 12 : y - bounds.top - 42;
        ghost.style.transform = `translate3d(${left}px,${top}px,0)`;
        const viewport = lists.getBoundingClientRect();
        if (x >= viewport.left && x <= viewport.right && y >= viewport.top && y < viewport.bottom) {
            const edge = Math.min(36, viewport.height / 4);
            const velocity = Math.max(0, y - viewport.bottom + edge) - Math.max(0, viewport.top + edge - y);
            const previous = lists.scrollTop;
            if (velocity) lists.scrollTop += Math.sign(velocity) * Math.ceil(Math.abs(velocity) / 3);
            if (lists.scrollTop !== previous) frame = requestAnimationFrame(paint);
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
