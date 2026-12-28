import test from 'node:test';
import assert from 'node:assert/strict';
import {
    COLORS, TEMPLATES, DEFAULT_CATEGORIES, extractTags, taskProgress, normalizeNote, filterNotes,
    validateSeed, makeBackup, parseImport, noteMarkdown, safeFilename,
    normalizePrefs, extractSearchSnippet, highlightText, relativeDateLabel, formatDayHeading
} from '../src/tools/sticky-notes/core.js';

const seed = (changes = {}) => ({ title: '工作计划', content: '设计评审 #工作', color: 'yellow', pinned: false, ...changes });
const note = (changes = {}) => normalizeNote({ ...seed(), id: '1', revision: 1, createdAt: 100, updatedAt: 200, trashedAt: null, opened: false, ...changes });

test('tags support Chinese, punctuation and deduplicate casing without treating headings as tags', () => {
    assert.deepEqual(extractTags('#工作， #Design #design #两步-走\n## 标题 https://a.test/#anchor foo#bar #'), ['工作', 'Design', '两步-走']);
    assert.deepEqual(extractTags('<img src=x> #安全'), ['安全']);
});

test('task statistics skip fenced code and ordinary brackets', () => {
    assert.deepEqual(taskProgress('- [ ] 要做\n* [X] 完成\n```md\n- [x] 代码\n```\n[ ] 文字\n- [x]x'), { total: 2, done: 1 });
});

test('normalization tolerates invalid native data without throwing during display', () => {
    assert.equal(normalizeNote(null), null);
    assert.equal(normalizeNote({ id: '1', title: [] }), null);
    const normalized = note({ color: 'unknown', createdAt: NaN, updatedAt: 1e100, trashedAt: -1 });
    assert.equal(normalized.color, 'yellow'); assert.equal(normalized.updatedAt, 0); assert.equal(normalized.trashedAt, null);
    assert.doesNotThrow(() => new Date(normalized.updatedAt).toISOString());
});

test('search combines tokens and quoted phrases across title/body safely', () => {
    const items = [note(), note({ id: '2', title: '下次会议', content: '前端 Design Review #工作' })];
    assert.deepEqual(filterNotes(items, { query: '"design review" 工作' }).map(item => item.id), ['2']);
    assert.deepEqual(filterNotes(items, { query: '<img [' }), []);
    assert.deepEqual(filterNotes(items, { query: '设计 工作' }).map(item => item.id), ['1']);
});

test('all/opened/pinned/trash filters compose with colors and exact tags', () => {
    const items = [note({ pinned: true }), note({ id: '2', color: 'green', opened: true }), note({ id: '3', trashedAt: 300, pinned: true, opened: true })];
    assert.equal(filterNotes(items).length, 2);
    assert.deepEqual(filterNotes(items, { filter: 'pinned' }).map(item => item.id), ['1']);
    assert.deepEqual(filterNotes(items, { filter: 'opened', color: 'green', tag: '工作' }).map(item => item.id), ['2']);
    assert.deepEqual(filterNotes(items, { filter: 'trash' }).map(item => item.id), ['3']);
    assert.equal(filterNotes(items, { tag: '作' }).length, 0);
});

test('sorting is stable, newest first and keeps pinned notes ahead', () => {
    const items = [note({ id: 'old', updatedAt: 200, createdAt: 100 }), note({ id: 'new', updatedAt: 400, createdAt: 300 }), note({ id: 'pin', pinned: true, title: 'A' })];
    assert.deepEqual(filterNotes(items).map(item => item.id), ['pin', 'new', 'old']);
    assert.deepEqual(filterNotes(items, { sort: 'created' }).map(item => item.id), ['pin', 'new', 'old']);
});

test('seeds enforce UTF16 native limits and strip unrelated/imported identity fields', () => {
    assert.deepEqual(validateSeed({ ...seed(), id: '../no', revision: 999, opened: true }), seed());
    assert.throws(() => validateSeed(seed({ title: '📝'.repeat(81) })), /160/);
    assert.throws(() => validateSeed(seed({ content: 'x\0y' })), /空字符/);
    assert.throws(() => validateSeed(seed({ color: 'red' })), /颜色/);
    assert.throws(() => validateSeed(seed({ pinned: 'true' })), /设置/);
    assert.doesNotThrow(() => validateSeed(seed({ content: '📝'.repeat(50000) })));
});

test('all templates are valid native seeds', () => {
    for (const value of Object.values(TEMPLATES)) assert.doesNotThrow(() => validateSeed({ ...value, pinned: false }));
    assert.equal(COLORS.length, 6);
});

