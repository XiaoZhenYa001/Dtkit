// The WebView and native backdrop share the same short entrance/exit. WAAPI
// keeps the retained page moving while scans run; reversal starts at its pose.
export function createLauncherMotion({ root, panel, material, inner, lists, reducedMotion }) {
    const motions = new Map(), ghosts = new Map();
    const media = panel.ownerDocument.defaultView.matchMedia('(prefers-reduced-motion: reduce)');
    let target = false, surfaceMotion = null, destroyed = false;
    const reduced = () => media.matches || reducedMotion?.() === true;
    const clamp = value => Math.max(0, Math.min(1, value));

    function cancel(element) {
        const entry = motions.get(element);
        if (entry) {
            motions.delete(element); entry.animation.cancel(); entry.onFinish?.();
        }
    }
    function animate(element, frames, { duration = 250, delay = 0, easing = 'linear' } = {}, onFinish) {
        cancel(element);
        if (destroyed || reduced()) { onFinish?.(); return; }
        const animation = element.animate(frames, { duration, delay, easing, fill: 'both' });
        const entry = { animation, onFinish };
        motions.set(element, entry);
        animation.finished.then(() => {
            if (motions.get(element) !== entry) return;
            motions.delete(element); animation.cancel(); onFinish?.();
        }).catch(() => {});
    }
    function springFrames(make) {
        return Array.from({ length: 38 }, (_, index) => {
            const offset = index / 37;
            const progress = index === 37 ? 1 : 1 - Math.exp(-8 * offset) * (Math.cos(10 * offset) + .8 * Math.sin(10 * offset));
            return { offset, ...make(progress, offset) };
        });
    }
    const closedPose = 'translateY(.75%) scale(.975)';
    function finishSurface() {
        const previous = surfaceMotion;
        surfaceMotion = null;
        previous?.animation.cancel();
        root.style.opacity = target ? '1' : '0';
        root.style.transform = target || reduced() ? 'none' : closedPose;
        root.classList.remove('is-moving');
        root.dataset.visible = String(target);
        previous?.resolve(true);
    }
    function setOpen(open, { instant = false } = {}) {
        const style = getComputedStyle(root);
        const from = { opacity: style.opacity, transform: style.transform };
        const previous = surfaceMotion;
        surfaceMotion = null;
        previous?.resolve(false); previous?.animation.cancel();
        target = open;
        const to = { opacity: open ? '1' : '0', transform: open || reduced() ? 'none' : closedPose };
        Object.assign(root.style, to);
        root.classList.add('is-moving');
        if (instant || reduced() || Math.abs(Number(from.opacity) - Number(to.opacity)) < .001 && from.transform === to.transform) {
            finishSurface(); return Promise.resolve(true);
        }
        return new Promise(resolve => {
            const animation = root.animate([from, to], {
                duration: open ? 220 : 180, easing: 'cubic-bezier(.23,1,.32,1)', fill: 'both'
            });
            const entry = { animation, resolve }; surfaceMotion = entry;
            animation.finished.then(() => { if (surfaceMotion === entry) finishSurface(); }).catch(() => {});
        });
    }
    function layout(update, { instant = false } = {}) {
        if (instant || reduced()) { settleCards(); update(); return; }
        const poses = new Map(), layer = lists.querySelector('.launcher-exits');
        const oldNodes = [...lists.querySelectorAll('.launcher-card[data-id]')];
        const viewport = lists.getBoundingClientRect();
        const nearViewport = rect => rect.bottom >= viewport.top - 50 && rect.top <= viewport.bottom + 50;
        for (const node of oldNodes) {
            const rect = node.getBoundingClientRect();
            if (nearViewport(rect)) poses.set(node.dataset.id, { rect, opacity: Number(getComputedStyle(node).opacity) });
        }
        for (const [id, node] of ghosts) if (!poses.has(id)) poses.set(id, { rect: node.getBoundingClientRect(), opacity: Number(getComputedStyle(node).opacity) });
        for (const node of oldNodes) cancel(node);
        update();
        const current = [...lists.querySelectorAll('.launcher-card[data-id]')], ids = new Set(current.map(node => node.dataset.id));
        for (const id of ids) {
            const ghost = ghosts.get(id);
            if (ghost) { cancel(ghost); ghost.remove(); ghosts.delete(id); }
        }
        const base = lists.getBoundingClientRect();
        // Measure destinations together before inserting any exit artwork.
        const destinations = current.map(node => node.getBoundingClientRect());
        for (const node of oldNodes) if (poses.has(node.dataset.id) && !ids.has(node.dataset.id)) {
            const pose = poses.get(node.dataset.id), clone = node.cloneNode(true), id = node.dataset.id;
            clone.removeAttribute('data-id'); clone.inert = true;
            Object.assign(clone.style, { position: 'absolute', left: `${pose.rect.x - base.x + lists.scrollLeft}px`, top: `${pose.rect.y - base.y + lists.scrollTop}px`, width: `${pose.rect.width}px`, height: `${pose.rect.height}px`, transform: 'none', opacity: String(pose.opacity) });
            layer.append(clone); ghosts.set(id, clone);
            animate(clone, [{ opacity: pose.opacity, transform: 'none' }, { opacity: 0, transform: 'translateY(-7px) scale(.93)' }], { duration: 150, easing: 'cubic-bezier(.23,1,.32,1)' }, () => { clone.remove(); if (ghosts.get(id) === clone) ghosts.delete(id); });
        }
        current.forEach((node, index) => {
            const to = destinations[index], from = poses.get(node.dataset.id);
            if (!nearViewport(to) || !to.width || !to.height) return;
            const dx = from ? from.rect.x + from.rect.width / 2 - to.x - to.width / 2 : 0;
            const dy = from ? from.rect.y + from.rect.height / 2 - to.y - to.height / 2 : 12;
            const sx = from ? from.rect.width / to.width : .95, sy = from ? from.rect.height / to.height : .95;
            const opacity = from?.opacity ?? 0;
            if (Math.abs(dx) < .3 && Math.abs(dy) < .3 && Math.abs(sx - 1) < .003 && opacity > .99) return;
            animate(node, springFrames((s, t) => ({ transform: `translate(${dx * (1 - s)}px,${dy * (1 - s)}px) scale(${sx + (1 - sx) * s},${sy + (1 - sy) * s})`, opacity: clamp(opacity + (1 - opacity) * Math.min(1, t * 4)) })), { duration: 260, delay: from ? 0 : Math.min(index * 8, 32) });
        });
    }
    function indicator(nav, button, instant = false) {
        const lens = nav.querySelector('.filter-indicator');
        if (!lens || nav.hidden || !button) return;
        // Layout coordinates ignore the native panel's simultaneous opening scale.
        // Read the live local transform before cancelling an interrupted glide.
        const x = button.offsetLeft, y = button.offsetTop, width = button.offsetWidth, height = button.offsetHeight;
        if (!width) return;
        const pose = getComputedStyle(lens).transform;
        const previous = pose === 'none' ? null : new DOMMatrixReadOnly(pose);
        const oldWidth = previous ? lens.offsetWidth * previous.a : 0;
        const oldHeight = previous ? lens.offsetHeight * previous.d : 0;
        const frame = (left, top, w, h) => ({
            transform: `translate(${left}px,${top}px) scale(${w / width},${h / height})`
        });
        const end = frame(x, y, width, height);
        cancel(lens);
        Object.assign(lens.style, { width: `${width}px`, height: `${height}px`, ...end });
        if (instant || !oldWidth || reduced()) return;
        const distance = x + width / 2 - previous.e - oldWidth / 2;
        if (Math.abs(distance) < .5 && Math.abs(width - oldWidth) < .5 && Math.abs(height - oldHeight) < .5) return;

        // The leading edge travels further than the trailing one, then they meet.
        // Cap the stretch so a long jump never washes over the whole filter bar.
        const stretch = Math.min(width * .38, Math.abs(distance) * .25);
        const middle = (oldWidth + width) / 2 + stretch;
        const squeeze = Math.min(2, stretch * .1);
        animate(lens, [
            frame(previous.e, previous.f, oldWidth, oldHeight),
            frame(x + (width - middle - distance) / 2, y + squeeze / 2, middle, height - squeeze),
            end
        ], { duration: 250, easing: 'cubic-bezier(.23,1,.32,1)' });
    }
    function settleCards() {
        for (const element of [...motions.keys()]) cancel(element);
        for (const ghost of ghosts.values()) ghost.remove(); ghosts.clear();
    }
    function settle() {
        settleCards();
        finishSurface();
    }
    media.addEventListener('change', settle);
    root.style.opacity = '0'; root.style.transform = closedPose;
    material.style.transform = 'none'; material.style.opacity = '1';
    inner.style.transform = 'none'; inner.style.opacity = '1';
    return {
        setOpen, layout, indicator, animate, cancel, reduced,
        refresh: () => { if (reduced()) settle(); },
        destroy() {
            destroyed = true; media.removeEventListener('change', settle);
            surfaceMotion?.resolve(false); surfaceMotion?.animation.cancel(); surfaceMotion = null;
            for (const element of [...motions.keys()]) cancel(element);
            for (const ghost of ghosts.values()) ghost.remove(); ghosts.clear();
        }
    };
}
