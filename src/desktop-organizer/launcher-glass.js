// Windows supplies the live desktop separately. Only refract content that the
// WebView composites itself (icons, labels, and the controls below the menu).
const RADIUS = 20;
const PAD = 32;
const GAP = 10;

function lensMap(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return '';
    const image = context.createImageData(width, height);
    const pixels = image.data;
    for (let y = 0; y < height; y++) {
        const dy = y + .5 - Math.max(RADIUS, Math.min(height - RADIUS, y + .5));
        for (let x = 0; x < width; x++) {
            const dx = x + .5 - Math.max(RADIUS, Math.min(width - RADIUS, x + .5));
            const distance = Math.hypot(dx, dy);
            const u = Math.min(1, Math.max(0, (distance - RADIUS + 13) / 13));
            // Same convex bevel and Snell refraction as the demo. Encode the
            // inward displacement in the red/green channels, neutral in the middle.
            const slope = u * u * (.35 + .65 * u) / Math.sqrt(1 - .9 * u * u);
            const angle = Math.atan(slope);
            const amount = 12 * Math.tan(angle - Math.asin(Math.sin(angle) / 1.5));
            const k = 255 * amount / (18 * Math.max(1, distance));
            const i = 4 * (y * width + x);
            pixels[i] = 127.5 - dx * k;
            pixels[i+1] = 127.5 - dy * k;
            pixels[i+3] = 255;
        }
    }
    context.putImageData(image, 0, 0);
    return canvas.toDataURL();
}

// The near corner forms a neck to the pointer. Two cubic segments on either
// side let the neck thin independently of the expanding rounded rectangle.
function contour(width, height, progress) {
    const u = 1 - progress;
    const c = PAD - GAP;
    const r = RADIUS - 7 * u;
    const x = PAD - (GAP + 13) * u;
    const right = x + 26 + (width - 26) * progress;
    const bottom = x + 26 + (height - 26) * (1 - u ** 1.18);
    const release = Math.max(0, Math.min(1, (progress - .66) / .34));
    const blend = release * release * (3 - 2 * release);
    const tip = c + (x + .293 * r - c) * blend;
    const bulb = 13 * (1 - blend);
    const neck = x + .293 * r;
    const thickness = (1 - blend) * (8 - 4 * progress);
    const a = neck - thickness, b = neck + thickness;
    return `path("M ${x+r} ${x} H ${right-r} Q ${right} ${x} ${right} ${x+r}
        V ${bottom-r} Q ${right} ${bottom} ${right-r} ${bottom}
        H ${x+r} Q ${x} ${bottom} ${x} ${bottom-r} V ${x+r}
        C ${x} ${x+r*.55} ${a+3} ${b+3} ${a} ${b}
        C ${a-3} ${b-3} ${tip-bulb} ${tip+bulb*.6} ${tip-bulb} ${tip}
        C ${tip-bulb} ${tip-bulb*.55} ${tip-bulb*.55} ${tip-bulb} ${tip} ${tip-bulb}
        C ${tip+bulb*.6} ${tip-bulb} ${b-3} ${a-3} ${b} ${a}
        C ${b+3} ${a+3} ${x+r*.55} ${x} ${x+r} ${x} Z")`.replace(/\s+/g, ' ');
}

export function createLiquidMenu(menu, motion) {
    const bridge = document.createElement('div');
    bridge.className = 'launcher-menu-bridge';
    bridge.setAttribute('aria-hidden', 'true');
    bridge.hidden = true;
    menu.before(bridge);
    const map = document.getElementById('spaceLensMap');
    let lastSize = '';

    // Keep Enter aligned with the pointed row when switching input devices.
    menu.addEventListener('pointermove', event => {
        if (event.pointerType === 'touch') return;
        if (!menu.hasAttribute('data-pointer')) menu.setAttribute('data-pointer', '');
        const row = event.target.closest('button:not(:disabled)');
        if (row && row !== document.activeElement) row.focus({ preventScroll: true });
    });
    menu.addEventListener('keydown', () => menu.removeAttribute('data-pointer'));

    function cancel() {
        motion.cancel(bridge);
        motion.cancel(menu);
        bridge.hidden = true;
    }

    function show(x, y, keyboard, plain) {
        cancel();
        menu.toggleAttribute('data-pointer', !keyboard && !plain);
        const panel = menu.parentElement;
        const w = menu.offsetWidth, h = menu.offsetHeight;
        const place = (at, size, limit) => {
            const before = at + GAP + size > limit - 8 && at > limit / 2;
            const ideal = before ? at - size - GAP : at + GAP;
            const start = Math.max(8, Math.min(ideal, limit - size - 8));
            return { start, before, aligned: ideal === start };
        };
        const horizontal = place(x, w, panel.clientWidth);
        const vertical = place(y, h, panel.clientHeight);
        menu.style.left = horizontal.start + 'px';
        menu.style.top = vertical.start + 'px';
        menu.style.transformOrigin = (x - horizontal.start) + 'px ' + (y - vertical.start) + 'px';

        if (!plain && lastSize !== w + ':' + h) {
            const source = lensMap(w, h);
            if (source) {
                map.setAttribute('href', source);
                lastSize = w + ':' + h;
                menu.classList.add('has-lens');
            }
        }
        if (keyboard || motion.reduced() || plain) return;
        const attached = horizontal.aligned && vertical.aligned;
        if (attached) {
            // Mirror the same silhouette when the popup flips at a window edge.
            Object.assign(bridge.style, {
                left: horizontal.start - PAD + 'px', top: vertical.start - PAD + 'px',
                width: w + PAD * 2 + 'px', height: h + PAD * 2 + 'px',
                transform: `scale(${horizontal.before ? -1 : 1},${vertical.before ? -1 : 1})`
            });
            bridge.hidden = false;
            const frames = Array.from({ length: 17 }, (_, i) => ({
                clipPath: contour(w, h, i / 16),
                opacity: Math.min(1, i / 2, (16 - i) / 4)
            }));
            motion.animate(bridge, frames, { duration: 165, easing: 'cubic-bezier(.22,.52,.23,1)' },
                () => { bridge.hidden = true; });
        }
        motion.animate(menu, [
            { transform: 'scale(.95)', opacity: 0 },
            { transform: 'scale(1.012,1.017)', opacity: 1, offset: .72 },
            { transform: 'none', opacity: 1 }
        ], { delay: attached ? 80 : 0, duration: 160, easing: 'cubic-bezier(.23,1,.32,1)' });
    }
    return { show, cancel };
}
