import { MAX_NOTE_LENGTH, noteStats } from '../../sticky-note/editor-model.js';

export const COLORS = Object.freeze(['yellow', 'green', 'blue', 'pink', 'purple', 'gray']);
export const COLOR_LABELS = Object.freeze({ yellow: '暖黄', green: '浅绿', blue: '雾蓝', pink: '樱粉', purple: '淡紫', gray: '岩灰' });
export const CATEGORY_TONES = Object.freeze(['danger', 'amber', 'teal', 'blue', 'purple', 'gray']);
export const CATEGORY_TONE_LABELS = Object.freeze({ danger: '醒红', amber: '琥珀', teal: '青绿', blue: '雾蓝', purple: '淡紫', gray: '石板' });
export const DEFAULT_CATEGORIES = Object.freeze([
    Object.freeze({ name: '加急', tone: 'danger' }),
    Object.freeze({ name: '待做', tone: 'amber' }),
    Object.freeze({ name: '日常', tone: 'teal' }),
    Object.freeze({ name: '灵感', tone: 'purple' })
]);
export const PREFS_KEY = 'dtkit.notes.prefs.v1';
export const DEFAULT_PREFS = Object.freeze({
    layout: 'grid',
    sort: 'updated',
    showQuickBar: true,
    cardClickAction: 'edit',
    autoSave: true,
    defaultColor: 'yellow',
    defaultCategory: '',
    categories: DEFAULT_CATEGORIES
});
export const LIMITS = Object.freeze({ notes: 700, title: 160, category: 24, content: MAX_NOTE_LENGTH, importBytes: 76 * 1024 * 1024 });
export const TEMPLATES = Object.freeze({
    blank: { title: '', content: '', color: 'yellow' },
    todo: { title: '今日待办', content: '- [ ] 第一件重要的事\n- [ ] \n- [ ] ', color: 'green' },
    meeting: { title: '会议记录', content: '## 讨论要点\n\n\n## 待办与负责人\n- [ ] \n\n## 下一步\n', color: 'blue' },
    idea: { title: '灵感速记', content: '## 一个想法\n\n\n## 为什么值得做\n\n\n## 下一小步\n- [ ] ', color: 'purple' },
    daily: { title: '每日复盘', content: '## 今日重点\n- [ ] \n\n## 随手记录\n\n\n## 今日小结\n', color: 'green', category: '日常' }
});

export function validateCategory(category) {
    if (typeof category !== 'string' || category.trim() !== category || category.includes('\0') || category.length > LIMITS.category) {
        throw new Error('分类名称最多 24 字，且不能含首尾空格或空字符。');
    }
    return category;
}

export function normalizeCategoryName(raw) {
    return String(raw ?? '').replace(/\0/g, '').trim().slice(0, LIMITS.category);
}

export function categoryTone(name, categories = DEFAULT_CATEGORIES) {
    if (!name) return 'gray';
    const configured = categories.find(item => item.name === name);
    if (configured && CATEGORY_TONES.includes(configured.tone)) return configured.tone;
    const builtin = DEFAULT_CATEGORIES.find(item => item.name === name);
    return builtin ? builtin.tone : 'gray';
}

export function normalizePrefs(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const seen = new Set();
    const list = Array.isArray(source.categories)
        ? source.categories
            .map(item => {
                const name = normalizeCategoryName(typeof item === 'string' ? item : item?.name);
                const tone = CATEGORY_TONES.includes(item?.tone) ? item.tone : categoryTone(name, DEFAULT_CATEGORIES);
                return name ? { name, tone } : null;
            })
            .filter(item => item && !seen.has(item.name) && seen.add(item.name))
            .slice(0, 16)
        : DEFAULT_CATEGORIES.map(item => ({ ...item }));
    const categories = list.length ? list : DEFAULT_CATEGORIES.map(item => ({ ...item }));
    const defaultCategory = normalizeCategoryName(source.defaultCategory || '');
    return {
        layout: ['grid', 'timeline', 'list'].includes(source.layout) ? source.layout : DEFAULT_PREFS.layout,
        sort: ['updated', 'created', 'title'].includes(source.sort) ? source.sort : DEFAULT_PREFS.sort,
        showQuickBar: typeof source.showQuickBar === 'boolean' ? source.showQuickBar : DEFAULT_PREFS.showQuickBar,
        cardClickAction: source.cardClickAction === 'open' ? 'open' : 'edit',
        autoSave: typeof source.autoSave === 'boolean' ? source.autoSave : DEFAULT_PREFS.autoSave,
        defaultColor: COLORS.includes(source.defaultColor) ? source.defaultColor : DEFAULT_PREFS.defaultColor,
        defaultCategory: categories.some(item => item.name === defaultCategory) ? defaultCategory : '',
        categories
    };
}