test('JSON backup round trip includes trash and regenerable content, excludes window and identity state', () => {
    const items = [note(), note({ id: '2', trashedAt: 300, opened: true, pinned: true })];
    const backup = makeBackup(items, new Date('2026-10-20T00:00:00Z'));
    assert.equal(JSON.parse(backup).format, 'dtkit-sticky-notes');
    assert.equal(JSON.parse(backup).notes[0].id, undefined);
    assert.equal(JSON.parse(backup).notes[1].opened, undefined);
    const imported = parseImport(backup, { filename: '备份.json' });
    assert.equal(imported.length, 2); assert.equal(imported[1].trashedAt, 300); assert.equal(imported[1].pinned, true);
});

test('imports reject malformed, unsupported, empty and partial-invalid backups', () => {
    assert.throws(() => parseImport('{', { filename: 'bad.json' }), /解析/);
    assert.throws(() => parseImport('{"version":3,"notes":[]}', { filename: 'bad.json' }), /格式/);
    assert.throws(() => parseImport('[]', { filename: 'empty.json' }), /没有随记/);
    assert.throws(() => parseImport(JSON.stringify([seed(), seed({ content: 42 })]), { filename: 'bad.json' }), /第 2 条/);
    assert.throws(() => parseImport('hello', { filename: 'bad.exe' }), /支持导入/);
});

test('native-store backup import strips geometry and supports BOM', () => {
    const imported = parseImport('\uFEFF' + JSON.stringify({ version: 1, notes: [{ ...seed(), geometry: { x: 1 }, id: 'old', revision: 500 }] }), { filename: 'notes.json' });
    assert.deepEqual(imported, [{ ...seed(), trashedAt: null }]);
});

test('capacity checked before native import and markdown text keeps exact content', () => {
    assert.throws(() => parseImport(JSON.stringify([seed(), seed()]), { filename: 'notes.json', currentCount: 699 }), /剩余 1/);
    assert.deepEqual(parseImport('\uFEFF# 标题\n- [ ] 工作', { filename: '会议信息.md' }), [{ title: '会议信息', content: '# 标题\n- [ ] 工作', color: 'yellow', pinned: false, trashedAt: null }]);
    assert.throws(() => parseImport('x'.repeat(100001), { filename: 'long.txt' }), /第 1 条/);
});

test('exports Markdown and portable filenames without interpreting markup', () => {
    assert.equal(noteMarkdown(seed({ title: '<img>', content: '- [ ] hello' })), '# <img>\n\n- [ ] hello\n');
    assert.equal(safeFilename('a/b:c*?. '), 'a-b-c--.md');
    assert.equal(safeFilename(''), '无标题随记.md');
});

test('completion is independent from checklist progress, searchable and portable', () => {
    const done = note({ completed: true, content: '- [ ] 尚未勾选' });
    assert.equal(done.progress.done, 0);
    assert.deepEqual(filterNotes([done]), [done]);
    assert.deepEqual(filterNotes([done], { filter: 'active' }), []);
    assert.deepEqual(filterNotes([done], { filter: 'completed' }), [done]);
    assert.deepEqual(filterNotes([done], { query: '尚未勾选' }), [done]);
    assert.equal(parseImport(makeBackup([done]), { filename: 'notes.json' })[0].completed, true);
    assert.deepEqual(filterNotes([note({ completed: true, trashedAt: 300 })], { filter: 'completed' }), []);
});

test('timeline uses creation dates and independent list pins, tags and archive', () => {
    const first = note({ id: 'old', libraryPinned: true, pinned: false, tags: ['重要'], createdAt: new Date(2025, 2, 9, 23, 55).getTime() });
    const latest = note({ id: 'new', libraryPinned: false, pinned: true, createdAt: new Date(2025, 2, 10, 0, 5).getTime() });
    const archived = note({ id: 'archived', archived: true, completed: true, tags: ['旧记录'] });
    const items = [first, latest, archived];
    assert.deepEqual(filterNotes(items), [first, latest]);
    assert.deepEqual(filterNotes(items, { sort: 'timeline' }), [latest, first]);
    assert.deepEqual(filterNotes(items, { filter: 'pinned' }), [first]);
    assert.deepEqual(filterNotes(items, { date: '2025-03-10' }), [latest]);
    assert.deepEqual(filterNotes(items, { tag: '重要', query: '#工作' }), [first]);
    assert.deepEqual(filterNotes(items, { filter: 'archive' }), [archived]);
    assert.deepEqual(filterNotes(items, { filter: 'completed' }), [archived]);
    assert.deepEqual(filterNotes(items, { query: '#旧记录' }), [archived]);
});

