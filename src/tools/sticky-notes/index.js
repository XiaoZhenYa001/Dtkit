import { registerTool } from '../toolRegistry.js';
import { escapeHtml as esc } from '../../core/html.js';
import { template, icon } from './template.js';
import { createNoteAutosave } from '../../sticky-note/autosave.js';
import { renderNoteMarkdown, toggleNoteTask, formatNoteSelection, continueNoteList, findNoteMatches, noteStats, MAX_NOTE_LENGTH } from '../../sticky-note/editor-model.js';
import { renderCalendar, timelineBody } from './timeline.js';
import { findDraft, storeDraft, forgetDraft, loadQuickDraft, storeQuickDraft, forgetQuickDraft } from './drafts.js';
import {
    localDay, relativeDateLabel, formatDayHeading, parseTags, COLORS, LIMITS, TEMPLATES,
    DEFAULT_CATEGORIES, CATEGORY_TONES, categoryTone, normalizeCategoryName, loadPrefs, savePrefs,
    extractSearchSnippet, highlightText, normalizeNote, filterNotes, validateSeed, makeBackup, parseImport, noteMarkdown, safeFilename
} from './core.js';
import '../../css/tools/sticky-notes.css';

let currentView;
const alive = view => Boolean(view && currentView === view && !view.controller.signal.aborted);
const node = (view, id) => view.root.querySelector('#' + id);
const invoke = (command, args = {}) => window.__TAURI__.core.invoke(command, args);
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const filterLabels = { all: '全部记录', active: '未完成', pinned: '已置顶', opened: '桌面上', completed: '已完成', archive: '已归档', trash: '回收站' };
const filters = Object.keys(filterLabels);

function todayIso() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function notice(view, text = '', error = false, undo = null) {
    if (!alive(view)) return;
    clearTimeout(view.noticeTimer);
    if (text && !undo && !error) view.noticeTimer = setTimeout(() => notice(view), 3200);
    node(view, 'notesNotice').hidden = !text;
    node(view, 'notesNoticeText').textContent = text;
    node(view, 'notesNotice').classList.toggle('is-error', error);
    const inline = node(view, 'notesComposeNotice');
    if (inline) { inline.textContent = error && node(view, 'notesComposer').open ? text : ''; inline.hidden = !inline.textContent; }
    node(view, 'notesUndo').hidden = !undo;
    view.undo = undo;
}

function animate(view, element, frames, options = {}) {
    if (reduced() || !element.animate) return null;
    const animation = element.animate(frames, { duration: 240, easing: 'cubic-bezier(.23,1,.32,1)', ...options });
    view.animations.add(animation);
    animation.finished.catch(() => {}).finally(() => view.animations.delete(animation));
    return animation;
}

function applyTextEdit(field, change) {
    if (!change || !field || field.disabled) return false;
    field.focus({ preventScroll: true });
    field.setSelectionRange(change.from, change.to);
    if (!document.execCommand('insertText', false, change.replacement)) {
        field.setRangeText(change.replacement, change.from, change.to, 'end');
        field.dispatchEvent(new Event('input', { bubbles: true }));
    }
    field.setSelectionRange(change.selectionStart, change.selectionEnd);
    return true;
}

function insertDateAtCaret(field) {
    if (!field || field.disabled) return false;
    const replacement = todayIso();
    const from = field.selectionStart, to = field.selectionEnd;
    if (field.value.length - (to - from) + replacement.length > MAX_NOTE_LENGTH) return false;
    return applyTextEdit(field, { from, to, replacement, selectionStart: from + replacement.length, selectionEnd: from + replacement.length });
}

function allCategoryEntries(view) {
    const map = new Map();
    for (const item of view.prefs.categories) map.set(item.name, item.tone);
    for (const note of view.notes) {
        if (!note.trashedAt && note.category && !map.has(note.category)) {
            map.set(note.category, categoryTone(note.category, view.prefs.categories));
        }
    }
    return [...map.entries()].map(([name, tone]) => ({ name, tone }));
}

