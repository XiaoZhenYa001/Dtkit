import { normalizeSpaceSettings } from './space-preferences.js';

export function applyGlassSettings(surface, settings) {
    const values = normalizeSpaceSettings(settings);
    surface.style.setProperty('--glass-opacity', String(values.glassOpacity / 100));
    surface.style.setProperty('--glass-blur', `${values.blur}px`);
    surface.dataset.reducedMotion = String(values.reducedMotion);
}
