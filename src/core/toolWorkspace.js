// The serialized byte budget bounds recovery; never silently discard long-lived tabs or drafts.
export const WORKSPACE_KEY = 'dtkit_tool_workspace_v1';
export const MAX_JOURNAL_BYTES = 8 * 1024 * 1024;
export const validId = value => typeof value === 'string' && /^[\w-]{1,96}$/.test(value);

export function readToolWorkspace(getTool) {
    try {
        const source = localStorage.getItem(WORKSPACE_KEY);
        if (!source || source.length > MAX_JOURNAL_BYTES) return null;
        const journal = JSON.parse(source);
        if (journal.version !== 1 || !Array.isArray(journal.tabs)) return null;
        // Migrate legacy page identities together so the runtime accepts their snapshots.
        for (const tab of journal.tabs) {
            if (!Array.isArray(tab?.history)) continue;
            for (const item of tab.history) {
                if (item?.toolId === 'memo') item.toolId = 'sticky-notes';
            }
            if (tab.history[tab.historyIndex]?.toolId === 'sticky-notes' && typeof tab.title === 'string') {
                tab.title = tab.title.replace(/^(便签|备忘录)(?=$|\s+\d+$)/, '随记');
            }
        }
        for (const page of Array.isArray(journal.pages) ? journal.pages : []) {
            if (page?.toolId === 'memo') {
                page.toolId = 'sticky-notes';
                page.state = { version: 1, ...page.state, layout: 'timeline' };
            }
        }
        const tabs = journal.tabs.filter(tab => validId(tab?.id) && Array.isArray(tab.history))
            .map(tab => {
                const position = Math.max(0, Math.min(tab.history.length - 1, Number(tab.historyIndex) || 0));
                let restoredIndex = -1;
                const history = tab.history.filter((item, index) => {
                    const keep = item && (!item.toolId || item.toolId === 'settings' || getTool(item.toolId));
                    if (keep && index <= position) restoredIndex++;
                    return keep;
                })
                    .map(item => ({ toolId: item.toolId || null, viewType: ['toolLibrary', 'favorites', 'settings'].includes(item.viewType) ? item.viewType : 'toolLibrary',
                        ...(validId(item.instanceId) ? { instanceId: item.instanceId } : {}), scrollTop: Math.max(0, Number(item.scrollTop) || 0) }));
                const historyIndex = Math.min(history.length - 1, Math.max(0, restoredIndex));
                const current = history[historyIndex] || { toolId: null, viewType: 'toolLibrary' };
                return { id: tab.id, title: typeof tab.title === 'string' ? tab.title.slice(0, 100) : '工具库',
                    icon: getTool(current.toolId)?.icon || 'ri-apps-2-line', badge: '工具', history, historyIndex,
                    ...current, active: false };
            }).filter(tab => tab.history.length);
        if (!tabs.length || new Set(tabs.map(tab => tab.id)).size !== tabs.length) return null;
        const activeTabId = tabs.some(tab => tab.id === journal.activeTabId) ? journal.activeTabId : tabs[0].id;
        const pages = new Map();
        for (const entry of Array.isArray(journal.pages) ? journal.pages : []) {
            if (validId(entry?.instanceId) && getTool(entry.toolId) && entry.schema === 1) pages.set(entry.instanceId, entry);
        }
        return { tabs, activeTabId, pages };
    } catch { return null; }
}
