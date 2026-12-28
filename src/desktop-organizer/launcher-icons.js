// Original vector fallbacks; software keeps its own recognizable artwork.
// The SVGs remain sharp at every display scale and share one optical grid.
let serial = 0;
export function launcherFallbackIcon(file) {
    const id = `space-art-${++serial}`;
    const svg = content => `<svg class="launcher-glyph" viewBox="0 0 64 64" aria-hidden="true" focusable="false">${content}</svg>`;
    if (file.is_folder) return svg(`
        <defs><linearGradient id="${id}" x2="0" y2="1"><stop stop-color="#83dcff"/><stop offset="1" stop-color="#34a4ec"/></linearGradient></defs>
        <path d="M5 17a5 5 0 0 1 5-5h13l6 6h25a5 5 0 0 1 5 5v28a5 5 0 0 1-5 5H10a5 5 0 0 1-5-5Z" fill="#2999db"/>
        <path d="M5 23a5 5 0 0 1 5-5h44a5 5 0 0 1 5 5v5H5Z" fill="#c9f0ff"/>
        <rect x="4" y="23" width="56" height="33" rx="5" fill="url(#${id})"/>
        <path d="M10 24h44" stroke="#fff" stroke-opacity=".65" stroke-linecap="round"/>
        <path d="M10 54h44" stroke="#1d80be" stroke-opacity=".4" stroke-linecap="round"/>`);
    if (file.category === 'document') return svg(`
        <defs><linearGradient id="${id}" x2="0" y2="1"><stop stop-color="#fff"/><stop offset="1" stop-color="#dce5ef"/></linearGradient></defs>
        <path d="M16 5h22l12 12v39a4 4 0 0 1-4 4H16a4 4 0 0 1-4-4V9a4 4 0 0 1 4-4Z" fill="url(#${id})"/>
        <path d="M38 5v9a3 3 0 0 0 3 3h9" fill="#b4c4d5"/>
        <path d="M21 27h20M21 33h20M21 39h13" fill="none" stroke="#8fa3ba" stroke-width="2.4" stroke-linecap="round"/>`);
    if (file.category === 'image') return svg(`
        <rect x="7" y="7" width="50" height="50" rx="11" fill="#edf8ff"/>
        <rect x="12" y="12" width="40" height="40" rx="7" fill="#92d3ed"/>
        <circle cx="41" cy="23" r="5" fill="#fff3b5"/>
        <path d="m12 43 12-14 13 14 6-7 9 11v1a4 4 0 0 1-4 4H16a4 4 0 0 1-4-4Z" fill="#52b39c"/>
        <path d="m12 47 12-8 15 13H16a4 4 0 0 1-4-4Z" fill="#2e8d91"/>`);
    if (file.category === 'program') return svg(`
        <g stroke="#fff" stroke-opacity=".44" stroke-width="1.2">
            <rect x="11" y="11" width="19" height="19" rx="6" fill="#459dff"/>
            <rect x="34" y="11" width="19" height="19" rx="6" fill="#71ddcd"/>
            <rect x="11" y="34" width="19" height="19" rx="6" fill="#ffb156"/>
            <rect x="34" y="34" width="19" height="19" rx="6" fill="#9183f5"/>
        </g>`);
    if (file.category === 'archive') return svg(`
        <defs><linearGradient id="${id}" x2=".2" y2="1"><stop stop-color="#ffe09c"/><stop offset="1" stop-color="#efa039"/></linearGradient></defs>
        <rect x="11" y="10" width="42" height="44" rx="8" fill="url(#${id})" stroke="#ffe6b6"/>
        <path d="M32 10v23" stroke="#995119" stroke-width="6" stroke-dasharray="3 2"/>
        <rect x="26" y="34" width="12" height="13" rx="3" fill="#a56527"/>
        <rect x="29" y="40" width="6" height="4" rx="1" fill="#ffdf9b"/>`);
    if (file.category === 'video') return svg(`
        <defs><linearGradient id="${id}" x2=".3" y2="1"><stop stop-color="#c2a6ff"/><stop offset="1" stop-color="#6952de"/></linearGradient></defs>
        <rect x="15" y="11" width="34" height="30" rx="6" fill="#ede3ff"/>
        <rect x="9" y="16" width="46" height="36" rx="9" fill="url(#${id})" stroke="#efe6ff"/>
        <path d="M27 27Q27 24 30 26L41 33Q43 34 41 36L30 43Q27 45 27 42Z" fill="#fff"/>`);
    if (file.category === 'audio') return svg(`
        <defs><linearGradient id="${id}" x2=".25" y2="1"><stop stop-color="#ffaf99"/><stop offset="1" stop-color="#ec426f"/></linearGradient></defs>
        <rect x="10" y="10" width="44" height="44" rx="13" fill="url(#${id})" stroke="#ffd9d8"/>
        <path d="M28 41V24l15-4v17M28 28l15-4" fill="none" stroke="white" stroke-width="3" stroke-linejoin="round"/>
        <g fill="white"><ellipse cx="24" cy="41" rx="5.5" ry="4.5"/><ellipse cx="39" cy="37" rx="5.5" ry="4.5"/></g>`);
    return svg('<path d="m26 36 12-12m-16 6-3 3a9 9 0 0 0 13 13l6-6m4-10 3-3a9 9 0 0 0-13-13l-6 6" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round"/>');
}