test('legacy JSON and combined backups preserve timestamps, manual tags and independent flags', () => {
    const memo = { title: '备忘录', body: '内容 #行内', tags: ['独立'], archived: true, pinned: true, createdAt: 12, updatedAt: 14 };
    const parse = notes => parseImport(JSON.stringify({ version: 1, notes }), { filename: 'records.json' });
    const [old, imported] = parse([seed({ pinned: true }), memo]);
    assert.equal(old.libraryPinned, true);
    assert.equal(imported.libraryPinned, true);
    assert.equal(imported.pinned, false);
    assert.equal(imported.content, memo.body);
    assert.deepEqual(imported.tags, memo.tags);
    assert.equal(imported.archived, true);
    assert.throws(() => parse([{ ...memo, tags: ['x'.repeat(33)] }]), /标签/);
    assert.throws(() => parse([{ ...memo, archived: 'false' }]), /状态/);
    const unified = note({ ...imported, pinned: true, libraryPinned: false, completed: true });
    assert.deepEqual(unified.tags, ['独立', '行内']);
    assert.match(noteMarkdown(unified), /#独立/);
    const [copy] = parseImport(makeBackup([unified]), { filename: 'backup.json' });
    assert.deepEqual(copy, { ...imported, pinned: true, libraryPinned: false, completed: true });
});

test('categories validate, filter, search, export and round-trip through JSON backups', () => {
    assert.throws(() => validateSeed(seed({ category: ' 加急' })), /分类/);
    assert.throws(() => validateSeed(seed({ category: '类'.repeat(25) })), /分类/);
    assert.throws(() => validateSeed(seed({ category: 'a\0b' })), /分类/);
    const urgent = note({ id: 'u1', title: '线上告警', content: '排查日志', category: '加急' });
    const todo = note({ id: 't1', title: '买咖啡', content: '顺路取快递', category: '待做' });
    assert.deepEqual(filterNotes([urgent, todo], { category: '加急' }).map(item => item.id), ['u1']);
    assert.deepEqual(filterNotes([urgent, todo], { query: '待做' }).map(item => item.id), ['t1']);
    assert.match(noteMarkdown(urgent), /> 分类：加急/);
    const [restored] = parseImport(makeBackup([urgent]), { filename: 'backup.json' });
    assert.equal(restored.category, '加急');
});

test('preferences normalize defaults, custom categories, layout and card interaction settings', () => {
    const defaults = normalizePrefs(null);
    assert.deepEqual(defaults.categories.map(item => item.name), DEFAULT_CATEGORIES.map(item => item.name));
    assert.equal(defaults.showQuickBar, true);
    assert.equal(defaults.cardClickAction, 'edit');
    assert.equal(defaults.autoSave, true);
    const custom = normalizePrefs({
        layout: 'timeline', sort: 'created', showQuickBar: false, cardClickAction: 'open', autoSave: false,
        defaultColor: 'blue', defaultCategory: '等待回复',
        categories: [{ name: '等待回复', tone: 'blue' }, { name: '等待回复', tone: 'danger' }, { name: '  ', tone: 'gray' }]
    });
    assert.equal(custom.layout, 'timeline');
    assert.equal(custom.sort, 'created');
    assert.equal(custom.showQuickBar, false);
    assert.equal(custom.cardClickAction, 'open');
    assert.equal(custom.autoSave, false);
    assert.equal(custom.defaultCategory, '等待回复');
    assert.deepEqual(custom.categories, [{ name: '等待回复', tone: 'blue' }]);
});

test('multi-token search highlights all tokens safely and extracts context snippets for long notes', () => {
    const esc = value => value.replace(/[&<>]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch]);
    const highlighted = highlightText('设计评审 <安全> 工作清单', '工作 设计', esc);
    assert.equal(highlighted, '<mark>设计</mark>评审 &lt;安全&gt; <mark>工作</mark>清单');
    const longBody = '前文填充内容。'.repeat(120) + '关键目标接口字段' + '后文。'.repeat(20);
    const snippet = extractSearchSnippet(longBody, '关键目标', 200);
    assert.ok(snippet.startsWith('…'));
    assert.ok(snippet.includes('关键目标接口字段'));
    const now = new Date(2026, 11, 16, 14, 30).getTime();
    assert.equal(relativeDateLabel(now - 10_000, now), '刚刚');
    assert.equal(relativeDateLabel(now - 5 * 60_000, now), '5 分钟前');
    assert.match(formatDayHeading('2026-12-16', now), /^今天/);
    assert.match(formatDayHeading('2026-12-15', now), /^昨天/);
});
