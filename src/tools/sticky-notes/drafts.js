import { parseTags } from './core.js';

// New entries and edits have separate recovery keys per page. Older memo editors
// used body instead of content, and sometimes stored tags as a single string.
function draftKey(view) {
    return `dtkit.notes.draft.${view.instance}.${view.edit?.id || 'new'}`;
}

function quickDraftKey(view) {
    return `dtkit.notes.quick.${view.instance}`;
}

export function findDraft(view) {
    try {
        const legacyPrefix = view.edit ? 'dtkit.memo.edit.' : 'dtkit.memo.compose.';
        let latest;
        for (const key of Object.keys(localStorage)) {
            if (!key.startsWith(legacyPrefix) && !key.startsWith('dtkit.notes.draft.')) continue;
            let draft;
            try { draft = JSON.parse(localStorage.getItem(key)); } catch { continue; }
            if (!draft || draft.id !== view.edit?.id || typeof (draft.content ?? draft.body) !== 'string') continue;
            if (key !== draftKey(view) && latest && latest.time >= draft.time) continue;
            latest = {
                key, time: draft.time, id: draft.id, revision: draft.revision,
                title: draft.title ?? '', content: draft.content ?? draft.body,
                category: typeof draft.category === 'string' ? draft.category : view.edit?.category ?? '',
                tags: Array.isArray(draft.tags) ? draft.tags : parseTags(draft.tags || ''),
                color: draft.color ?? view.edit?.color ?? 'green',
                pinned: draft.pinned ?? view.edit?.pinned ?? false, open: draft.open === true
            };
            if (key === draftKey(view)) break;
        }
        return latest;
    } catch { return null; }
}

export function storeDraft(view, draft) {
    const key = draftKey(view);
    if (!view.edit && !(draft.title || draft.content || draft.tags?.length || draft.category)) {
        localStorage.removeItem(key);
        return;
    }
    localStorage.setItem(key, JSON.stringify({
        ...draft, id: view.edit?.id, revision: view.edit?.revision, time: Date.now()
    }));
}

export function forgetDraft(view) {
    try {
        localStorage.removeItem(draftKey(view));
        const source = view.recovered;
        if (source && JSON.parse(localStorage.getItem(source.key))?.time === source.time) localStorage.removeItem(source.key);
    } catch { /* A committed record is safe even if local storage is unavailable. */ }
    view.recovered = null;
    view.draftError = false;
}

export function loadQuickDraft(view) {
    try {
        const raw = JSON.parse(localStorage.getItem(quickDraftKey(view)) || 'null');
        if (!raw || typeof raw.content !== 'string') return null;
        return {
            title: typeof raw.title === 'string' ? raw.title : '',
            content: raw.content,
            category: typeof raw.category === 'string' ? raw.category : '',
            color: typeof raw.color === 'string' ? raw.color : ''
        };
    } catch { return null; }
}

export function storeQuickDraft(view, draft) {
    try {
        if (!(draft.title || draft.content)) {
            localStorage.removeItem(quickDraftKey(view));
            return;
        }
        localStorage.setItem(quickDraftKey(view), JSON.stringify({ ...draft, time: Date.now() }));
    } catch { /* Optional convenience cache. */ }
}

export function forgetQuickDraft(view) {
    try { localStorage.removeItem(quickDraftKey(view)); }
    catch { /* Optional convenience cache. */ }
}