function previewContent(note, query) {
    if (query.trim()) {
        const snippet = extractSearchSnippet(note.content, query, 700);
        return highlightText(snippet, query, esc);
    }
    const text = note.content.slice(0, 700);
    const tags = new Set(note.tags.slice(0, 3).map(tag => '#' + tag));
    let fenced = false;
    return text.split('\n').map(line => {
        if (/^\s*```/.test(line)) fenced = !fenced;
        if (fenced) return esc(line);
        if (line.trim().split(/\s+/).every(word => tags.has(word))) return '';
        const task = line.match(/^\s*[-*+] \[([ xX])\]\s(.*)/);
        if (task) return `<span class="notes-check${task[1] === ' ' ? '' : ' is-done'}">${task[1] === ' ' ? '<i></i>' : icon('checkCircle')}${esc(task[2].replace(/\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|==([^=\n]+)==/g, '$1$2$3'))}</span>`;
        return esc(line.replace(/^#{1,6}\s+/, '').replace(/\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|==([^=\n]+)==/g, '$1$2$3'));
    }).join('\n').trim();
}

function categoryPillHtml(view, note, interactive = true) {
    if (!note.category) return '';
    const tone = categoryTone(note.category, view.prefs.categories);
    if (!interactive) return `<span class="notes-cat-pill" data-tone="${tone}"><i></i>${esc(note.category)}</span>`;
    return `<button type="button" class="notes-cat-pill" data-filter-category-pill="${esc(note.category)}" data-tone="${tone}" title="筛选分类：${esc(note.category)}"><i></i>${esc(note.category)}</button>`;
}

function cardContent(view, note) {
    const title = note.title.trim() || '无标题随记', busy = view.pending.has(note.id), trash = Boolean(note.trashedAt);
    const selected = view.selected.has(note.id), query = node(view, 'notesSearch').value;
    const action = (name, label, symbol = name, disabled = false) => `<button type="button" data-note-action="${name}" ${busy || disabled ? 'disabled' : ''} title="${esc(label)}" aria-label="${esc(label + ' ' + title)}">${icon(symbol)}<span>${label}</span></button>`;
    const timeline = view.layout === 'timeline';
    const cardPrimaryAction = view.selecting ? 'select' : 'card-primary';
    const organization = action(note.libraryPinned ? 'unpin' : 'pin', note.libraryPinned ? '取消列表置顶' : '列表置顶', 'pin')
        + action(note.archived ? 'unarchive' : 'archive', note.archived ? '取消归档' : '归档', 'archive');
    const categories = allCategoryEntries(view);
    const catMenu = trash ? '' : `<div class="notes-menu-categories" role="group" aria-label="设置分类"><span>分类</span><div><button type="button" data-note-set-category="" aria-pressed="${!note.category}">无</button>${categories.map(({ name, tone }) => `<button type="button" data-note-set-category="${esc(name)}" data-tone="${tone}" aria-pressed="${note.category === name}"><i></i>${esc(name)}</button>`).join('')}</div></div>`;
    const timeDisplay = relativeDateLabel(note.trashedAt || note.updatedAt);
    return `<div class="notes-card__top"><div class="notes-card__badges">${trash || view.selecting ? '' : action(note.completed ? 'reopen' : 'complete', note.completed ? '重新打开' : '完成', note.completed ? 'undo' : 'checkCircle')}${categoryPillHtml(view, note, !trash && !view.selecting)}${note.libraryPinned && !trash ? `<span title="列表置顶">${icon('pin')}置顶</span>` : ''}${note.archived && !trash ? `<span title="已归档">${icon('archive')}</span>` : ''}<span>${trash ? '回收站' : note.opened ? '桌面已打开' : ''}</span></div><button class="notes-card__select" type="button" data-note-action="select" aria-label="选择 ${esc(title)}" aria-pressed="${selected}">${selected ? icon('check') : ''}</button></div>
        ${timeline ? timelineBody(note, title, view.selecting, busy, view.expanded.has(note.id)) : `<button class="notes-card__content" type="button" data-note-action="${cardPrimaryAction}" ${busy || (trash && !view.selecting) ? 'disabled' : ''}><h3>${highlightText(title, query, esc)}</h3><p class="${note.content ? '' : 'is-empty'}">${note.content ? previewContent(note, query) : '空白随记'}</p></button>`}
        <div class="notes-card__meta">${note.progress.total ? `<span class="notes-card__progress">${icon('checklist')} ${note.progress.done}/${note.progress.total} 项完成</span>` : ''}<div class="notes-card__tags">${note.tags.slice(0, timeline ? undefined : 3).map(tag => `<button type="button" data-note-tag="${esc(tag)}">#${esc(tag)}</button>`).join('')}</div></div>
        <div class="notes-card__footer" data-updated="${esc(timeDisplay)}"><time datetime="${new Date(note.updatedAt).toISOString()}" title="${esc(new Date(note.updatedAt).toLocaleString('zh-CN'))}">${esc(timeDisplay)}</time><div class="notes-card__actions">${trash ? action('restore', '恢复', 'restore') : (note.opened ? '' : action('edit', '编辑')) + action('open', note.opened ? '显示便签' : '贴到桌面', 'arrowUpRight')}
        <details class="notes-card-menu"><summary title="更多操作" aria-label="${esc(title)}的更多操作">${icon('more')}</summary><div class="notes-card-menu__panel">${trash ? action('delete', '永久删除', 'trash') : catMenu + organization + action('copy', '复制文字', 'copy') + action('duplicate', '创建副本', 'duplicate') + action('export', '导出 Markdown', 'download') + (note.opened ? action('close', '收起小窗', 'close') : '') + action('trash', '移入回收站', 'trash', note.opened)}</div></details></div></div>`;
}

// Keep surviving cards in the DOM: focus, open menus and spatial relationships survive refreshes.
function measureCards(view) {
    const positions = new Map();
    for (const [id, card] of view.cards) {
        positions.set(id, { rect: card.getBoundingClientRect(), opacity: getComputedStyle(card).opacity });
        card._motion?.cancel(); card._motion = null;
    }
    return positions;
}

function renderCards(view, notes, before) {
    const list = node(view, 'notesList');
    const focused = list.contains(document.activeElement) ? document.activeElement : null;
    const nextIds = new Set(notes.map(note => note.id));
    list.querySelector('.notes-empty')?.remove();
    for (const [id, card] of view.cards) {
        if (nextIds.has(id)) continue;
        view.cards.delete(id);
        const { rect, opacity } = before.get(id), parent = list.getBoundingClientRect();
        card.inert = true; card.setAttribute('aria-hidden', 'true');
        card.removeAttribute('data-note-id');
        card.style.position = 'absolute'; card.style.left = rect.left - parent.left + 'px'; card.style.top = rect.top - parent.top + 'px';
        card.style.width = rect.width + 'px'; card.style.height = rect.height + 'px'; card.style.zIndex = '0';
        const animation = animate(view, card, [{ opacity, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.95)' }], { duration: 160, fill: 'forwards' });
        const exit = { card, animation }; view.exiting.set(id, exit);
        const remove = () => { if (view.exiting.get(id) === exit) { card.remove(); view.exiting.delete(id); } };
        if (animation) animation.finished.catch(() => {}).finally(remove); else remove();
    }
    const existingDividers = new Map([...list.querySelectorAll('.notes-day-divider')].map(el => [el.dataset.day, el]));
    const usedDays = new Set();
    let lastDay = null;
    let previous = null;
    const place = element => {
        let next = previous ? previous.nextElementSibling : list.firstElementChild;
        while (next && next.inert) next = next.nextElementSibling;
        if (next !== element) list.insertBefore(element, next);
        previous = element;
    };
    const categoryKey = JSON.stringify(view.prefs.categories);
    for (const note of notes) {
        if (view.layout === 'timeline' && note.day !== lastDay) {
            lastDay = note.day;
            usedDays.add(note.day);
            let divider = existingDividers.get(note.day);
            const heading = formatDayHeading(note.day);
            if (!divider) {
                divider = document.createElement('div');
                divider.className = 'notes-day-divider';
                divider.dataset.day = note.day;
                divider.innerHTML = `<span>${esc(heading)}</span>`;
            } else if (divider.textContent !== heading) {
                divider.innerHTML = `<span>${esc(heading)}</span>`;
            }
            place(divider);
        }
        let card = view.cards.get(note.id), fresh = !card;
        let reenterOpacity = 0;
        const exiting = view.exiting.get(note.id);
        if (!card && exiting) {
            card = exiting.card; reenterOpacity = getComputedStyle(card).opacity;
            view.exiting.delete(note.id); exiting.animation?.cancel();
            for (const property of ['position', 'left', 'top', 'width', 'height', 'zIndex']) card.style[property] = '';
            card.inert = false; card.removeAttribute('aria-hidden'); card.dataset.noteId = note.id; view.cards.set(note.id, card);
        }
        if (!card) { card = document.createElement('article'); card.className = 'notes-card'; card.dataset.noteId = note.id; view.cards.set(note.id, card); }
        const signature = JSON.stringify([note.title, note.content.slice(0, 700), note.content.length, note.color, note.category, note.pinned, note.libraryPinned, note.archived, note.revision, view.layout, note.opened, note.completed, note.trashedAt, note.updatedAt,
            note.tags, note.progress, view.pending.has(note.id), view.selected.has(note.id), view.selecting, view.expanded.has(note.id), view.prefs.cardClickAction, categoryKey, node(view, 'notesSearch').value]);
        if (card._signature !== signature) {
            const menuOpen = card.querySelector('details')?.open;
            const focusedControl = card.contains(document.activeElement) ? document.activeElement : null;
            const focusKey = !focusedControl ? null : focusedControl.matches('summary') ? 'summary' : focusedControl.matches('.notes-card__content') ? 'content'
                : focusedControl.dataset.noteTag ? 'tag' : focusedControl.dataset.noteAction;
            const focusTag = focusedControl?.dataset.noteTag;
            card.innerHTML = cardContent(view, note); card._signature = signature;
            if (menuOpen) card.querySelector('details').open = true;
            const restoreFocus = focusKey === 'summary' ? card.querySelector('summary') : focusKey === 'content' ? card.querySelector('.notes-card__content')
                : focusKey === 'tag' ? [...card.querySelectorAll('[data-note-tag]')].find(button => button.dataset.noteTag === focusTag)
                    : focusKey ? [...card.querySelectorAll('[data-note-action]')].find(button => button.dataset.noteAction === focusKey && !button.matches('.notes-card__content')) : null;
            if (focusedControl) (restoreFocus || card.querySelector('summary'))?.focus({ preventScroll: true });
        }
        const tone = note.category ? categoryTone(note.category, view.prefs.categories) : '';
        card.dataset.completed = String(note.completed); card.dataset.color = note.color;
        card.dataset.selected = String(view.selected.has(note.id)); card.dataset.selecting = String(view.selecting);
        card.dataset.urgent = String(!note.trashedAt && !note.completed && tone === 'danger');
        card.classList.toggle('is-selected', view.selected.has(note.id)); card.classList.toggle('is-pending', view.pending.has(note.id));
        place(card);
        if (fresh) card._motion = animate(view, card, [{ opacity: reenterOpacity, transform: `translateY(${exiting ? 0 : 12}px) scale(.98)` }, { opacity: 1, transform: 'none' }]);
    }
    for (const [day, divider] of existingDividers) {
        if (view.layout !== 'timeline' || !usedDays.has(day)) divider.remove();
    }
    if (focused?.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true });
    for (const [id, card] of view.cards) {
        const measured = before.get(id); if (!measured) continue;
        const old = measured.rect, now = card.getBoundingClientRect(), dx = old.left - now.left, dy = old.top - now.top;
        const sx = now.width ? old.width / now.width : 1, sy = now.height ? old.height / now.height : 1;
        if (Math.abs(dx) + Math.abs(dy) + Math.abs(sx - 1) + Math.abs(sy - 1) > .01 || Number(measured.opacity) < 1) {
            card._motion = animate(view, card, [{ opacity: measured.opacity, transformOrigin: 'top left', transform: `translate(${dx}px,${dy}px) scale(${sx},${sy})` }, { opacity: 1, transformOrigin: 'top left', transform: 'none' }]);
        }
    }
    if (!notes.length) {
        const searching = node(view, 'notesSearch').value || view.color !== 'all' || view.tag || view.date || view.category;
        const empty = document.createElement('div'); empty.className = 'notes-empty';
        empty.innerHTML = `<span>${icon(searching ? 'search' : view.filter === 'trash' ? 'trash' : 'note')}</span><h3>${searching ? '没有找到匹配的随记' : view.filter === 'archive' ? '还没有归档记录' : view.filter === 'trash' ? '回收站是空的' : view.filter === 'completed' ? '还没有已完成的记录' : view.filter === 'opened' ? '桌面上还没有便签' : view.filter === 'pinned' ? '留一个位置给重要的事' : '写下第一条随记'}</h3><p>${searching ? '换个关键词，或清除筛选后再看看。' : view.filter === 'trash' ? '移入回收站的记录会保留在这里，可随时恢复。' : view.filter === 'completed' ? '在卡片或桌面小窗点「完成」，记录就会出现在这里。' : view.filter === 'archive' ? '在记录的更多菜单中选择「归档」，以后可以在这里找回。' : '在上方速记框直接输入，或点右上角新建一条。'}</p><button type="button" class="notes-button" data-empty-action="${searching ? 'reset' : 'create'}">${searching ? '清除筛选' : '新建随记'} ${icon('arrow')}</button>`;
        list.append(empty); animate(view, empty, [{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' }]);
    }
}

function renderCategoryPickers(view) {
    const categories = allCategoryEntries(view);
    const build = (attr, selected) => [
        `<button type="button" ${attr}="" aria-pressed="${!selected}">无分类</button>`,
        ...categories.map(({ name, tone }) => `<button type="button" ${attr}="${esc(name)}" data-tone="${tone}" aria-pressed="${selected === name}"><i></i>${esc(name)}</button>`)
    ].join('');
    const quickHost = node(view, 'notesQuickCategories');
    if (quickHost) {
        const markup = build('data-quick-category', view.quickCategory);
        if (quickHost.innerHTML !== markup) quickHost.innerHTML = markup;
    }
    const composeHost = node(view, 'notesComposeCategories');
    if (composeHost) {
        const markup = build('data-compose-category', view.composeCategory);
        if (composeHost.innerHTML !== markup) composeHost.innerHTML = markup;
    }
    const bulkSelect = node(view, 'notesBulkCategory');
    if (bulkSelect) {
        const options = `<option value="__placeholder__">设分类…</option><option value="">清除分类</option>` + categories.map(({ name }) => `<option value="${esc(name)}">${esc(name)}</option>`).join('');
        if (bulkSelect.innerHTML !== options) bulkSelect.innerHTML = options;
        bulkSelect.value = '__placeholder__';
    }
}

function updateQuickCapture(view) {
    const form = node(view, 'notesQuickCapture');
    if (!form) return;
    const visible = view.prefs.showQuickBar && view.filter !== 'trash' && view.filter !== 'archive';
    form.hidden = !visible;
    form.dataset.color = view.quickColor;
    const title = node(view, 'notesQuickTitle').value;
    const content = node(view, 'notesQuickContent').value;
    const hasText = Boolean(title.trim() || content.trim());
    const expanded = view.quickFocused || hasText;
    form.classList.toggle('is-expanded', expanded);
    const canSubmit = view.native && !view.creating && hasText && view.notes.length < LIMITS.notes;
    node(view, 'notesQuickSubmit').disabled = !canSubmit;
    node(view, 'notesQuickOpenDesktop').disabled = !canSubmit;
    form.querySelectorAll('[data-quick-color]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.quickColor === view.quickColor)));
    form.querySelectorAll('[data-quick-category]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.quickCategory === view.quickCategory)));
}

function renderTagSuggestions(view) {
    const host = node(view, 'notesTagSuggestions');
    if (!host) return;
    const active = view.notes.filter(note => !note.trashedAt);
    const counts = new Map();
    active.forEach(note => note.tags.forEach(tag => counts.set(tag, (counts.get(tag) || 0) + 1)));
    const inputValue = node(view, 'notesComposeTags').value;
    const existing = new Set(parseTags(inputValue).map(tag => tag.toLocaleLowerCase()));
    const trailing = inputValue.endsWith(' ') || inputValue.endsWith('，') || inputValue.endsWith(',') ? '' : (inputValue.split(/[\s,，]+/).at(-1) || '').replace(/^#/, '').toLocaleLowerCase();
    const candidates = [...counts.entries()]
        .filter(([tag]) => !existing.has(tag.toLocaleLowerCase()) && (!trailing || tag.toLocaleLowerCase().includes(trailing)))
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8);
    host.hidden = !candidates.length;
    const markup = candidates.map(([tag]) => `<button type="button" data-suggest-tag="${esc(tag)}">+ #${esc(tag)}</button>`).join('');
    if (host.innerHTML !== markup) host.innerHTML = markup;
}

function render(view) {
    if (!alive(view)) return;
    const active = view.notes.filter(note => !note.trashedAt), list = node(view, 'notesList');
    // Measure the old geometry before changing the grid/list layout.
    const before = measureCards(view);
    const counts = {
        all: active.filter(note => !note.archived).length,
        active: active.filter(note => !note.archived && !note.completed).length,
        archive: active.filter(note => note.archived).length,
        completed: active.filter(note => note.completed).length,
        pinned: active.filter(note => note.libraryPinned).length,
        opened: active.filter(note => note.opened).length,
        trash: view.notes.length - active.length
    };
    view.root.querySelectorAll('[data-filter]').forEach(button => {
        button.querySelector('small').textContent = counts[button.dataset.filter];
        button.setAttribute('aria-pressed', String(button.dataset.filter === view.filter));
    });
    const catCounts = new Map();
    active.filter(note => !note.archived).forEach(note => {
        if (note.category) catCounts.set(note.category, (catCounts.get(note.category) || 0) + 1);
    });
    const catHost = node(view, 'notesCategories');
    if (catHost) {
        const entries = allCategoryEntries(view);
        const catMarkup = entries.map(({ name, tone }) =>
            `<button type="button" class="notes-cat-item" data-filter-category="${esc(name)}" data-tone="${tone}" aria-pressed="${view.category === name}"><i></i><span>${esc(name)}</span><small>${catCounts.get(name) || 0}</small></button>`).join('');
        if (catHost.innerHTML !== catMarkup) catHost.innerHTML = catMarkup;
    }
    renderCategoryPickers(view);
    updateQuickCapture(view);
    view.root.querySelectorAll('[data-filter-color]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.filterColor === view.color)));
    view.root.querySelectorAll('[data-layout]').forEach(button => { if (button.tagName === 'BUTTON') button.setAttribute('aria-pressed', String(button.dataset.layout === view.layout)); });
    const timeline = view.layout === 'timeline';
    view.root.querySelector('.notes-sort').hidden = timeline;
    node(view, 'notesDate').setAttribute('aria-pressed', String(Boolean(view.date)));
    node(view, 'notesClearDate').hidden = !view.date;
    node(view, 'notesClearDate').textContent = view.date + ' ×';
    node(view, 'notesClearDate').setAttribute('aria-label', '清除日期筛选 ' + view.date);
    const clearCat = node(view, 'notesClearCategory');
    if (clearCat) {
        clearCat.hidden = !view.category;
        clearCat.textContent = `分类：${view.category} ×`;
        clearCat.setAttribute('aria-label', '清除分类筛选 ' + view.category);
    }
    const emptyTrash = node(view, 'notesEmptyTrash');
    if (emptyTrash) {
        emptyTrash.hidden = !(view.filter === 'trash' && counts.trash > 0);
        emptyTrash.disabled = !view.native || view.batchBusy;
    }
    list.dataset.layout = view.layout; view.root.dataset.selecting = String(view.selecting);
    node(view, 'notesSelect').setAttribute('aria-pressed', String(view.selecting));
    node(view, 'notesCreate').disabled = !view.native || view.creating || view.notes.length >= LIMITS.notes;
    for (const id of ['notesQuickCreate', 'notesImport', 'notesRefresh', 'notesShowAll', 'notesHideAll']) if (node(view, id)) node(view, id).disabled = !view.native || view.creating;
    node(view, 'notesExport').disabled = !view.notes.length || view.exporting;
    const query = node(view, 'notesSearch').value;
    view.matches = filterNotes(view.notes, {
        filter: view.filter, category: view.category, color: view.color, tag: view.tag, query,
        sort: timeline ? 'timeline' : node(view, 'notesSort').value
    });
    const visible = view.date ? view.matches.filter(note => note.day === view.date) : view.matches;
    view.visible = visible;
    if (view.selected.size) {
        const ids = new Set(visible.map(note => note.id));
        for (const id of view.selected) if (!ids.has(id)) view.selected.delete(id);
    }
    node(view, 'notesSelectedCount').textContent = String(view.selected.size);
    node(view, 'notesBulk').hidden = !view.selecting;
    view.root.querySelectorAll('[data-bulk-action]').forEach(button => {
        const action = button.dataset.bulkAction;
        if (['restore', 'delete'].includes(action)) button.hidden = view.filter !== 'trash';
        else if (action === 'unarchive') button.hidden = view.filter !== 'archive';
        else if (action === 'archive') button.hidden = view.filter === 'trash' || view.filter === 'archive';
        else if (['open', 'close', 'trash', 'pin'].includes(action)) button.hidden = view.filter === 'trash';
        else button.hidden = false;
        button.disabled = !['clear', 'all'].includes(action) && (!view.selected.size || view.batchBusy);
    });
    const bulkCatWrap = view.root.querySelector('.notes-bulk-cat-wrap');
    if (bulkCatWrap) {
        bulkCatWrap.hidden = view.filter === 'trash';
        node(view, 'notesBulkCategory').disabled = !view.selected.size || view.batchBusy;
    }
    node(view, 'notesExportMarkdown').disabled = !visible.length;
    const pendingTasks = visible.filter(note => !note.completed).reduce((sum, note) => sum + note.progress.total - note.progress.done, 0);
    node(view, 'notesResultCount').textContent = `${visible.length} 条` + (pendingTasks && view.filter !== 'trash' ? ` · ${pendingTasks} 项待办` : '');
    node(view, 'notesSummary').textContent = view.category ? view.category : view.tag ? `#${view.tag}` : query.trim() && view.filter === 'all' ? '搜索结果（含归档）' : filterLabels[view.filter];
    if (node(view, 'notesCalendar').open) renderCalendar(view.root, view.month, view.date, view.matches);
    const tags = new Map(); active.forEach(note => note.tags.forEach(tag => tags.set(tag, (tags.get(tag) || 0) + 1)));
    const tagHost = node(view, 'notesTags');
    if (tagHost) {
        const markup = [...tags].sort((a, b) => b[1] - a[1]).map(([tag, count]) => `<button type="button" data-note-tag="${esc(tag)}" aria-pressed="${view.tag === tag}"><span>#${esc(tag)}</span><small>${count}</small></button>`).join('') || '<p>在正文写 #标签，自动整理。</p>';
        if (tagHost.innerHTML !== markup) tagHost.innerHTML = markup;
    }
    if (node(view, 'notesComposer').open) renderTagSuggestions(view);
    if (node(view, 'notesSettings').open) renderSettingsDialog(view);
    renderCards(view, visible, before);
}

async function refresh(view) {
    if (!alive(view) || !view.native) return;
    clearTimeout(view.refreshTimer);
    const request = ++view.request;
    node(view, 'notesRefresh').classList.add('is-loading');
    try {
        const result = await invoke('list_sticky_notes');
        if (!alive(view) || request !== view.request) return;
        if (!Array.isArray(result)) throw new Error('随记列表读取失败，请重试。');
        view.notes = result.map(normalizeNote).filter(Boolean);
        render(view);
    } catch (error) { if (alive(view) && request === view.request) notice(view, String(error), true); }
    finally { if (alive(view) && request === view.request) node(view, 'notesRefresh').classList.remove('is-loading'); }
}

function scheduleRefresh(view) {
    if (!alive(view) || document.hidden) return;
    clearTimeout(view.refreshTimer); view.refreshTimer = setTimeout(() => refresh(view), 140);
}

function showDialog(view, id) {
    const dialog = node(view, id);
    if (!dialog || dialog.open) return;
    view.dialogFocus.set(dialog, document.activeElement);
    dialog.showModal();
    animate(view, dialog, [{ opacity: 0, transform: 'translateY(14px) scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 260 });
}

async function closeDialog(view, id) {
    const dialog = node(view, id);
    if (!dialog?.open || dialog.dataset.closing === 'true') return;
    dialog.dataset.closing = 'true';
    const animation = animate(view, dialog, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(8px) scale(.98)' }], { duration: 140 });
    if (animation) await animation.finished.catch(() => {});
    dialog.close(); delete dialog.dataset.closing;
    const focus = view.dialogFocus.get(dialog);
    if (alive(view) && focus?.isConnected) focus.focus({ preventScroll: true });
}

function confirm(view, title, message, label = '确认', destructive = false) {
    view.confirmResolve?.(false);
    node(view, 'notesConfirmTitle').textContent = title; node(view, 'notesConfirmMessage').textContent = message;
    node(view, 'notesConfirmAccept').textContent = label; node(view, 'notesConfirmAccept').classList.toggle('is-danger', destructive);
    showDialog(view, 'notesConfirm');
    node(view, 'notesConfirmCancel').focus();
    return new Promise(resolve => { view.confirmResolve = resolve; });
}

function settleConfirm(view, accepted) {
    const resolve = view.confirmResolve; view.confirmResolve = null;
    closeDialog(view, 'notesConfirm').then(() => resolve?.(accepted && alive(view)));
}

function composeSnapshot(view) {
    const text = node(view, 'notesComposeTags').value;
    const tags = view.initialTags?.join(' ') === text ? view.initialTags : parseTags(text);
    const category = view.composeCategory || '';
    return {
        ...(tags.length || view.edit ? { tags } : {}),
        ...(category || view.edit ? { category } : {}),
        title: node(view, 'notesComposeTitle').value,
        content: node(view, 'notesComposeContent').value,
        color: view.composeColor,
        pinned: node(view, 'notesComposePin').checked,
        open: node(view, 'notesComposeOpen').checked
    };
}

function updateCompose(view) {
    const draft = composeSnapshot(view);
    const stats = noteStats(draft.content);
    node(view, 'notesComposeCount').textContent = `${draft.content.length.toLocaleString('zh-CN')} / 100,000`;
    const progress = node(view, 'notesComposeProgress');
    if (progress) {
        progress.hidden = stats.tasks === 0;
        progress.textContent = `待办 ${stats.completed}/${stats.tasks}`;
    }
    node(view, 'notesComposePaper').dataset.color = view.composeColor;
    view.root.querySelectorAll('[data-compose-color]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.composeColor === view.composeColor)));
    view.root.querySelectorAll('[data-compose-category]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.composeCategory === view.composeCategory)));
    const previewOn = !node(view, 'notesPreviewBody').hidden;
    node(view, 'notesEditorToolbar').hidden = previewOn;
    node(view, 'notesComposeSubmit').disabled = view.creating || !view.native || (!view.edit && !draft.title.trim() && !draft.content.trim() && !draft.open);
    node(view, 'notesComposeForm').querySelectorAll('input,textarea,button:not(#notesComposeSubmit)').forEach(control => { control.disabled = view.creating; });
    renderTagSuggestions(view);
}

function fillComposer(view, draft) {
    node(view, 'notesComposeTitle').value = draft.title ?? '';
    node(view, 'notesComposeContent').value = draft.content ?? '';
    view.initialTags = draft.manualTags ?? draft.tags ?? [];
    node(view, 'notesComposeTags').value = view.initialTags.join(' ');
    view.composeColor = COLORS.includes(draft.color) ? draft.color : view.prefs.defaultColor;
    view.composeCategory = typeof draft.category === 'string' ? draft.category : '';
    node(view, 'notesComposePin').checked = Boolean(draft.pinned);
    node(view, 'notesComposeOpen').checked = draft.open === true;
}

function updatePreview(view, enabled) {
    const area = node(view, 'notesComposeContent'), preview = node(view, 'notesPreviewBody');
    node(view, 'notesPreview').setAttribute('aria-pressed', String(enabled));
    area.hidden = enabled;
    preview.hidden = !enabled;
    node(view, 'notesEditorToolbar').hidden = enabled;
    if (enabled && !node(view, 'notesEditorFind').hidden) showEditorFind(view, false);
    preview.innerHTML = enabled ? renderNoteMarkdown(area.value) || '<p>暂无内容</p>' : '';
}

function showEditorFind(view, open) {
    const bar = node(view, 'notesEditorFind');
    const toggle = node(view, 'notesEditorFindToggle');
    if (open && !node(view, 'notesPreviewBody').hidden) updatePreview(view, false);
    bar.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) {
        const input = node(view, 'notesEditorFindInput');
        input.focus(); input.select();
        refreshEditorFind(view, false);
    } else {
        view.findMatches = []; view.findIndex = -1;
        node(view, 'notesComposeContent').focus({ preventScroll: true });
    }
}

function refreshEditorFind(view, navigate = false, direction = 1) {
    const area = node(view, 'notesComposeContent');
    const input = node(view, 'notesEditorFindInput');
    const previous = view.findMatches[view.findIndex]?.start;
    view.findMatches = findNoteMatches(area.value, input.value);
    if (!view.findMatches.length) view.findIndex = -1;
    else if (navigate) view.findIndex = (view.findIndex + direction + view.findMatches.length) % view.findMatches.length;
    else {
        const retained = view.findMatches.findIndex(item => item.start === previous);
        view.findIndex = retained >= 0 ? retained : 0;
    }
    node(view, 'notesEditorFindCount').textContent = `${view.findIndex + 1}/${view.findMatches.length}`;
    node(view, 'notesEditorFindPrev').disabled = !view.findMatches.length;
    node(view, 'notesEditorFindNext').disabled = !view.findMatches.length;
    if (navigate || (document.activeElement === input && view.findIndex >= 0)) {
        const match = view.findMatches[view.findIndex];
        if (!match) return;
        area.focus({ preventScroll: true });
        area.setSelectionRange(match.start, match.end);
        input.focus({ preventScroll: true });
    }
}

function remember(view, customDraft = null) {
    if (view.edit) view.editDirty = true;
    try { storeDraft(view, customDraft || composeSnapshot(view)); view.draftError = false; }
    catch { view.draftError = true; notice(view, '草稿暂存失败，请在关闭前保存或复制内容。', true); }
}

function renderEditAutosaveState(view, state) {
    const pill = node(view, 'notesEditSaveStatus');
    if (!pill || !view.editAutosave) return;
    pill.hidden = false;
    pill.dataset.state = state.status;
    pill.textContent = { saved: '已自动保存', pending: '等待保存…', saving: '正在保存…', error: '保存失败' }[state.status];
    if (state.status === 'error' && state.error) {
        node(view, 'notesSaveCopy').hidden = false;
        notice(view, String(state.error.message || state.error), true);
    } else if (state.status === 'saved' && !view.draftError) {
        node(view, 'notesSaveCopy').hidden = true;
        const inline = node(view, 'notesComposeNotice');
        if (inline) { inline.textContent = ''; inline.hidden = true; }
    }
}

function attachEditAutosave(view, edit) {
    view.editAutosave?.dispose();
    view.editAutosave = null;
    const pill = node(view, 'notesEditSaveStatus');
    if (!edit || !view.prefs.autoSave || edit.staleSnapshot) {
        if (pill) pill.hidden = true;
        return;
    }
    view.editAutosave = createNoteAutosave({
        initialNote: {
            id: edit.id, title: edit.title, content: edit.content, color: edit.color, pinned: edit.pinned,
            category: edit.category || '', tags: [...(edit.manualTags || [])], revision: edit.revision
        },
        delay: 900,
        save: async draft => {
            validateSeed(draft);
            const payload = {
                id: draft.id, revision: draft.revision, title: draft.title, content: draft.content,
                color: draft.color, pinned: draft.pinned, tags: draft.tags || [], category: draft.category ?? ''
            };
            const saved = await invoke('update_library_sticky_note', { draft: payload });
            if (saved?.id !== draft.id || saved.revision !== draft.revision + 1) {
                throw new Error('无法确认保存结果，请刷新后检查。');
            }
            const acknowledged = {
                ...saved,
                tags: Array.isArray(saved.tags) ? saved.tags : (draft.tags || []),
                category: typeof saved.category === 'string' ? saved.category : (draft.category ?? '')
            };
            if (alive(view) && view.edit?.id === draft.id) {
                view.edit = { ...view.edit, ...acknowledged, manualTags: acknowledged.tags };
                scheduleRefresh(view);
            }
            return acknowledged;
        },
        onState: state => { if (alive(view)) renderEditAutosaveState(view, state); },
        remember: draft => { if (alive(view)) remember(view, draft); },
        forget: () => { if (alive(view)) forgetDraft(view); }
    });
}

function syncComposerChange(view) {
    updateCompose(view);
    if (view.editAutosave) {
        const snap = composeSnapshot(view);
        view.editAutosave.edit({
            title: snap.title, content: snap.content, color: snap.color, pinned: snap.pinned,
            category: snap.category ?? '', tags: snap.tags ?? []
        });
    } else {
        remember(view);
    }
    if (!node(view, 'notesEditorFind').hidden) refreshEditorFind(view, false);
}

function openComposer(view, edit = null, draft = edit) {
    if (!view.native || view.creating || node(view, 'notesComposer').open) return;
    if (edit) {
        view.newDraftError = view.draftError;
        view.draftError = false;
        view.newDraft = composeSnapshot(view);
        view.newRecovery = view.recovered;
        view.recovered = null;
        view.edit = edit;
        fillComposer(view, draft);
    }
    view.editDirty = false;
    view.recovery = findDraft(view);
    const existing = composeSnapshot(view);
    node(view, 'notesRecover').hidden = !view.recovery || (!edit && Boolean(existing.content || existing.title || existing.tags?.length));
    node(view, 'notesSaveCopy').hidden = true;
    node(view, 'notesPopDesktop').hidden = !edit || Boolean(edit.staleSnapshot);
    node(view, 'notesEditorFind').hidden = true;
    node(view, 'notesEditorFindToggle').setAttribute('aria-expanded', 'false');
    updatePreview(view, false);
    node(view, 'notesComposerHeading').textContent = edit ? '编辑随记' : '新建随记';
    node(view, 'notesComposeCancel').setAttribute('aria-label', edit ? '关闭编辑' : '关闭新建随记');
    node(view, 'notesComposeSubmit').innerHTML = edit ? icon('check') + (view.prefs.autoSave && !edit.staleSnapshot ? '完成' : '保存修改') : '保存随记' + icon('check');
    node(view, 'notesEditHint').hidden = !edit || (view.prefs.autoSave && !edit.staleSnapshot);
    view.root.querySelector('.notes-compose-open').hidden = Boolean(edit);
    view.root.querySelector('.notes-templates').hidden = Boolean(edit);
    const inline = node(view, 'notesComposeNotice'); if (inline) { inline.textContent = ''; inline.hidden = true; }
    attachEditAutosave(view, edit);
    renderCategoryPickers(view);
    updateCompose(view); showDialog(view, 'notesComposer');
    node(view, 'notesComposeContent').focus();
}

async function dismissComposer(view, saved = false) {
    if (!alive(view) || node(view, 'notesComposer').dataset.closing || (!saved && view.creating)) return;
    if (view.edit && !saved) {
        if (view.editAutosave && !view.draftError && view.editAutosave.getState().status !== 'error') {
            const state = view.editAutosave.getState();
            if (state.dirty || state.status === 'saving') {
                view.creating = true; updateCompose(view);
                try {
                    await view.editAutosave.flush();
                    saved = true;
                } catch (error) {
                    node(view, 'notesSaveCopy').hidden = false;
                    notice(view, String(error.message || error), true);
                    view.creating = false; updateCompose(view);
                    return;
                } finally {
                    if (alive(view)) { view.creating = false; updateCompose(view); }
                }
            } else {
                saved = true;
            }
        } else {
            const draft = composeSnapshot(view);
            const changed = ['title', 'content', 'color', 'pinned'].some(key => draft[key] !== view.edit[key])
                || (draft.category || '') !== (view.edit.category || '')
                || JSON.stringify(draft.tags || []) !== JSON.stringify(view.edit.manualTags || []);
            if (changed && !await confirm(view, '放弃修改？', '原记录将保持不变。', '放弃修改', true)) return;
        }
    }
    view.editAutosave?.dispose(); view.editAutosave = null;
    if (view.edit && (saved || view.editDirty)) forgetDraft(view);
    await closeDialog(view, 'notesComposer');
    if (!alive(view) || !view.edit) return;
    fillComposer(view, view.newDraft);
    view.draftError = view.newDraftError;
    view.recovered = view.newRecovery;
    view.newRecovery = null;
    view.edit = view.newDraft = null;
    updateCompose(view);
    if (saved) await refresh(view);
}

async function submitComposer(view, { popToDesktop = false } = {}) {
    if (!alive(view) || view.creating || node(view, 'notesComposer').dataset.closing) return;
    if (!popToDesktop && node(view, 'notesComposeSubmit').disabled) return;
    if (!view.edit) return createNote(view);
    const targetId = view.edit.id;
    view.creating = true;
    notice(view);
    updateCompose(view);
    try {
        if (view.editAutosave) {
            const state = view.editAutosave.getState();
            if (state.status === 'error') await view.editAutosave.retry();
            else await view.editAutosave.flush();
        } else {
            const { id, revision } = view.edit;
            const snap = composeSnapshot(view);
            const seed = validateSeed(snap);
            const draft = { id, revision, ...seed, tags: snap.tags || [], category: snap.category || '' };
            const saved = await invoke('update_library_sticky_note', { draft });
            if (saved?.id !== id || saved.revision !== revision + 1) throw new Error('无法确认保存结果，请刷新后检查。');
        }
        await dismissComposer(view, true);
        if (popToDesktop) {
            await act(view, 'open', [targetId]);
        } else {
            notice(view, '已保存修改。');
            await refresh(view);
        }
    } catch (error) {
        node(view, 'notesSaveCopy').hidden = false;
        notice(view, String(error.message || error), true);
    } finally {
        if (alive(view)) { view.creating = false; updateCompose(view); render(view); }
    }
}

function dismissDialog(view, dialog) {
    if (dialog.id === 'notesConfirm') settleConfirm(view, false);
    else if (!view.creating && dialog.id === 'notesComposer') {
        if (!node(view, 'notesEditorFind').hidden) { showEditorFind(view, false); return; }
        void dismissComposer(view);
    } else if (!view.creating) void closeDialog(view, dialog.id);
}

async function applyTemplate(view, key) {
    const seed = TEMPLATES[key]; if (!seed) return;
    const draft = composeSnapshot(view);
    if ((draft.title || draft.content) && !Object.values(TEMPLATES).some(item => item.title === draft.title && item.content === draft.content)) {
        if (!await confirm(view, '使用这个模板？', '将替换速记框中尚未创建的文字。', '使用模板')) return;
    }
    if (!alive(view)) return;
    node(view, 'notesComposeTitle').value = seed.title; node(view, 'notesComposeContent').value = seed.content;
    view.composeColor = seed.color;
    view.composeCategory = seed.category || '';
    view.root.querySelectorAll('[data-template]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.template === key)));
    updatePreview(view, false); syncComposerChange(view); node(view, 'notesComposeContent').focus();
}

async function createNote(view, quick = false, suppliedSeed = null, { openDesktop = false, fromQuickBar = false } = {}) {
    if (!alive(view) || !view.native || view.creating) return;
    let seed;
    try {
        seed = validateSeed(suppliedSeed || (quick
            ? { ...TEMPLATES.blank, color: view.prefs.defaultColor, category: view.prefs.defaultCategory, pinned: true }
            : composeSnapshot(view)));
    } catch (error) { notice(view, error.message, true); return; }
    const shouldOpen = quick || openDesktop || (!suppliedSeed && !view.edit && node(view, 'notesComposeOpen').checked);
    view.creating = true; notice(view); updateCompose(view); render(view);
    let note;
    try {
        note = await invoke('create_sticky_note', { seed });
        if (!alive(view)) return;
        if (!note?.id) throw new Error('随记创建结果无法确认，请刷新列表。');
        if (fromQuickBar) {
            node(view, 'notesQuickTitle').value = '';
            node(view, 'notesQuickContent').value = '';
            view.quickCategory = view.prefs.defaultCategory;
            view.quickColor = view.prefs.defaultColor;
            forgetQuickDraft(view);
            updateQuickCapture(view);
        } else if (!quick && !suppliedSeed) {
            if (view.edit) await dismissComposer(view, true);
            else {
                forgetDraft(view);
                await closeDialog(view, 'notesComposer');
                fillComposer(view, { ...TEMPLATES.blank, color: view.prefs.defaultColor, category: view.prefs.defaultCategory, pinned: false });
                view.root.querySelectorAll('[data-template]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.template === 'blank')));
            }
        }
        if (!alive(view)) return;
        view.filter = 'all'; view.category = ''; view.tag = ''; view.date = ''; view.color = 'all'; node(view, 'notesSearch').value = '';
        if (shouldOpen) await invoke('open_sticky_note', { id: note.id });
        if (alive(view)) notice(view, shouldOpen ? '便签已在桌面打开，写下的内容会自动保存。' : '随记已保存。');
    } catch (error) { if (alive(view)) notice(view, note ? `随记已创建，小窗暂未打开：${error}` : String(error), true); }
    finally { if (alive(view)) { view.creating = false; updateCompose(view); await refresh(view); } }
}

function submitQuickCapture(view, openDesktop = false) {
    const title = node(view, 'notesQuickTitle').value;
    const content = node(view, 'notesQuickContent').value;
    if (!title.trim() && !content.trim()) return;
    const seed = {
        title, content, color: view.quickColor, pinned: openDesktop,
        ...(view.quickCategory ? { category: view.quickCategory } : {})
    };
    return createNote(view, false, seed, { openDesktop, fromQuickBar: true });
}

function download(view, text, filename, mime) {
    const url = URL.createObjectURL(new Blob([text], { type: mime })); view.urls.add(url);
    const link = document.createElement('a'); link.href = url; link.download = filename; document.body.append(link); link.click(); link.remove();
    const timer = setTimeout(() => { URL.revokeObjectURL(url); view.urls.delete(url); view.urlTimers.delete(timer); }, 30000); view.urlTimers.add(timer);
}

async function exportNotes(view, selected = null) {
    if (!alive(view) || view.exporting) return;
    const selectedIds = selected ? new Set(selected.map(note => note.id)) : null;
    view.exporting = true; render(view);
    try {
        const result = view.native ? await invoke('list_sticky_notes') : view.notes;
        if (!alive(view)) return;
        if (!Array.isArray(result)) throw new Error('无法读取最新随记，未生成备份，请重试。');
        const latest = result.map(normalizeNote).filter(Boolean);
        const notes = selectedIds ? latest.filter(note => selectedIds.has(note.id)) : latest;
        if (!notes.length) throw new Error('没有可导出的随记，请刷新后重试。');
        download(view, makeBackup(notes), `DtKit-随记备份-${new Date().toISOString().slice(0, 10)}.json`, 'application/json;charset=utf-8');
        notice(view, `已导出 ${notes.length} 条随记的备份。`);
    } catch (error) { notice(view, `备份失败：${error}`, true); }
    finally { if (alive(view)) { view.exporting = false; render(view); } }
}

async function importFile(view, file) {
    if (!file || view.importing || !view.native) return;
    view.importing = true;
    try {
        if (file.size > LIMITS.importBytes) throw new Error('文件超过 76 MiB，请拆分后导入。');
        const text = await file.text(); if (!alive(view)) return;
        const seeds = parseImport(text, { filename: file.name, currentCount: view.notes.length });
        const trash = seeds.filter(seed => seed.trashedAt != null).length;
        if (!await confirm(view, `导入 ${seeds.length} 条随记？`, `${file.name}\n${trash ? `其中 ${trash} 条会保留在回收站。` : ''}将创建新的随记，现有记录会完整保留。`, '导入随记')) return;
        await invoke('import_sticky_notes', { notes: seeds });
        if (alive(view)) { notice(view, `已导入 ${seeds.length} 条随记。`); await refresh(view); }
    } catch (error) { if (alive(view)) notice(view, String(error), true); }
    finally { if (alive(view)) { view.importing = false; node(view, 'notesImportFile').value = ''; } }
}

async function setCategory(view, ids, category) {
    const targets = ids.map(id => view.notes.find(note => note.id === id)).filter(note => note && !note.trashedAt && !view.pending.has(note.id));
    if (!targets.length || !alive(view)) return;
    targets.forEach(note => view.pending.add(note.id)); view.batchBusy = targets.length > 1; render(view);
    const failures = [];
    for (const note of targets) {
        if (!alive(view)) break;
        try { await invoke('set_sticky_note_category', { id: note.id, category }); }
        catch (error) { failures.push(String(error)); }
    }
    if (!alive(view)) return;
    targets.forEach(note => view.pending.delete(note.id)); view.batchBusy = false;
    if (failures.length) notice(view, failures[0], true);
    else notice(view, category ? `已归入「${category}」分类。` : '已清除分类。');
    await refresh(view);
}

async function act(view, action, ids) {
    const targets = ids.map(id => view.notes.find(note => note.id === id)).filter(note => note && !view.pending.has(note.id));
    if (!targets.length || !alive(view)) return;
    if (action === 'toggle-expand') {
        const id = targets[0].id;
        view.expanded.has(id) ? view.expanded.delete(id) : view.expanded.add(id);
        render(view); return;
    }
    const organize = ['pin', 'unpin', 'archive', 'unarchive'].includes(action);
    if (organize || action === 'complete' || action === 'reopen') {
        const completed = action === 'complete';
        targets.forEach(note => view.pending.add(note.id)); view.batchBusy = targets.length > 1;
        render(view);
        const failures = [];
        for (const note of targets) {
            if (!alive(view)) break;
            try {
                if (organize) await invoke('set_sticky_note_organization', { id: note.id, action });
                else await invoke('set_sticky_note_completed', { id: note.id, completed });
                view.selected.delete(note.id);
            } catch (error) { failures.push(String(error)); }
        }
        if (!alive(view)) return;
        targets.forEach(note => view.pending.delete(note.id)); view.batchBusy = false;
        if (failures.length) notice(view, failures[0], true);
        else notice(view, ({ archive: '已归档，可在「已归档」中找回。', unarchive: '已取消归档。', pin: '已在列表中置顶。', unpin: '已取消列表置顶。', complete: '已标记为完成。', reopen: '已重新打开。' })[action]);
        render(view); await refresh(view);
        return;
    }
    if (action === 'edit') {
        const note = targets[0];
        if (!note.opened && !note.trashedAt) openComposer(view, note);
        return;
    }
    if (action === 'export') { exportNotes(view, targets); return; }
    if (action === 'delete' && !await confirm(view, `永久删除 ${targets.length} 条随记？`, '删除后无法恢复。你也可以先导出备份，再执行删除。', '永久删除', true)) return;
    if (!alive(view)) return;
    if (action === 'trash' && targets.some(note => note.opened)) { notice(view, '请先收起已打开的小窗，确认内容保存后再移入回收站。', true); return; }
    if (action === 'duplicate') { const note = targets[0]; return createNote(view, false, { ...note, title: (note.title || '无标题随记').slice(0, 155) + ' · 副本' }); }
    if (action === 'copy') {
        try { await navigator.clipboard.writeText(noteMarkdown(targets[0])); notice(view, '随记文字已复制。'); }
        catch (error) { notice(view, `复制失败：${error}`, true); } return;
    }
    if (action === 'markdown') { const note = targets[0]; download(view, noteMarkdown(note), safeFilename(note.title), 'text/markdown;charset=utf-8'); notice(view, '已导出 Markdown。'); return; }
    const command = { open: 'open_sticky_note', close: 'close_sticky_note', trash: 'trash_sticky_note', restore: 'restore_sticky_note', delete: 'delete_sticky_note' }[action];
    if (!command) return;
    targets.forEach(note => view.pending.add(note.id)); view.batchBusy = true; render(view);
    const succeeded = [], failures = [];
    for (const note of targets) {
        if (!alive(view)) break;
        try { await invoke(command, { id: note.id }); succeeded.push(note.id); }
        catch (error) { failures.push(String(error)); }
    }
    if (!alive(view)) return;
    targets.forEach(note => view.pending.delete(note.id)); view.batchBusy = false;
    if (action !== 'close' && action !== 'open') succeeded.forEach(id => view.selected.delete(id));
    if (failures.length) notice(view, `${succeeded.length ? `已处理 ${succeeded.length} 条，` : ''}${failures[0]}${failures.length > 1 ? `（共 ${failures.length} 条未完成）` : ''}`, true);
    else if (action === 'trash') notice(view, `已将 ${succeeded.length} 条随记移入回收站。`, false, succeeded);
    else notice(view, ({ open: '已显示便签。', close: '已请求保存并收起小窗。', restore: '随记已恢复。', delete: '随记已永久删除。' })[action]);
    await refresh(view);
}

function updatePrefs(view, patch) {
    view.prefs = savePrefs({ ...view.prefs, ...patch });
    if (patch.defaultColor && !node(view, 'notesQuickContent').value) view.quickColor = view.prefs.defaultColor;
    if (patch.defaultCategory !== undefined && !node(view, 'notesQuickContent').value) view.quickCategory = view.prefs.defaultCategory;
    if (!view.edit && !node(view, 'notesComposer').open && !node(view, 'notesComposeContent').value) {
        if (patch.defaultColor) view.composeColor = view.prefs.defaultColor;
        if (patch.defaultCategory !== undefined) view.composeCategory = view.prefs.defaultCategory;
    }
    render(view);
}

function renderSettingsDialog(view) {
    const active = view.notes.filter(note => !note.trashedAt);
    const counts = new Map();
    active.forEach(note => { if (note.category) counts.set(note.category, (counts.get(note.category) || 0) + 1); });
    const manager = node(view, 'notesCategoryManager');
    if (manager) {
        manager.innerHTML = view.prefs.categories.map(({ name, tone }) => `<div class="notes-cat-manager-row" data-cat-name="${esc(name)}">
            <span class="notes-cat-pill" data-tone="${tone}"><i></i>${esc(name)}</span>
            <small>${counts.get(name) || 0} 条</small>
            <div class="notes-tone-picker">${CATEGORY_TONES.map(t => `<button type="button" data-cat-tone="${t}" data-tone="${t}" aria-pressed="${t === tone}" aria-label="将 ${esc(name)} 设为${t}色调"><span></span></button>`).join('')}</div>
            <button type="button" class="notes-mini-icon-button" data-remove-category="${esc(name)}" aria-label="删除分类 ${esc(name)}" title="从预设列表移除（已有记录内容不受影响）" ${view.prefs.categories.length <= 1 ? 'disabled' : ''}>${icon('close')}</button>
        </div>`).join('');
    }
    node(view, 'notesPrefQuickBar').checked = view.prefs.showQuickBar;
    node(view, 'notesPrefAutoSave').checked = view.prefs.autoSave;
    node(view, 'notesPrefCardClick').value = view.prefs.cardClickAction;
    const defaultCat = node(view, 'notesPrefDefaultCategory');
    if (defaultCat) {
        defaultCat.innerHTML = `<option value="">无分类</option>` + view.prefs.categories.map(({ name }) => `<option value="${esc(name)}">${esc(name)}</option>`).join('');
        defaultCat.value = view.prefs.defaultCategory;
    }
    node(view, 'notesPrefDefaultColors').querySelectorAll('[data-pref-color]').forEach(btn => {
        btn.setAttribute('aria-pressed', String(btn.dataset.prefColor === view.prefs.defaultColor));
    });
}

function openSettings(view) {
    renderSettingsDialog(view);
    showDialog(view, 'notesSettings');
}

function setFilter(view, filter) {
    if (!filters.includes(filter)) return;
    view.filter = filter; view.selected.clear(); view.tag = ''; view.date = ''; view.category = ''; render(view);
}

function setDate(view, date) {
    view.date = date;
    view.selected.clear();
    render(view);
    void closeDialog(view, 'notesCalendar');
}

async function toggleTask(view, input) {
    const line = Number(input.dataset.taskLine);
    const area = node(view, 'notesComposeContent');
    if (input.closest('#notesPreviewBody')) {
        area.value = toggleNoteTask(area.value, line, input.checked);
        updatePreview(view, true); syncComposerChange(view);
        return;
    }
    const id = input.closest('[data-note-id]')?.dataset.noteId;
    const note = view.notes.find(item => item.id === id);
    if (!note || note.opened || note.trashedAt || view.pending.has(id)) return;
    view.pending.add(id);
    const content = toggleNoteTask(note.content, line, input.checked);
    render(view);
    try {
        await invoke('update_library_sticky_note', { draft: { ...validateSeed(note), id, revision: note.revision, content, tags: note.manualTags || [], category: note.category || '' } });
    } catch (error) { notice(view, String(error), true); }
    finally {
        view.pending.delete(id);
        await refresh(view);
        if (alive(view)) render(view);
    }
}

async function copyCodeBlock(view, button) {
    const code = button.closest('.note-code-block')?.querySelector('pre code')?.textContent;
    if (code == null) return;
    try {
        await navigator.clipboard.writeText(code);
        button.textContent = '已复制';
        button.classList.add('is-copied');
        const timer = setTimeout(() => {
            view.copyTimers.delete(timer);
            if (button.isConnected) { button.textContent = '复制'; button.classList.remove('is-copied'); }
        }, 1600);
        view.copyTimers.add(timer);
    } catch (error) {
        notice(view, `复制代码失败：${error}`, true);
    }
}

async function handleClick(view, event) {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-copy-code')) { await copyCodeBlock(view, button); return; }
    if (button.dataset.month) {
        view.month.setMonth(view.month.getMonth() + Number(button.dataset.month));
        renderCalendar(view.root, view.month, view.date, view.matches);
        return;
    }
    if (button.dataset.date !== undefined) { setDate(view, button.dataset.date); return; }
    if (button.dataset.noteSetCategory !== undefined) {
        const id = button.closest('[data-note-id]')?.dataset.noteId;
        const details = button.closest('details'); if (details) details.open = false;
        if (id) await setCategory(view, [id], button.dataset.noteSetCategory);
        return;
    }
    if (button.dataset.filterCategoryPill) {
        view.category = view.category === button.dataset.filterCategoryPill ? '' : button.dataset.filterCategoryPill;
        if (view.filter === 'trash' || view.filter === 'archive') view.filter = 'all';
        render(view); return;
    }
    const action = button.dataset.noteAction;
    if (action) {
        const id = button.closest('[data-note-id]')?.dataset.noteId;
        if (!id || button.disabled) return;
        if (action === 'select') { view.selecting = true; view.selected.has(id) ? view.selected.delete(id) : view.selected.add(id); render(view); return; }
        const details = button.closest('details'); if (details) details.open = false;
        if (action === 'card-primary') {
            const target = view.notes.find(item => item.id === id);
            if (!target || target.trashedAt) return;
            const resolved = target.opened || (view.layout !== 'timeline' && view.prefs.cardClickAction === 'open') ? 'open' : 'edit';
            await act(view, resolved, [id]); return;
        }
        await act(view, action === 'export' ? 'markdown' : action, [id]); return;
    }
    if (button.dataset.filter) { setFilter(view, button.dataset.filter); return; }
    if (button.dataset.filterCategory) {
        view.category = view.category === button.dataset.filterCategory ? '' : button.dataset.filterCategory;
        if (view.filter === 'trash') view.filter = 'all';
        render(view); return;
    }
    if (button.dataset.filterColor) { view.color = button.dataset.filterColor; render(view); return; }
    if (button.dataset.noteTag) { view.tag = view.tag === button.dataset.noteTag ? '' : button.dataset.noteTag; render(view); return; }
    if (button.dataset.layout) {
        view.layout = button.dataset.layout;
        view.prefs = savePrefs({ ...view.prefs, layout: view.layout });
        render(view); return;
    }
    if (button.dataset.template) { await applyTemplate(view, button.dataset.template); return; }
    if (button.dataset.composeColor) { view.composeColor = button.dataset.composeColor; syncComposerChange(view); return; }
    if (button.dataset.composeCategory !== undefined) { view.composeCategory = button.dataset.composeCategory; syncComposerChange(view); return; }
    if (button.dataset.quickColor) {
        view.quickColor = button.dataset.quickColor;
        updateQuickCapture(view);
        storeQuickDraft(view, { title: node(view, 'notesQuickTitle').value, content: node(view, 'notesQuickContent').value, category: view.quickCategory, color: view.quickColor });
        return;
    }
    if (button.dataset.quickCategory !== undefined) {
        view.quickCategory = button.dataset.quickCategory;
        updateQuickCapture(view);
        storeQuickDraft(view, { title: node(view, 'notesQuickTitle').value, content: node(view, 'notesQuickContent').value, category: view.quickCategory, color: view.quickColor });
        return;
    }
    if (button.dataset.quickFormat) {
        const area = node(view, 'notesQuickContent');
        const edit = formatNoteSelection(area.value, area.selectionStart, area.selectionEnd, button.dataset.quickFormat);
        if (edit) applyTextEdit(area, edit);
        return;
    }
    if (button.dataset.editorFormat) {
        const area = node(view, 'notesComposeContent');
        updatePreview(view, false);
        const edit = formatNoteSelection(area.value, area.selectionStart, area.selectionEnd, button.dataset.editorFormat);
        if (edit) applyTextEdit(area, edit);
        return;
    }
    if (button.dataset.suggestTag) {
        const input = node(view, 'notesComposeTags');
        const tag = button.dataset.suggestTag;
        const parts = input.value.trim() ? input.value.trim().split(/[\s,，]+/) : [];
        if (input.value && !/[\s,，]$/.test(input.value) && parts.length && tag.toLocaleLowerCase().includes(parts.at(-1).replace(/^#/, '').toLocaleLowerCase())) {
            parts.pop();
        }
        const merged = [...new Set([...parts.map(item => item.replace(/^#/, '')).filter(Boolean), tag])].slice(0, 8);
        input.value = merged.join(' ') + ' ';
        syncComposerChange(view);
        input.focus();
        return;
    }
    if (button.dataset.newTone) {
        view.newCategoryTone = button.dataset.newTone;
        node(view, 'notesNewCategoryTones').querySelectorAll('[data-new-tone]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.newTone === view.newCategoryTone)));
        return;
    }
    if (button.dataset.catTone) {
        const name = button.closest('[data-cat-name]')?.dataset.catName;
        if (!name) return;
        const categories = view.prefs.categories.map(item => item.name === name ? { ...item, tone: button.dataset.catTone } : item);
        updatePrefs(view, { categories });
        return;
    }
    if (button.dataset.removeCategory) {
        if (view.prefs.categories.length <= 1) return;
        const target = button.dataset.removeCategory;
        const categories = view.prefs.categories.filter(item => item.name !== target);
        const defaultCategory = view.prefs.defaultCategory === target ? '' : view.prefs.defaultCategory;
        if (view.category === target) view.category = '';
        updatePrefs(view, { categories, defaultCategory });
        return;
    }
    if (button.dataset.prefColor) { updatePrefs(view, { defaultColor: button.dataset.prefColor }); return; }
    if (button.dataset.bulkAction) {
        const action = button.dataset.bulkAction;
        if (action === 'clear') { view.selected.clear(); view.selecting = false; render(view); return; }
        if (action === 'all') { view.selected = new Set(view.visible.map(note => note.id)); render(view); return; }
        await act(view, action, [...view.selected]); return;
    }
    if (button.dataset.emptyAction === 'create') openComposer(view);
    if (button.dataset.emptyAction === 'reset') { view.category = ''; view.color = 'all'; view.tag = ''; view.date = ''; node(view, 'notesSearch').value = ''; render(view); }
    if (button.dataset.closeDialog) closeDialog(view, button.dataset.closeDialog);
}

function bindEditorKeyBehavior(area, { onSubmit = null, onTogglePreview = null, onFind = null } = {}, signal) {
    area.addEventListener('keydown', event => {
        if (event.isComposing) return;
        const mod = event.ctrlKey || event.metaKey;
        const key = event.key.toLowerCase();
        if (mod && event.key === 'Enter' && onSubmit) { event.preventDefault(); onSubmit(); return; }
        if (mod && !event.shiftKey && ['b', 'i'].includes(key)) {
            event.preventDefault();
            const edit = formatNoteSelection(area.value, area.selectionStart, area.selectionEnd, key === 'b' ? 'bold' : 'italic');
            if (edit) applyTextEdit(area, edit);
            return;
        }
        if (mod && event.shiftKey && key === 'p' && onTogglePreview) { event.preventDefault(); onTogglePreview(); return; }
        if (mod && key === 'f' && onFind) { event.preventDefault(); onFind(); return; }
        if (event.key === 'Tab' && !mod && !event.altKey) {
            event.preventDefault();
            const edit = formatNoteSelection(area.value, area.selectionStart, area.selectionEnd, event.shiftKey ? 'outdent' : 'indent');
            if (edit) applyTextEdit(area, edit);
            return;
        }
        if (event.key === 'Enter' && !event.shiftKey && !mod && area.selectionStart === area.selectionEnd) {
            const next = continueNoteList(area.value, area.selectionStart);
            if (next) { event.preventDefault(); applyTextEdit(area, next); }
        }
    }, { signal });
}

async function init({ timeline = false } = {}) {
    destroy();
    const root = document.querySelector('.notes-shell'); if (!root) return;
    const prefs = loadPrefs();
    const embedded = Boolean(window.__DTKIT_TOOL_PAGE_CONTEXT?.embedded);
    root.dataset.embedded = String(embedded);
    const view = {
        root, controller: new AbortController(), notes: [], prefs,
        filter: 'all', category: '', color: 'all', tag: '', date: '',
        layout: timeline ? 'timeline' : prefs.layout,
        instance: window.__DTKIT_TOOL_PAGE_CONTEXT?.instanceId || crypto.randomUUID(),
        selected: new Set(), selecting: false, expanded: new Set(),
        cards: new Map(), exiting: new Map(), pending: new Set(), animations: new Set(),
        dialogFocus: new Map(), urls: new Set(), urlTimers: new Set(), copyTimers: new Set(),
        request: 0, native: Boolean(window.__TAURI__?.core?.invoke),
        creating: false, batchBusy: false, importing: false,
        composeColor: prefs.defaultColor, composeCategory: prefs.defaultCategory,
        quickColor: prefs.defaultColor, quickCategory: prefs.defaultCategory, quickFocused: false,
        newCategoryTone: CATEGORY_TONES[0], editAutosave: null, findMatches: [], findIndex: -1
    };
    currentView = view; const { signal } = view.controller;
    node(view, 'notesSort').value = prefs.sort;
    const savedQuick = loadQuickDraft(view);
    if (savedQuick) {
        node(view, 'notesQuickTitle').value = savedQuick.title;
        node(view, 'notesQuickContent').value = savedQuick.content;
        if (savedQuick.category) view.quickCategory = savedQuick.category;
        if (COLORS.includes(savedQuick.color)) view.quickColor = savedQuick.color;
    }
    const darkScheme = matchMedia('(prefers-color-scheme: dark)');
    const syncScheme = () => root.classList.toggle('notes-system-dark', darkScheme.matches);
    syncScheme();
    darkScheme.addEventListener('change', syncScheme, { signal });
    root.addEventListener('click', event => handleClick(view, event), { signal });
    document.addEventListener('pointerdown', event => {
        if (!alive(view)) return;
        root.querySelectorAll('details[open]').forEach(menu => { if (!menu.contains(event.target)) menu.open = false; });
    }, { signal });
    node(view, 'notesCreate').addEventListener('click', () => openComposer(view), { signal });
    node(view, 'notesQuickCreate')?.addEventListener('click', () => createNote(view, true), { signal });
    node(view, 'notesSettingsTrigger')?.addEventListener('click', () => openSettings(view), { signal });
    node(view, 'notesManageCategories')?.addEventListener('click', () => openSettings(view), { signal });
    node(view, 'notesSearch').addEventListener('input', () => render(view), { signal });
    node(view, 'notesSort').addEventListener('change', event => {
        view.prefs = savePrefs({ ...view.prefs, sort: event.target.value });
        render(view);
    }, { signal });
    node(view, 'notesRefresh').addEventListener('click', () => refresh(view), { signal });
    node(view, 'notesSelect').addEventListener('click', () => { view.selecting = !view.selecting; if (!view.selecting) view.selected.clear(); render(view); }, { signal });
    root.addEventListener('change', event => {
        if (event.target.matches('[data-task-line]')) void toggleTask(view, event.target);
    }, { signal });

    // Inline quick capture bar
    const quickForm = node(view, 'notesQuickCapture');
    quickForm.addEventListener('focusin', () => { view.quickFocused = true; updateQuickCapture(view); }, { signal });
    quickForm.addEventListener('focusout', event => {
        if (!quickForm.contains(event.relatedTarget)) { view.quickFocused = false; updateQuickCapture(view); }
    }, { signal });
    quickForm.addEventListener('input', () => {
        updateQuickCapture(view);
        storeQuickDraft(view, { title: node(view, 'notesQuickTitle').value, content: node(view, 'notesQuickContent').value, category: view.quickCategory, color: view.quickColor });
    }, { signal });
    quickForm.addEventListener('submit', event => { event.preventDefault(); void submitQuickCapture(view, false); }, { signal });
    node(view, 'notesQuickOpenDesktop').addEventListener('click', () => void submitQuickCapture(view, true), { signal });
    node(view, 'notesQuickInsertDate').addEventListener('pointerdown', event => event.preventDefault(), { signal });
    node(view, 'notesQuickInsertDate').addEventListener('click', () => insertDateAtCaret(node(view, 'notesQuickContent')), { signal });
    quickForm.querySelectorAll('[data-quick-format]').forEach(btn => btn.addEventListener('pointerdown', event => event.preventDefault(), { signal }));
    bindEditorKeyBehavior(node(view, 'notesQuickContent'), { onSubmit: () => void submitQuickCapture(view, false) }, signal);

    // Date, category clear, empty trash, bulk category
    node(view, 'notesDate').addEventListener('click', () => {
        const latest = view.matches.reduce((max, note) => Math.max(max, note.createdAt), 0);
        view.month = view.date ? new Date(view.date + 'T00:00:00') : new Date(latest || Date.now());
        view.month.setDate(1);
        renderCalendar(root, view.month, view.date, view.matches);
        showDialog(view, 'notesCalendar');
    }, { signal });
    node(view, 'notesToday').addEventListener('click', () => setDate(view, localDay(Date.now())), { signal });
    node(view, 'notesClearDate').addEventListener('click', () => setDate(view, ''), { signal });
    node(view, 'notesClearCategory')?.addEventListener('click', () => { view.category = ''; render(view); }, { signal });
    node(view, 'notesEmptyTrash')?.addEventListener('click', () => {
        const trashedIds = view.notes.filter(note => Boolean(note.trashedAt)).map(note => note.id);
        if (trashedIds.length) void act(view, 'delete', trashedIds);
    }, { signal });
    node(view, 'notesBulkCategory')?.addEventListener('change', event => {
        const value = event.target.value;
        event.target.value = '__placeholder__';
        if (value === '__placeholder__' || !view.selected.size) return;
        void setCategory(view, [...view.selected], value);
    }, { signal });
    node(view, 'notesExportMarkdown').addEventListener('click', () => {
        download(view, view.visible.map(noteMarkdown).join('\n---\n\n'), '随记-' + (view.date || localDay(Date.now())) + '.md', 'text/markdown;charset=utf-8');
    }, { signal });

    // Composer / Editor interactions
    node(view, 'notesComposeForm').addEventListener('input', event => {
        if (event.target.closest('#notesEditorFind')) return;
        syncComposerChange(view);
    }, { signal });
    node(view, 'notesComposePin').addEventListener('change', () => syncComposerChange(view), { signal });
    node(view, 'notesPreview').addEventListener('click', () => updatePreview(view, node(view, 'notesPreviewBody').hidden), { signal });
    node(view, 'notesFocus').addEventListener('click', event => {
        const focused = node(view, 'notesComposer').classList.toggle('is-focused');
        event.currentTarget.setAttribute('aria-pressed', String(focused));
        node(view, 'notesComposeContent').focus();
    }, { signal });
    node(view, 'notesPopDesktop').addEventListener('click', () => void submitComposer(view, { popToDesktop: true }), { signal });
    node(view, 'notesEditorToolbar').querySelectorAll('button').forEach(btn => btn.addEventListener('pointerdown', event => event.preventDefault(), { signal }));
    node(view, 'notesEditorInsertDate').addEventListener('click', () => {
        updatePreview(view, false);
        insertDateAtCaret(node(view, 'notesComposeContent'));
    }, { signal });
    bindEditorKeyBehavior(node(view, 'notesComposeContent'), {
        onSubmit: () => void submitComposer(view),
        onTogglePreview: () => updatePreview(view, node(view, 'notesPreviewBody').hidden),
        onFind: () => showEditorFind(view, true)
    }, signal);

    // Editor find bar
    node(view, 'notesEditorFindToggle').addEventListener('click', () => showEditorFind(view, node(view, 'notesEditorFind').hidden), { signal });
    node(view, 'notesEditorFindInput').addEventListener('input', () => { view.findIndex = -1; refreshEditorFind(view, false); }, { signal });
    node(view, 'notesEditorFindInput').addEventListener('keydown', event => {
        if (event.key === 'Enter') { event.preventDefault(); refreshEditorFind(view, true, event.shiftKey ? -1 : 1); }
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); showEditorFind(view, false); }
    }, { signal });
    node(view, 'notesEditorFindPrev').addEventListener('click', () => refreshEditorFind(view, true, -1), { signal });
    node(view, 'notesEditorFindNext').addEventListener('click', () => refreshEditorFind(view, true, 1), { signal });
    node(view, 'notesEditorFindClose').addEventListener('click', () => showEditorFind(view, false), { signal });

    node(view, 'notesSaveCopy').addEventListener('click', () => createNote(view), { signal });
    node(view, 'notesRecover').addEventListener('click', async () => {
        const draft = view.recovery;
        if (!draft || !await confirm(view, '恢复之前的草稿？', '将替换编辑框中的内容，已保存的记录保持不变。', '恢复草稿')) return;
        try {
            fillComposer(view, { ...validateSeed(draft), open: draft.open });
            view.recovered = draft;
            if (view.edit && draft.revision !== view.edit.revision) {
                view.editAutosave?.dispose(); view.editAutosave = null;
                view.edit = { ...view.edit, revision: draft.revision, staleSnapshot: true };
                node(view, 'notesEditSaveStatus').hidden = true;
                node(view, 'notesSaveCopy').hidden = false;
                notice(view, '原记录已更新，请将旧草稿另存为新随记。', true);
            }
            node(view, 'notesRecover').hidden = true;
            updatePreview(view, false); syncComposerChange(view);
        } catch (error) { notice(view, String(error), true); }
    }, { signal });
    node(view, 'notesComposeForm').addEventListener('submit', event => { event.preventDefault(); void submitComposer(view); }, { signal });
    node(view, 'notesComposeCancel').addEventListener('click', () => dismissComposer(view), { signal });

    // Settings dialog bindings
    node(view, 'notesAddCategoryForm').addEventListener('submit', event => {
        event.preventDefault();
        const input = node(view, 'notesNewCategoryName');
        const name = normalizeCategoryName(input.value);
        if (!name) return;
        if (view.prefs.categories.some(item => item.name === name)) {
            notice(view, `分类「${name}」已存在。`, true); return;
        }
        if (view.prefs.categories.length >= 16) {
            notice(view, '最多保留 16 个自定义分类。', true); return;
        }
        input.value = '';
        updatePrefs(view, { categories: [...view.prefs.categories, { name, tone: view.newCategoryTone }] });
        notice(view, `已添加分类「${name}」。`);
    }, { signal });
    node(view, 'notesResetCategories').addEventListener('click', () => {
        updatePrefs(view, { categories: DEFAULT_CATEGORIES.map(item => ({ ...item })), defaultCategory: '' });
        notice(view, '已恢复默认分类。');
    }, { signal });
    node(view, 'notesPrefQuickBar').addEventListener('change', event => updatePrefs(view, { showQuickBar: event.target.checked }), { signal });
    node(view, 'notesPrefAutoSave').addEventListener('change', event => updatePrefs(view, { autoSave: event.target.checked }), { signal });
    node(view, 'notesPrefCardClick').addEventListener('change', event => updatePrefs(view, { cardClickAction: event.target.value }), { signal });
    node(view, 'notesPrefDefaultCategory').addEventListener('change', event => updatePrefs(view, { defaultCategory: event.target.value }), { signal });

    node(view, 'notesConfirmAccept').addEventListener('click', () => settleConfirm(view, true), { signal });
    node(view, 'notesConfirmCancel').addEventListener('click', () => settleConfirm(view, false), { signal });
    node(view, 'notesHelpTrigger')?.addEventListener('click', () => showDialog(view, 'notesHelp'), { signal });
    node(view, 'notesExport').addEventListener('click', () => exportNotes(view), { signal });
    node(view, 'notesImport').addEventListener('click', () => node(view, 'notesImportFile').click(), { signal });
    node(view, 'notesImportFile').addEventListener('change', event => importFile(view, event.target.files?.[0]), { signal });
    node(view, 'notesUndo').addEventListener('click', () => { const ids = view.undo; if (ids) act(view, 'restore', ids); }, { signal });
    for (const [id, visible] of [['notesShowAll', true], ['notesHideAll', false]]) node(view, id)?.addEventListener('click', async () => {
        try { await invoke('set_sticky_notes_visible', { visible }); notice(view, visible ? '已显示桌面便签。' : '已隐藏桌面便签，内容仍会自动保存。'); }
        catch (error) { notice(view, String(error), true); }
    }, { signal });
    root.querySelectorAll('dialog').forEach(dialog => {
        dialog.addEventListener('cancel', event => { event.preventDefault(); event.stopPropagation(); dismissDialog(view, dialog); }, { signal });
        dialog.addEventListener('click', event => { if (event.target !== dialog || view.creating) return; const rect = dialog.getBoundingClientRect(); if (event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom) return; dismissDialog(view, dialog); }, { signal });
    });
    document.addEventListener('keydown', event => {
        if (!alive(view) || event.isComposing) return;
        const modifier = event.ctrlKey || event.metaKey;
        const dialog = [...root.querySelectorAll('dialog[open]')].at(-1);
        if (dialog) {
            if (dialog.id === 'notesComposer') {
                if (modifier && event.key === 'Enter') { event.preventDefault(); void submitComposer(view); return; }
                if (modifier && event.key.toLowerCase() === 'f') { event.preventDefault(); showEditorFind(view, true); return; }
                if (modifier && event.shiftKey && event.key.toLowerCase() === 'p') { event.preventDefault(); updatePreview(view, node(view, 'notesPreviewBody').hidden); return; }
            }
            if (event.key === 'Escape') event.stopPropagation();
            return;
        }
        const menu = root.querySelector('details[open]');
        if (event.key === 'Escape' && menu) { event.preventDefault(); event.stopPropagation(); menu.open = false; menu.querySelector('summary').focus(); return; }
        if (modifier && event.key.toLowerCase() === 'n') { event.preventDefault(); openComposer(view); }
        if (modifier && ['k', 'f'].includes(event.key.toLowerCase())) { event.preventDefault(); node(view, 'notesSearch').focus(); }
        const editing = event.target.closest('input,textarea,[contenteditable=true]');
        if (modifier && event.key.toLowerCase() === 'a' && view.selecting && !editing) { event.preventDefault(); view.selected = new Set(view.visible.map(note => note.id)); render(view); }
        if (event.key === 'Escape' && view.selecting) { event.preventDefault(); event.stopPropagation(); view.selected.clear(); view.selecting = false; render(view); }
    }, { signal, capture: true });
    if (!embedded) window.addEventListener('focus', () => scheduleRefresh(view), { signal });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleRefresh(view); }, { signal });
    window.addEventListener('dtkit:power-state', event => { if (!event.detail?.suspended) scheduleRefresh(view); }, { signal });
    render(view); updateCompose(view);
    if (!view.native) { notice(view, '请在 DtKit 桌面版中使用随记，内容会保存在本机。'); return; }
    try {
        const dispose = await window.__TAURI__.event?.listen?.('sticky-notes-changed', () => scheduleRefresh(view));
        if (!alive(view)) { dispose?.(); return; } view.unlisten = dispose;
    } catch (error) { notice(view, `实时列表暂不可用，可手动刷新：${error}`, true); }
    if (alive(view)) await refresh(view);
}

function serialize() {
    const view = currentView; if (!view) return null;
    return {
        version: 1, filter: view.filter, category: view.category, color: view.color, tag: view.tag, date: view.date,
        layout: view.layout, query: node(view, 'notesSearch').value, sort: node(view, 'notesSort').value,
        compose: view.newDraft || composeSnapshot(view), composerOpen: node(view, 'notesComposer').open,
        edit: view.edit ? { id: view.edit.id, revision: view.edit.revision, draft: composeSnapshot(view) } : null
    };
}

async function restore(snapshot) {
    const view = currentView; if (!alive(view) || snapshot?.version !== 1 || view.creating) return;
    const dialog = node(view, 'notesComposer');
    if (dialog.dataset.closing) {
        await new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
        if (!alive(view)) return;
    }
    view.editAutosave?.dispose(); view.editAutosave = null;
    if (dialog.open) dialog.close();
    view.edit = view.newDraft = null;
    view.filter = filters.includes(snapshot.filter) ? snapshot.filter : 'all';
    view.category = typeof snapshot.category === 'string' ? snapshot.category.slice(0, LIMITS.category) : '';
    view.color = COLORS.includes(snapshot.color) ? snapshot.color : 'all';
    view.tag = typeof snapshot.tag === 'string' ? snapshot.tag.slice(0, 32) : '';
    view.date = /^\d{4}-\d{2}-\d{2}$/.test(snapshot.date) ? snapshot.date : '';
    view.layout = ['list', 'timeline'].includes(snapshot.layout) ? snapshot.layout : 'grid';
    node(view, 'notesSearch').value = String(snapshot.query || '').slice(0, 200);
    node(view, 'notesSort').value = ['updated', 'created', 'title'].includes(snapshot.sort) ? snapshot.sort : 'updated';
    if (snapshot.compose) try {
        fillComposer(view, { ...validateSeed(snapshot.compose), open: snapshot.compose.open });
    } catch { /* Invalid snapshots never replace a current draft. */ }
    render(view); updateCompose(view);
    if (!snapshot.composerOpen) return;
    if (!snapshot.edit) return openComposer(view);
    const { id, revision, draft } = snapshot.edit;
    const note = view.notes.find(item => item.id === id);
    try {
        const stale = note?.revision !== revision || note.opened || note.trashedAt;
        const original = !stale ? note : { id, revision, staleSnapshot: true };
        openComposer(view, original, validateSeed(draft));
        if (stale) {
            node(view, 'notesSaveCopy').hidden = false;
            notice(view, '原记录已变化或已打开，请保留草稿并检查最新内容。', true);
        }
    } catch { /* Ignore invalid editor snapshots. */ }
}

function destroy() {
    const view = currentView; if (!view) return;
    view.editAutosave?.dispose(); view.editAutosave = null;
    view.controller.abort(); view.unlisten?.(); clearTimeout(view.noticeTimer); clearTimeout(view.refreshTimer); view.request++; view.confirmResolve?.(false);
    view.animations.forEach(animation => animation.cancel());
    view.urlTimers.forEach(clearTimeout); view.urls.forEach(url => URL.revokeObjectURL(url));
    view.copyTimers.forEach(clearTimeout); view.copyTimers.clear();
    view.root.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
    currentView = null;
}

async function flush() {
    const view = currentView;
    if (!view) return;
    if (view.editAutosave) {
        const state = view.editAutosave.getState();
        if (state.dirty || state.status === 'saving') await view.editAutosave.flush();
    }
    if (view.creating || view.batchBusy || view.pending.size) throw new Error('随记正在保存，请稍候');
    if (view.edit && view.newDraftError) throw new Error('新随记草稿暂存失败，请先保存或复制草稿');
    if (view.draftError) storeDraft(view, composeSnapshot(view));
}

function getPagePanel() {
    const view = currentView;
    if (!view || !alive(view)) return null;
    const activeCount = view.notes.filter(note => !note.trashedAt && !note.archived).length;
    const openedCount = view.notes.filter(note => !note.trashedAt && note.opened).length;
    const urgentCount = view.notes.filter(note => !note.trashedAt && !note.archived && !note.completed && categoryTone(note.category, view.prefs.categories) === 'danger').length;
    return {
        summary: `共 ${activeCount} 条随记${openedCount ? ` · ${openedCount} 张在桌面` : ''}${urgentCount ? ` · ${urgentCount} 条加急` : ''}`,
        status: `点卡片：${view.prefs.cardClickAction === 'edit' ? '库内阅读编辑' : '打开桌面小窗'} · ${view.prefs.autoSave ? '自动保存' : '手动保存'}`,
        hint: '可在此管理「加急 / 待做」等分类、速记框显示及点击习惯。',
        actions: [
            { id: 'settings', label: '随记设置与分类', icon: 'ri-settings-3-line' },
            { id: 'toggle-quick-bar', label: view.prefs.showQuickBar ? '隐藏顶部速记框' : '显示顶部速记框', icon: 'ri-edit-line' },
            { id: 'toggle-card-click', label: view.prefs.cardClickAction === 'edit' ? '改点卡片直接开小窗' : '改点卡片库内编辑', icon: 'ri-eye-line' },
            { id: 'export', label: '导出全部备份', icon: 'ri-download-2-line' },
            { id: 'import', label: '导入随记文件', icon: 'ri-upload-2-line' },
            { id: 'help', label: '使用帮助与快捷键', icon: 'ri-question-line' }
        ]
    };
}

function runPageAction(actionId) {
    const view = currentView;
    if (!view || !alive(view)) return;
    if (actionId === 'settings') return openSettings(view);
    if (actionId === 'toggle-quick-bar') {
        updatePrefs(view, { showQuickBar: !view.prefs.showQuickBar });
        notice(view, view.prefs.showQuickBar ? '已开启顶部速记框。' : '已隐藏顶部速记框，可在「页面设置」中随时开启。');
        return;
    }
    if (actionId === 'toggle-card-click') {
        const next = view.prefs.cardClickAction === 'edit' ? 'open' : 'edit';
        updatePrefs(view, { cardClickAction: next });
        notice(view, next === 'edit' ? '单击卡片现已切换为：库内阅读与编辑。' : '单击卡片现已切换为：直接打开桌面小窗。');
        return;
    }
    if (actionId === 'export') return exportNotes(view);
    if (actionId === 'import') return node(view, 'notesImportFile').click();
    if (actionId === 'help') return showDialog(view, 'notesHelp');
}

registerTool({
    id: 'sticky-notes', name: '随记', icon: 'ri-sticky-note-line', colorClass: 'tool-card__icon--yellow', category: 'utility', status: 'ready',
    description: '备忘录与桌面便签，支持随手速记、分类、卡片、时间线、日历检索、清单和归档。',
    template, init, destroy, serialize, restore, flush, getPagePanel, runPageAction
});
