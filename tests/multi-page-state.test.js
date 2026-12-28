import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.localStorage = { getItem: () => null, setItem() {} };
globalThis.window = {};

const { createNewTabConfig } = await import('../src/core/state.js');
const { readToolWorkspace, MAX_JOURNAL_BYTES } = await import('../src/core/toolWorkspace.js');

test('long histories and all referenced drafts survive workspace recovery', () => {
    const history = Array.from({ length: 300 }, (_, i) => ({ toolId: 'html-preview', instanceId: `page-${i}` }));
    const journal = { version: 1, activeTabId: 'tab', tabs: [{ id: 'tab', history, historyIndex: 289 }],
        pages: history.map(item => ({ ...item, schema: 1, draft: item.instanceId })) };
    const original = localStorage.getItem;
    localStorage.getItem = () => JSON.stringify(journal);
    try {
        const restored = readToolWorkspace(id => id === 'html-preview' ? { icon: 'test' } : null);
        assert.equal(restored.tabs[0].history.length, 300);
        assert.equal(restored.tabs[0].instanceId, 'page-289');
        assert.equal(restored.pages.size, 300);
        assert.equal(restored.pages.get('page-299').draft, 'page-299');
        journal.tabs[0].history.splice(0, 1, { toolId: 'removed-tool' });
        assert.equal(readToolWorkspace(id => id === 'html-preview' ? {} : null).tabs[0].instanceId, 'page-289');
        localStorage.getItem = () => ' '.repeat(MAX_JOURNAL_BYTES + 1);
        assert.equal(readToolWorkspace(() => ({})), null);
    } finally { localStorage.getItem = original; }
});

test('multiple pages created within the same millisecond have distinct identities', () => {
    const originalNow = Date.now;
    Date.now = () => 123456789;
    try {
        const pages = Array.from({ length: 32 }, () => createNewTabConfig());
        assert.equal(new Set(pages.map(page => page.id)).size, pages.length);
    } finally {
        Date.now = originalNow;
    }
});

test('each page owns its navigation history and mutations cannot leak to another page', () => {
    const first = createNewTabConfig();
    const second = createNewTabConfig();
    first.toolId = 'html-preview';
    first.history[0].scrollTop = 250;
    first.history.push({ toolId: 'html-preview', viewType: 'toolLibrary', instanceId: 'first-preview' });
    first.historyIndex = 1;

    assert.equal(second.toolId, null);
    assert.equal(second.historyIndex, 0);
    assert.deepEqual(second.history, [{ toolId: null, viewType: 'toolLibrary' }]);
    assert.notEqual(first.history, second.history);
    assert.notEqual(first.history[0], second.history[0]);
});

test('memo workspace pages and history resume in the unified timeline without losing filters', () => {
    const original = localStorage.getItem;
    const item = { toolId: 'memo', instanceId: 'm1' };
    localStorage.getItem = () => JSON.stringify({ version: 1, activeTabId: 't',
        tabs: [{ id: 't', title: '备忘录', history: [item], historyIndex: 0 }],
        pages: [{ ...item, schema: 1, state: { version: 1, filter: 'archive', date: '2026-12-11' } }] });
    try {
        const restored = readToolWorkspace(id => id === 'sticky-notes' ? { icon: 'test' } : null);
        assert.equal(restored.tabs[0].toolId, 'sticky-notes');
        assert.equal(restored.tabs[0].title, '随记');
        assert.equal(restored.pages.get('m1').toolId, 'sticky-notes');
        assert.deepEqual(restored.pages.get('m1').state, { version: 1, filter: 'archive', date: '2026-12-11', layout: 'timeline' });
    } finally { localStorage.getItem = original; }
});
