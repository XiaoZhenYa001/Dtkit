const linear = value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
const gamma = value => value <= .00313 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - .055;

// Native artwork arrives both with the scan and later from the Windows shell.
// Inspect only the loaded thumbnail, weighting translucent pixels by coverage.
export function observeIconTones(root) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 20;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    root.addEventListener('load', event => {
        const image = event.target;
        if (!context || !image.matches?.('img.file-icon-img') || !image.currentSrc.startsWith('data:image/png')) return;
        context.clearRect(0, 0, 20, 20);
        context.drawImage(image, 0, 0, 20, 20);
        const pixels = context.getImageData(0, 0, 20, 20).data;
        let coverage = 0, dark = 0, pale = 0;
        for (let i = 0; i < pixels.length; i += 4) {
            const alpha = pixels[i + 3] / 255;
            if (alpha < .2) continue;
            const luma = .2126 * linear(pixels[i] / 255) + .7152 * linear(pixels[i + 1] / 255) + .0722 * linear(pixels[i + 2] / 255);
            coverage += alpha;
            if (luma < .085) dark += alpha;
            if (luma > .73) pale += alpha;
        }
        if (coverage && dark > coverage * .76) image.dataset.tone = 'dark';
        else if (coverage && pale > coverage * .76) image.dataset.tone = 'pale';
        else delete image.dataset.tone;
    }, true);
}

// The native 9 × 5 grid samples the desktop before applying the glass tint.
export function glassLuminance(grid, x, y, lightGlass, opacity) {
    const gx = Math.max(0, Math.min(8, (x - .05) / .1125));
    const gy = Math.max(0, Math.min(4, (y - .05) / .225));
    const ix = Math.min(7, Math.floor(gx)), iy = Math.min(3, Math.floor(gy));
    const i = iy * 9 + ix;
    const mix = (left, right, weight) => left + (right - left) * weight;
    const above = mix(grid[i], grid[i + 1], gx - ix);
    const below = mix(grid[i + 9], grid[i + 10], gx - ix);
    const luminance = mix(above, below, gy - iy);
    // Approximate the central neutral tint in sRGB before comparing relative luminance.
    return linear(mix(gamma(luminance), lightGlass ? .90 : .18, opacity * .43));
}
