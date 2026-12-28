const SCALAR_FIELDS = ['title', 'content', 'color', 'pinned', 'category'];

function sameTags(left, right) {
    const a = Array.isArray(left) ? left : [];
    const b = Array.isArray(right) ? right : [];
    return a.length === b.length && a.every((item, index) => item === b[index]);
}

export function sameNoteContent(left, right) {
    return Boolean(left && right
        && ['title', 'content', 'color', 'pinned'].every(key => left[key] === right[key])
        && (left.category ?? '') === (right.category ?? '')
        && sameTags(left.tags, right.tags));
}

export function editableDraft(note) {
    const draft = {
        id: note.id,
        title: note.title,
        content: note.content,
        color: note.color,
        pinned: note.pinned,
        revision: note.revision
    };
    if (typeof note.category === 'string') draft.category = note.category;
    if (Array.isArray(note.tags)) draft.tags = [...note.tags];
    return draft;
}

function cloneDraft(draft) {
    return Array.isArray(draft.tags) ? { ...draft, tags: [...draft.tags] } : { ...draft };
}

// A single writer per note. An acknowledgment advances the revision, but never
// replaces edits made while its request was in flight.
export function createNoteAutosave({
    initialNote,
    save,
    onState = () => {},
    remember = () => {},
    forget = () => {},
    delay = 500,
    schedule = setTimeout,
    cancel = clearTimeout
}) {
    let draft = editableDraft(initialNote);
    let acknowledged = cloneDraft(draft);
    let timer = null;
    let running = null;
    let saving = false;
    let failure = null;
    let disposed = false;

    const dirty = () => !sameNoteContent(draft, acknowledged);
    const snapshot = () => ({
        draft: cloneDraft(draft),
        status: failure ? 'error' : saving ? 'saving' : dirty() ? 'pending' : 'saved',
        error: failure,
        dirty: dirty()
    });
    const notify = () => onState(snapshot());
    const clearTimer = () => {
        if (timer !== null) cancel(timer);
        timer = null;
    };
    const updateRecovery = () => {
        // During a write, even a reverted edit must be retained: the in-flight
        // value may become the server value before the reverted edit is saved.
        if (dirty() || saving) remember(cloneDraft(draft));
        else forget();
    };

    async function drain() {
        while (!disposed && dirty()) {
            const sent = cloneDraft(draft);
            saving = true;
            notify();
            try {
                const saved = await save(sent);
                if (!saved || saved.id !== sent.id || !Number.isSafeInteger(saved.revision)
                    || saved.revision <= sent.revision || !sameNoteContent(saved, sent)) {
                    throw new Error('保存结果无法确认，请重试。');
                }
                acknowledged = editableDraft(saved);
                draft.revision = saved.revision;
                saving = false;
                updateRecovery();
                notify();
            } catch (error) {
                saving = false;
                failure = error instanceof Error ? error : new Error(String(error));
                clearTimer();
                updateRecovery();
                notify();
                throw failure;
            }
        }
        return cloneDraft(acknowledged);
    }

    function flush() {
        clearTimer();
        if (disposed) return Promise.reject(new Error('便签已关闭。'));
        if (failure) return Promise.reject(failure);
        if (running) return running;
        // Deferring drain to a microtask ensures running is installed before
        // callbacks can request another flush.
        running = Promise.resolve().then(drain).finally(() => { running = null; });
        return running;
    }

    function edit(changes) {
        if (disposed) return;
        for (const key of SCALAR_FIELDS) {
            if (Object.hasOwn(changes, key)) draft[key] = changes[key];
        }
        if (Object.hasOwn(changes, 'tags') && Array.isArray(changes.tags)) {
            draft.tags = [...changes.tags];
        }
        clearTimer();
        updateRecovery();
        notify();
        // Failed writes need an explicit retry. Typing must never silently
        // retry a revision conflict or discard a recovery draft.
        if (!failure && dirty() && !saving) {
            timer = schedule(() => {
                timer = null;
                flush().catch(() => {});
            }, delay);
        }
    }

    function syncExternal(changes) {
        if (disposed || !changes) return;
        if (Object.hasOwn(changes, 'category') && typeof changes.category === 'string') {
            if ((draft.category ?? '') === (acknowledged.category ?? '')) draft.category = changes.category;
            acknowledged.category = changes.category;
        }
        notify();
    }

    function retry() {
        if (running) return running;
        failure = null;
        notify();
        return flush();
    }

    notify();
    return {
        edit,
        flush,
        retry,
        syncExternal,
        getState: snapshot,
        dispose() {
            disposed = true;
            clearTimer();
        }
    };
}