export function loadPrefs(storage = globalThis.localStorage) {
    try {
        const raw = storage?.getItem?.(PREFS_KEY);
        return normalizePrefs(raw ? JSON.parse(raw) : null);
    } catch {
        return normalizePrefs(null);
    }
}

export function savePrefs(prefs, storage = globalThis.localStorage) {
    const normalized = normalizePrefs(prefs);
    try { storage?.setItem?.(PREFS_KEY, JSON.stringify(normalized)); }
    catch { /* Preferences are optional and never block note persistence. */ }
    return normalized;
}

export function extractTags(text) {
    const tags = new Map();
    for (const match of String(text || '').matchAll(/(?:^|\s)#([\p{L}\p{N}_-]{1,30})(?=$|\s|[，。！？,.;:!?])/gu)) {
        const tag = match[1];
        if (!tags.has(tag.toLocaleLowerCase())) tags.set(tag.toLocaleLowerCase(), tag);
    }
    return [...tags.values()].slice(0, 30);
}

export function taskProgress(text) {
    const stats = noteStats(text);
    return { total: stats.tasks, done: stats.completed };
}

export function localDay(timestamp) {
    const date = new Date(timestamp);
    const two = value => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

export function relativeDateLabel(timestamp, now = Date.now()) {
    const diff = now - timestamp;
    if (diff >= 0 && diff < 60_000) return '刚刚';
    if (diff >= 0 && diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
    const targetDay = localDay(timestamp);
    const today = localDay(now);
    const date = new Date(timestamp);
    if (targetDay === today) {
        return '今天 ' + date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    }
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    if (targetDay === localDay(yesterday)) return '昨天';
    if (date.getFullYear() === new Date(now).getFullYear()) {
        return date.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
    }
    return date.toLocaleDateString('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatDayHeading(day, now = Date.now()) {
    const today = localDay(now);
    const yesterdayDate = new Date(now);
    yesterdayDate.setDate(yesterdayDate.getDate() - 1);
    const yesterday = localDay(yesterdayDate);
    const date = new Date(`${day}T00:00:00`);
    const weekday = date.toLocaleDateString('zh-CN', { weekday: 'short' });
    const monthDay = date.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' });
    if (day === today) return `今天 · ${monthDay} ${weekday}`;
    if (day === yesterday) return `昨天 · ${monthDay} ${weekday}`;
    if (date.getFullYear() === new Date(now).getFullYear()) return `${monthDay} ${weekday}`;
    return `${date.getFullYear()}年${monthDay} ${weekday}`;
}

export function parseTags(text) {
    return [...new Set(text.split(/[\s,，]+/).map(tag => tag.replace(/^#/, '')).filter(Boolean))];
}

export function searchTokens(query) {
    return [...String(query || '').trim().toLocaleLowerCase().matchAll(/"([^"]+)"|(\S+)/g)]
        .map(match => match[1] || match[2])
        .filter(Boolean);
}

export function extractSearchSnippet(content, query, maxLength = 700) {
    const text = String(content || '');
    const tokens = searchTokens(query);
    if (!tokens.length || text.length <= maxLength) return text.slice(0, maxLength);
    const lower = text.toLocaleLowerCase();
    let earliest = -1;
    for (const token of tokens) {
        const index = lower.indexOf(token);
        if (index >= 0 && (earliest === -1 || index < earliest)) earliest = index;
    }
    if (earliest < 140) return text.slice(0, maxLength);
    const start = Math.max(0, earliest - 80);
    return '…' + text.slice(start, start + maxLength);
}

export function highlightText(text, query, escapeHtml) {
    const source = String(text || '');
    const tokens = [...new Set(searchTokens(query))].sort((a, b) => b.length - a.length);
    if (!tokens.length) return escapeHtml(source);
    const escapedTokens = tokens.map(token => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const regex = new RegExp(`(${escapedTokens.join('|')})`, 'giu');
    let result = '';
    let cursor = 0;
    for (const match of source.matchAll(regex)) {
        result += escapeHtml(source.slice(cursor, match.index));
        result += '<mark>' + escapeHtml(match[0]) + '</mark>';
        cursor = match.index + match[0].length;
    }
    return result + escapeHtml(source.slice(cursor));
}

export function normalizeNote(note) {
    if (!note || typeof note.id !== 'string' || typeof note.title !== 'string' || typeof note.content !== 'string') return null;
    const createdAt = Number.isFinite(note.createdAt) && note.createdAt >= 0 && note.createdAt <= 8.64e15 ? note.createdAt : 0;
    const updatedAt = Number.isFinite(note.updatedAt) && note.updatedAt >= createdAt && note.updatedAt <= 8.64e15 ? note.updatedAt : createdAt;
    const manualTags = Array.isArray(note.tags) ? note.tags.filter(tag => typeof tag === 'string') : [];
    const category = typeof note.category === 'string' ? normalizeCategoryName(note.category) : '';
    const tags = [...new Set([...manualTags, ...extractTags(note.title + '\n' + note.content)])];
    return {
        ...note, day: localDay(createdAt), archived: note.archived === true, libraryPinned: Boolean(note.libraryPinned ?? note.pinned),
        color: COLORS.includes(note.color) ? note.color : 'yellow', createdAt, updatedAt,
        trashedAt: Number.isFinite(note.trashedAt) && note.trashedAt > 0 && note.trashedAt <= 8.64e15 ? note.trashedAt : null,
        completed: note.completed === true, opened: Boolean(note.opened), pinned: Boolean(note.pinned),
        category, tags, manualTags, progress: taskProgress(note.content),
        searchText: [note.title, note.content, category, ...manualTags.map(tag => '#' + tag)].join('\n').toLocaleLowerCase()
    };
}

export function filterNotes(notes, { filter = 'all', category = '', color = 'all', tag = '', date = '', query = '', sort = 'updated' } = {}) {
    const tokens = searchTokens(query);
    const selected = notes.filter(note => {
        if (Boolean(note.trashedAt) !== (filter === 'trash')) return false;
        if (filter === 'completed' && !note.completed) return false;
        if (filter === 'archive' && !note.archived) return false;
        if (filter === 'all' && note.archived && !tokens.length) return false;
        if (filter === 'active' && (note.completed || note.archived)) return false;
        if (filter === 'pinned' && !note.libraryPinned || filter === 'opened' && !note.opened) return false;
        if (category && note.category !== category) return false;
        if (date && note.day !== date) return false;
        if (color !== 'all' && note.color !== color) return false;
        if (tag && !note.tags.some(item => item.toLocaleLowerCase() === tag.toLocaleLowerCase())) return false;
        return tokens.every(token => note.searchText.includes(token));
    });
    return selected.sort((a, b) => {
        if (sort === 'timeline') return b.createdAt - a.createdAt;
        if (filter !== 'trash' && a.libraryPinned !== b.libraryPinned) return Number(b.libraryPinned) - Number(a.libraryPinned);
        if (sort === 'title') return (a.title.trim() || '无标题随记').localeCompare(b.title.trim() || '无标题随记', 'zh-CN') || b.updatedAt - a.updatedAt;
        return sort === 'created' ? b.createdAt - a.createdAt : (b.trashedAt || b.updatedAt) - (a.trashedAt || a.updatedAt);
    });
}

export function validateSeed(value) {
    if (!value || typeof value.title !== 'string' || value.title.length > LIMITS.title
        || typeof value.content !== 'string' || value.content.length > LIMITS.content
        || /\0/.test(value.title + value.content)) throw new Error('标题最多 160 字、正文最多 100000 字，且不能含空字符。');
    if (!COLORS.includes(value.color) || typeof value.pinned !== 'boolean') throw new Error('便签颜色或置顶设置无效。');
    const tags = value.manualTags ?? value.tags;
    if (tags !== undefined && (!Array.isArray(tags) || tags.length > 8 || new Set(tags).size !== tags.length
        || tags.some(tag => typeof tag !== 'string' || !tag || tag.trim() !== tag || tag.length > 32 || tag.includes('\0')))) {
        throw new Error('最多 8 个独立标签，每项最多 32 字且不能重复。');
    }
    const category = value.category === undefined || value.category === null ? '' : validateCategory(value.category);
    return {
        title: value.title, content: value.content, color: value.color, pinned: value.pinned,
        ...(tags ? { tags } : {}),
        ...(category ? { category } : {})
    };
}

export function makeBackup(notes, now = new Date()) {
    return JSON.stringify({
        format: 'dtkit-sticky-notes', version: 1, exportedAt: now.toISOString(), notes: notes.map(note => ({
            ...validateSeed(note), libraryPinned: note.libraryPinned, archived: note.archived, completed: note.completed === true,
            createdAt: note.createdAt, updatedAt: note.updatedAt, trashedAt: note.trashedAt || null
        }))
    }, null, 2);
}

export function parseImport(text, { filename = '导入随记.txt', currentCount = 0 } = {}) {
    if (new TextEncoder().encode(text).length > LIMITS.importBytes) throw new Error('文件超过 76 MiB，请拆分后导入。');
    let values;
    if (/\.json$/i.test(filename)) {
        let backup;
        try { backup = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw new Error('JSON 文件无法解析，请选择有效的随记备份。'); }
        if (Array.isArray(backup)) values = backup;
        else if (backup && (backup.version === 1 || (backup.version === 2 && !backup.format)) && (!backup.format || backup.format === 'dtkit-sticky-notes') && Array.isArray(backup.notes)) values = backup.notes;
        else throw new Error('不支持此备份格式，请选择 DtKit 随记 JSON 备份。');
    } else if (/\.(md|txt)$/i.test(filename)) {
        values = [{ title: filename.replace(/\.(md|txt)$/i, '').slice(0, LIMITS.title), content: text.replace(/^\uFEFF/, ''), color: 'yellow', pinned: false }];
    } else throw new Error('支持导入 .json 备份、.md 或 .txt 文本。');
    if (!values.length) throw new Error('文件中没有随记。');
    if (values.length > LIMITS.notes || currentCount + values.length > LIMITS.notes) throw new Error(`最多保存 700 条随记，当前剩余 ${Math.max(0, LIMITS.notes - currentCount)} 个位置。`);
    return values.map((value, index) => {
        try {
            if (typeof value.body === 'string' && value.content == null) {
                value = { ...value, content: value.body, color: 'green', libraryPinned: value.pinned, pinned: false };
            }
            const seed = validateSeed(value);
            for (const key of ['createdAt', 'updatedAt', 'trashedAt']) {
                if (value[key] == null) continue;
                if (!Number.isSafeInteger(value[key]) || value[key] < 0 || value[key] > 8.64e15) throw new Error('记录时间无效。');
                if (key === 'trashedAt' && value[key] === 0) throw new Error('回收站时间无效。');
                seed[key] = value[key];
            }
            for (const key of ['completed', 'archived', 'libraryPinned']) {
                if (value[key] == null) continue;
                if (typeof value[key] !== 'boolean') throw new Error('记录状态无效。');
                seed[key] = value[key];
            }
            if (value.libraryPinned == null && seed.pinned) seed.libraryPinned = true;
            return { ...seed, trashedAt: value.trashedAt ?? null };
        } catch (error) { throw new Error(`第 ${index + 1} 条随记：${error.message}`); }
    });
}

export function noteMarkdown(note) {
    const tags = note.manualTags?.map(tag => '#' + tag).join(' ');
    const header = note.title.trim() ? `# ${note.title.trim()}\n\n` : '';
    const meta = note.category ? `> 分类：${note.category}\n\n` : '';
    return `${header}${meta}${note.content}\n${tags ? '\n' + tags + '\n' : ''}`;
}

export function safeFilename(title, extension = 'md') {
    return (String(title || '').trim().replace(/[<>:"/\\|?*\x00-\x1F]/g, '-').replace(/[. ]+$/g, '').slice(0, 64) || '无标题随记') + '.' + extension;
}
