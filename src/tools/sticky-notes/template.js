import { CATEGORY_TONES, CATEGORY_TONE_LABELS } from './core.js';

const paths = {
    archive: '<path d="M3 4h18v4H3zM5 8v12h14V8M10 12h4"/>',
    focus: '<path d="M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5"/>',
    timeline: '<circle cx="5" cy="5" r="2"/><circle cx="5" cy="18" r="2"/><path d="M5 7v9M11 5h9M11 10h6M11 18h9"/>',
    note: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h8l6-6V5a2 2 0 0 0-2-2h-4Z"/><path d="M14 21v-5a1 1 0 0 1 1-1h5M8 8h8M8 12h5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    pin: '<path d="m16 3 5 5-4 1-4 4-1 4-5-5 4-1 4-4 1-4ZM7 17l-4 4"/>',
    search: '<circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4.5 4.5"/>',
    trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 14h12l1-14M10 10v6M14 10v6"/>',
    grid: '<rect x="4" y="4" width="6" height="6" rx="1.4"/><rect x="14" y="4" width="6" height="6" rx="1.4"/><rect x="4" y="14" width="6" height="6" rx="1.4"/><rect x="14" y="14" width="6" height="6" rx="1.4"/>',
    list: '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>',
    import: '<path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4"/>',
    export: '<path d="M12 15V3m-4 4 4-4 4 4M4 16v4h16v-4"/>',
    close: '<path d="m6 6 12 12M6 18 18 6"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
    arrowUpRight: '<path d="M6 18 18 6M6 6h12v12"/>',
    duplicate: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M15 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3"/>',
    copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
    more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 7a7 7 0 0 1 11-2l3 3M4 16l3 3a7 7 0 0 0 11-2"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.7 2.2c-.8.5-1.2.8-1.2 2.3M12 17h.01"/>',
    window: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 8h18M7 6h.01M10 6h.01"/>',
    restore: '<path d="M3 10h5V5"/><path d="M4 10a8 8 0 1 1 1 8M12 8v5l3 2"/>',
    chevronDown: '<path d="m7 10 5 5 5-5"/>',
    checklist: '<path d="m3 6 1.5 1.5L7 4M10 6h10M10 12h10M10 18h10"/><rect x="3" y="11" width="4" height="4" rx=".7"/><path d="M3 19h4"/>',
    meeting: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 10h18M8 14h2M14 14h2M8 17h2"/>',
    bulb: '<path d="M9 18h6M10 21h4M9 15c0-1.5-3-3-3-6a6 6 0 0 1 12 0c0 3-3 4.5-3 6H9ZM12 1v1M3 4l1 1M20 5l1-1"/>',
    select: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="m8 12 3 3 5-6"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 10h18M8 14h3M8 17h5"/>',
    shield: '<path d="M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6l-8-3Z"/><path d="m8 12 3 3 5-6"/>',
    keyboard: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 12h.01M10 12h.01M14 12h.01M18 12h.01M7 15h10"/>',
    download: '<path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4"/>',
    undo: '<path d="M3 10h5V5"/><path d="M4 10a8 8 0 1 1 1 8"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
    edit: '<path d="m15 4 5 5M4 20l5-1L20 8a2.8 2.8 0 0 0-4-4L5 15l-1 5Z"/>',
    folder: '<path d="M3 7V5h7l2 2h7a2 2 0 0 1 2 2v10H3V7Z"/>',
    tag: '<path d="M3 3h8l10 10-8 8L3 11V3Z"/><circle cx="7.5" cy="7.5" r="1"/>',
    checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>',
    quote: '<path d="M5 7h5v6H6a1 1 0 0 1-1-1V7Zm9 0h5v6h-4a1 1 0 0 1-1-1V7ZM5 17c3 0 5-1.5 5-4M14 17c3 0 5-1.5 5-4"/>',
    code: '<path d="m8 7-5 5 5 5m8-10 5 5-5 5"/>',
    codeblock: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="m9 10-2 2 2 2m6-4 2 2-2 2m-3.5 1 1-6"/>',
    send: '<path d="m3 11 18-8-8 18-2-8-8-2Zm8 2L21 3"/>',
    flag: '<path d="M5 3v18M5 4h11l-2 4 2 4H5"/>',
    daily: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"/>'
};

export function icon(name, className = '') {
    return `<svg class="notes-icon${className ? ` ${className}` : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.note}</svg>`;
}

const colorNames = { yellow: '暖黄', green: '薄荷', blue: '雾蓝', pink: '樱粉', purple: '浅紫', gray: '石灰' };

export function template() {
    return `<div class="notes-shell">
        <div class="notes-container">
            <header class="notes-header">
                <div class="notes-heading"><span class="notes-stack" aria-hidden="true">${icon('note')}</span><h2>随记</h2></div>
                <div class="notes-header-actions">
                    <button id="notesSettingsTrigger" class="notes-icon-button notes-standalone-settings" type="button" aria-label="随记设置与分类" title="随记设置与分类">${icon('settings')}</button>
                    <button id="notesQuickCreate" class="notes-button notes-button--quiet" type="button" aria-label="桌面速记" title="直接打开一张空白桌面便签">${icon('window')}<span>桌面速记</span></button>
                    <button id="notesCreate" class="notes-button notes-button--primary" type="button">${icon('plus')}<span>新建随记</span><kbd>Ctrl N</kbd></button>
                </div>
            </header>
            <div class="notes-workspace">
                <aside class="notes-sidebar" aria-label="整理随记">
                    <span class="notes-section-label">记录库</span>
                    <div id="notesFilters" class="notes-filters" role="group" aria-label="记录分类"><span class="notes-filter-indicator" aria-hidden="true"></span>
                        <button id="notesActiveTab" data-filter="all" type="button" aria-pressed="true">${icon('note')}<span>全部记录</span><small id="notesActiveCount">0</small></button>
                        <button data-filter="active" type="button" aria-pressed="false">${icon('checklist')}<span>未完成</span><small id="notesPendingCount">0</small></button>
                        <button id="notesPinnedTab" data-filter="pinned" type="button" aria-pressed="false">${icon('pin')}<span>已置顶</span><small id="notesPinnedCount">0</small></button>
                        <button id="notesOpenedTab" data-filter="opened" type="button" aria-pressed="false">${icon('window')}<span>桌面上</span><small id="notesOpenedCount">0</small></button>
                        <button id="notesCompletedTab" data-filter="completed" type="button" aria-pressed="false">${icon('checkCircle')}<span>已完成</span><small id="notesCompletedCount">0</small></button>
                        <button id="notesArchiveTab" data-filter="archive" type="button" aria-pressed="false">${icon('archive')}<span>已归档</span><small id="notesArchiveCount">0</small></button>
                        <button id="notesTrashTab" data-filter="trash" type="button" aria-pressed="false">${icon('trash')}<span>回收站</span><small id="notesTrashCount">0</small></button>
                    </div>
                    <div id="notesCategorySection" class="notes-category-section">
                        <div class="notes-section-head">
                            <span class="notes-section-label">分类</span>
                            <button id="notesManageCategories" class="notes-mini-icon-button" type="button" aria-label="管理分类与页面设置" title="管理分类与偏好">${icon('settings')}</button>
                        </div>
                        <div id="notesCategories" class="notes-categories" role="group" aria-label="按分类筛选"></div>
                    </div>
                    <div class="notes-color-section"><span class="notes-section-label">纸张颜色</span><div id="notesColorFilter" class="notes-color-filter" role="group" aria-label="按纸张颜色筛选"><button data-filter-color="all" class="notes-color-all" type="button" aria-label="全部颜色" title="全部颜色" aria-pressed="true">${icon('grid')}</button>${Object.entries(colorNames).map(([color, label]) => `<button type="button" data-filter-color="${color}" data-color="${color}" aria-label="${label}便签" title="${label}便签" aria-pressed="false"><span></span></button>`).join('')}</div></div>
                    <div id="notesTagSection" class="notes-tag-section"><span class="notes-section-label">标签</span><div id="notesTags" class="notes-tags" aria-label="按标签筛选"></div></div>
                    <div class="notes-window-controls" aria-label="桌面小窗管理"><button id="notesShowAll" type="button" title="显示已经打开的桌面便签">${icon('eye')}显示小窗</button><button id="notesHideAll" type="button" title="暂时隐藏桌面便签">${icon('window')}暂时隐藏</button></div>
                    <div class="notes-sidebar-bottom"><span>${icon('shield')}仅保存在本机</span><div><button id="notesImport" type="button">${icon('import')}导入</button><button id="notesExport" type="button">${icon('export')}导出</button><button id="notesHelpTrigger" type="button" aria-label="随记使用帮助" title="使用帮助">${icon('help')}</button></div></div>
                </aside>
                <section class="notes-library" aria-label="记录库">
                    <div class="notes-toolbar"><label class="notes-search">${icon('search')}<input id="notesSearch" type="search" placeholder="搜索标题、内容、分类或 #标签" aria-label="搜索随记" autocomplete="off"><kbd>Ctrl F</kbd></label><div class="notes-toolbar-actions"><button id="notesDate" type="button" class="notes-icon-button" aria-label="按创建日期筛选" title="按创建日期筛选" aria-pressed="false">${icon('calendar')}</button><label class="notes-sort"><span class="notes-sr-only">排序方式</span><select id="notesSort" aria-label="排序方式"><option value="updated">最近修改</option><option value="created">创建时间</option><option value="title">标题名称</option></select>${icon('chevronDown')}</label><div class="notes-layout" role="group" aria-label="查看方式"><button type="button" data-layout="grid" aria-pressed="true" aria-label="卡片视图" title="卡片视图">${icon('grid')}</button><button type="button" data-layout="timeline" aria-pressed="false" aria-label="时间线" title="按创建时间查看">${icon('timeline')}<span>时间线</span></button><button type="button" data-layout="list" aria-pressed="false" aria-label="列表视图" title="列表视图">${icon('list')}</button></div><button id="notesSelect" class="notes-icon-button" type="button" aria-label="批量选择随记" aria-pressed="false" title="批量选择">${icon('select')}</button><button id="notesRefresh" class="notes-icon-button" type="button" aria-label="刷新随记" title="刷新">${icon('refresh')}</button></div></div>
                    <form id="notesQuickCapture" class="notes-quick-capture" data-color="yellow" aria-label="随手记一条">
                        <div class="notes-quick-head">
                            <input id="notesQuickTitle" type="text" maxlength="160" placeholder="标题（可选）" aria-label="速记标题" autocomplete="off">
                        </div>
                        <textarea id="notesQuickContent" rows="1" maxlength="100000" placeholder="随时记下一句话、待办或灵感… 支持 #标签，Ctrl+Enter 直接保存" aria-label="随手速记内容" spellcheck="false"></textarea>
                        <div class="notes-quick-footer">
                            <div class="notes-quick-meta">
                                <div id="notesQuickCategories" class="notes-cat-picker" role="group" aria-label="选择速记分类"></div>
                                <div id="notesQuickColors" class="notes-quick-colors" role="group" aria-label="选择速记纸张颜色">${Object.entries(colorNames).map(([color, label]) => `<button type="button" data-quick-color="${color}" data-color="${color}" aria-label="${label}" title="${label}" aria-pressed="${color === 'yellow'}"><span></span></button>`).join('')}</div>
                                <div class="notes-quick-helpers">
                                    <button type="button" class="notes-mini-icon-button" data-quick-format="checklist" aria-label="插入待办清单" title="插入待办清单">${icon('checklist')}</button>
                                    <button type="button" class="notes-mini-icon-button" id="notesQuickInsertDate" aria-label="插入今天日期" title="插入今天日期">${icon('calendar')}</button>
                                </div>
                            </div>
                            <div class="notes-quick-actions">
                                <button id="notesQuickOpenDesktop" class="notes-mini-icon-button" type="button" aria-label="保存并贴到桌面" title="保存并贴到桌面" disabled>${icon('arrowUpRight')}</button>
                                <button id="notesQuickSubmit" class="notes-button notes-button--primary notes-quick-submit" type="submit" disabled>${icon('send')}<span>记下来</span><kbd>Ctrl ↵</kbd></button>
                            </div>
                        </div>
                    </form>
                    <div class="notes-library-caption">
                        <div><strong id="notesSummary">全部记录</strong><span id="notesResultCount">0 条记录</span></div>
                        <div id="notesFilterChips" class="notes-filter-chips">
                            <button type="button" id="notesClearCategory" hidden></button>
                            <button type="button" id="notesClearDate" hidden></button>
                        </div>
                        <div class="notes-caption-actions">
                            <button type="button" id="notesEmptyTrash" class="notes-danger-link" hidden>${icon('trash')}清空回收站</button>
                            <button type="button" id="notesExportMarkdown" title="导出筛选结果为 Markdown">${icon('download')}导出 Markdown</button>
                        </div>
                    </div>
                    <div id="notesList" class="notes-grid" data-layout="grid" aria-label="随记列表"></div>
                </section>
            </div>
            <div id="notesBulk" class="notes-bulk" role="region" aria-label="批量操作" hidden>
                <span class="notes-bulk-count">已选 <strong id="notesSelectedCount">0</strong> 条</span>
                <div class="notes-bulk-actions">
                    <button data-bulk-action="all" type="button" title="选择当前列表全部记录">${icon('select')}<span>全选</span></button>
                    <button data-bulk-action="pin" type="button" title="批量列表置顶">${icon('pin')}<span>置顶</span></button>
                    <button data-bulk-action="archive" type="button" title="批量归档">${icon('archive')}<span>归档</span></button>
                    <button data-bulk-action="unarchive" type="button" title="批量取消归档" hidden>${icon('restore')}<span>取消归档</span></button>
                    <label class="notes-bulk-cat-wrap" title="批量设置分类"><span class="notes-sr-only">批量设置分类</span><select id="notesBulkCategory" aria-label="批量设置分类"><option value="__placeholder__">设分类…</option></select></label>
                    <button data-bulk-action="open" type="button" title="在桌面打开">${icon('window')}<span>打开</span></button>
                    <button data-bulk-action="close" type="button" title="关闭桌面小窗">${icon('close')}<span>关闭</span></button>
                    <button data-bulk-action="export" type="button" title="导出选中便签">${icon('export')}<span>导出</span></button>
                    <button data-bulk-action="trash" class="is-danger" type="button" title="移入回收站">${icon('trash')}<span>移入回收站</span></button>
                    <button data-bulk-action="restore" type="button" title="恢复选中便签" hidden>${icon('restore')}<span>恢复</span></button>
                    <button data-bulk-action="delete" class="is-danger" type="button" title="永久删除选中便签" hidden>${icon('trash')}<span>永久删除</span></button>
                </div>
                <button data-bulk-action="clear" class="notes-bulk-clear" type="button" aria-label="取消选择" title="取消选择">${icon('close')}</button>
            </div>
            <div id="notesNotice" class="notes-notice" role="status" aria-live="polite" hidden>${icon('checkCircle')}<span id="notesNoticeText"></span><button id="notesUndo" type="button" hidden>${icon('undo')}撤销</button></div>
        </div>
        <dialog id="notesCalendar" class="notes-dialog" aria-label="按创建日期筛选">
            <header class="notes-dialog-header"><button type="button" class="notes-icon-button" data-month="-1" aria-label="上个月">‹</button><h3 id="notesMonth"></h3><button type="button" class="notes-icon-button" data-month="1" aria-label="下个月">›</button></header>
            <div class="notes-calendar-days" id="notesDays"></div>
            <div class="notes-week" id="notesWeek"></div>
            <footer class="notes-dialog-footer"><button type="button" class="notes-button" data-date="">全部日期</button><button type="button" class="notes-button" id="notesToday">今天</button><button type="button" class="notes-button" data-close-dialog="notesCalendar">关闭</button></footer>
        </dialog>
        <input id="notesImportFile" class="notes-sr-only" type="file" accept=".json,.md,.txt,application/json,text/markdown,text/plain" tabindex="-1" aria-label="导入随记文件">
        <dialog id="notesComposer" class="notes-dialog notes-composer" data-color="yellow" aria-labelledby="notesComposerHeading">
            <form id="notesComposeForm" class="notes-compose-form">
                <header class="notes-dialog-header">
                    <div class="notes-composer-title-wrap">
                        <h3 id="notesComposerHeading">新建随记</h3>
                        <span id="notesEditSaveStatus" class="notes-autosave-pill" data-state="saved" role="status" aria-live="polite" hidden>已自动保存</span>
                    </div>
                    <div class="notes-editor-tools">
                        <button id="notesRecover" class="notes-button" type="button" hidden>恢复草稿</button>
                        <button id="notesPopDesktop" class="notes-icon-button" type="button" title="保存并贴到桌面" aria-label="保存并贴到桌面" hidden>${icon('arrowUpRight')}</button>
                        <button id="notesEditorFindToggle" class="notes-icon-button" type="button" title="查找正文 · Ctrl+F" aria-label="查找正文" aria-expanded="false">${icon('search')}</button>
                        <button id="notesPreview" class="notes-icon-button" type="button" title="Markdown 预览 · Ctrl+Shift+P" aria-label="Markdown 预览" aria-pressed="false">${icon('eye')}</button>
                        <button id="notesFocus" class="notes-icon-button" type="button" title="专注写作" aria-label="专注写作" aria-pressed="false">${icon('focus')}</button>
                        <button id="notesComposeCancel" class="notes-icon-button" type="button" aria-label="关闭新建随记">${icon('close')}</button>
                    </div>
                </header>
                <div class="notes-templates" role="group" aria-label="选择随记模板">
                    <button type="button" data-template="blank" aria-pressed="true">${icon('note')}空白</button>
                    <button type="button" data-template="todo" aria-pressed="false">${icon('checklist')}待办清单</button>
                    <button type="button" data-template="daily" aria-pressed="false">${icon('daily')}每日复盘</button>
                    <button type="button" data-template="meeting" aria-pressed="false">${icon('meeting')}会议记录</button>
                    <button type="button" data-template="idea" aria-pressed="false">${icon('bulb')}灵感</button>
                </div>
                <div id="notesComposePaper" class="notes-compose-paper" data-color="yellow">
                    <label class="notes-sr-only" for="notesComposeTitle">随记标题</label>
                    <input id="notesComposeTitle" type="text" placeholder="给它一个标题" maxlength="160" autocomplete="off">
                    <div id="notesEditorToolbar" class="notes-editor-toolbar" role="toolbar" aria-label="Markdown 格式工具栏">
                        <button type="button" data-editor-format="bold" title="粗体 · Ctrl+B" aria-label="粗体"><b>B</b></button>
                        <button type="button" data-editor-format="italic" title="斜体 · Ctrl+I" aria-label="斜体"><i>I</i></button>
                        <button type="button" data-editor-format="strike" title="删除线" aria-label="删除线"><s>S</s></button>
                        <button type="button" data-editor-format="heading" title="标题" aria-label="标题"><span>H</span></button>
                        <span class="notes-toolbar-sep" aria-hidden="true"></span>
                        <button type="button" data-editor-format="list" title="项目列表" aria-label="项目列表">${icon('list')}</button>
                        <button id="notesChecklist" type="button" data-editor-format="checklist" title="待办清单" aria-label="插入待办清单">${icon('checklist')}</button>
                        <button type="button" data-editor-format="quote" title="引用" aria-label="引用">${icon('quote')}</button>
                        <button type="button" data-editor-format="code" title="行内代码" aria-label="行内代码">${icon('code')}</button>
                        <button type="button" data-editor-format="codeblock" title="代码块" aria-label="代码块">${icon('codeblock')}</button>
                        <button id="notesEditorInsertDate" type="button" title="插入当前日期" aria-label="插入当前日期">${icon('calendar')}</button>
                    </div>
                    <div id="notesEditorFind" class="notes-editor-find" hidden>
                        <input id="notesEditorFindInput" type="search" placeholder="在正文内查找…" aria-label="查找正文文字" autocomplete="off" spellcheck="false">
                        <span id="notesEditorFindCount" role="status">0/0</span>
                        <button id="notesEditorFindPrev" type="button" aria-label="上一个匹配" title="上一个 · Shift+Enter">↑</button>
                        <button id="notesEditorFindNext" type="button" aria-label="下一个匹配" title="下一个 · Enter">↓</button>
                        <button id="notesEditorFindClose" type="button" aria-label="关闭查找">×</button>
                    </div>
                    <label class="notes-sr-only" for="notesComposeContent">随记内容</label>
                    <textarea id="notesComposeContent" placeholder="从一句话开始…&#10;&#10;用 #标签 为想法分类，支持 Markdown、Tab 缩进与回车续行清单。" maxlength="100000" spellcheck="false"></textarea>
                    <article id="notesPreviewBody" class="notes-markdown" hidden></article>
                    <div class="notes-compose-status-bar">
                        <span id="notesComposeProgress" class="notes-compose-progress" hidden></span>
                        <span id="notesComposeCount" class="notes-compose-count">0 / 100000</span>
                    </div>
                </div>
                <div class="notes-compose-category-row">
                    <span class="notes-field-label">${icon('flag')}分类</span>
                    <div id="notesComposeCategories" class="notes-cat-picker" role="group" aria-label="随记分类"></div>
                </div>
                <label class="notes-manual-tags">${icon('tag')}<input id="notesComposeTags" type="text" aria-label="独立标签" placeholder="添加标签，用空格分隔，也可以在正文写 #标签" autocomplete="off"></label>
                <div id="notesTagSuggestions" class="notes-tag-suggestions" aria-label="已有标签快速添加" hidden></div>
                <div class="notes-compose-options">
                    <div id="notesComposeColors" class="notes-compose-colors" role="group" aria-label="纸张颜色">${Object.entries(colorNames).map(([color, label]) => `<button type="button" data-compose-color="${color}" data-color="${color}" aria-label="${label}" title="${label}" aria-pressed="${color === 'yellow'}"><span>${icon('check')}</span></button>`).join('')}</div>
                    <label class="notes-compose-pin"><input id="notesComposePin" type="checkbox">${icon('pin')}置顶小窗</label>
                </div>
                <p id="notesComposeNotice" class="notes-compose-notice" role="status" aria-live="polite" hidden></p>
                <footer class="notes-dialog-footer">
                    <label class="notes-compose-open"><input id="notesComposeOpen" type="checkbox"><span>创建后在桌面打开</span></label>
                    <span id="notesEditHint" hidden>Ctrl + Enter 保存</span>
                    <button type="button" id="notesSaveCopy" class="notes-button" hidden>另存为新随记</button>
                    <button id="notesComposeSubmit" class="notes-button notes-button--primary" type="submit">保存随记${icon('check')}</button>
                </footer>
            </form>
        </dialog>
        <dialog id="notesSettings" class="notes-dialog notes-settings" aria-labelledby="notesSettingsHeading">
            <header class="notes-dialog-header">
                <div><h3 id="notesSettingsHeading">随记设置与分类</h3></div>
                <button class="notes-icon-button" type="button" data-close-dialog="notesSettings" aria-label="关闭随记设置">${icon('close')}</button>
            </header>
            <div class="notes-settings-body">
                <section class="notes-settings-group" aria-label="分类管理">
                    <div class="notes-settings-group-head">
                        <h4>随记分类</h4>
                        <button id="notesResetCategories" class="notes-link-button" type="button">恢复默认</button>
                    </div>
                    <p class="notes-settings-desc">用分类区分轻重缓急（如「加急」「待做」「日常」「灵感」），卡片会以醒目标记呈现。</p>
                    <div id="notesCategoryManager" class="notes-cat-manager"></div>
                    <form id="notesAddCategoryForm" class="notes-add-category">
                        <input id="notesNewCategoryName" type="text" maxlength="24" placeholder="新增分类名称（如：等待回复）" aria-label="新分类名称" autocomplete="off">
                        <div id="notesNewCategoryTones" class="notes-tone-picker" role="group" aria-label="选择分类色调">
                            ${CATEGORY_TONES.map((tone, idx) => `<button type="button" data-new-tone="${tone}" data-tone="${tone}" aria-label="${CATEGORY_TONE_LABELS[tone]}" title="${CATEGORY_TONE_LABELS[tone]}" aria-pressed="${idx === 0}"><span></span></button>`).join('')}
                        </div>
                        <button type="submit" class="notes-button notes-button--primary">添加</button>
                    </form>
                </section>
                <section class="notes-settings-group" aria-label="记录与交互偏好">
                    <h4>记录与交互偏好</h4>
                    <label class="notes-setting-toggle">
                        <div><strong>顶部内联速记框</strong><small>打开随记即可直接输入，按 Ctrl+Enter 秒存</small></div>
                        <input id="notesPrefQuickBar" type="checkbox">
                    </label>
                    <label class="notes-setting-toggle">
                        <div><strong>库内编辑自动保存</strong><small>修改已有随记时自动静默保存，关闭无需反复确认</small></div>
                        <input id="notesPrefAutoSave" type="checkbox">
                    </label>
                    <label class="notes-setting-row">
                        <div><strong>点击卡片主体时</strong><small>决定单击卡片内容的默认动作</small></div>
                        <select id="notesPrefCardClick" aria-label="点击卡片主体行为">
                            <option value="edit">库内阅读与编辑</option>
                            <option value="open">直接打开桌面小窗</option>
                        </select>
                    </label>
                    <label class="notes-setting-row">
                        <div><strong>新建默认分类</strong><small>速记框与新建弹窗的初始分类</small></div>
                        <select id="notesPrefDefaultCategory" aria-label="新建默认分类"></select>
                    </label>
                    <div class="notes-setting-row">
                        <div><strong>新建默认纸张颜色</strong><small>应用于新建随记和顶部速记框</small></div>
                        <div id="notesPrefDefaultColors" class="notes-compose-colors" role="group" aria-label="默认纸张颜色">${Object.entries(colorNames).map(([color, label]) => `<button type="button" data-pref-color="${color}" data-color="${color}" aria-label="${label}" title="${label}" aria-pressed="false"><span>${icon('check')}</span></button>`).join('')}</div>
                    </div>
                </section>
            </div>
            <footer class="notes-dialog-footer">
                <span class="notes-settings-foot-note">偏好与视图/排序会自动记住在本机</span>
                <button type="button" class="notes-button notes-button--primary" data-close-dialog="notesSettings">完成</button>
            </footer>
        </dialog>
        <dialog id="notesHelp" class="notes-dialog notes-help" aria-labelledby="notesHelpHeading"><header class="notes-dialog-header"><div><h3 id="notesHelpHeading">随记使用帮助</h3></div><button class="notes-icon-button" type="button" data-close-dialog="notesHelp" aria-label="关闭使用帮助">${icon('close')}</button></header><div class="notes-help-body"><div class="notes-help-feature"><span>${icon('edit')}</span><div><strong>打开即写，随手入库</strong><p>在顶部速记框直接输入想法并按 Ctrl+Enter 即可保存；点击卡片即可在库内阅读与自动保存编辑，点「贴到桌面」可在桌面小窗独立置顶编辑。</p></div></div><div class="notes-help-feature"><span>${icon('flag')}</span><div><strong>分类、颜色与标签多层整理</strong><p>支持「加急」「待做」「日常」「灵感」及自定义分类，并可在顶部「页面设置」中随时管理分类与界面偏好。时间线按天分组，日历可快速回看某一天。</p></div></div><div class="notes-help-feature"><span>${icon('restore')}</span><div><strong>本地安心保存，不丢草稿</strong><p>主库与桌面小窗均支持自动保存与草稿恢复，支持完整 Markdown 格式工具栏、回车续行清单、正文查找和代码块一键复制。</p></div></div><div class="notes-shortcuts"><div><span>新建随记</span><kbd>Ctrl N</kbd></div><div><span>搜索随记 / 正文查找（编辑中）</span><kbd>Ctrl F</kbd></div><div><span>切换 Markdown 预览（编辑中）</span><kbd>Ctrl Shift P</kbd></div><div><span>粗体 / 斜体（编辑中）</span><kbd>Ctrl B / I</kbd></div><div><span>保存随记 / 速记提交</span><kbd>Ctrl Enter</kbd></div><div><span>关闭弹层 / 取消选择</span><kbd>Esc</kbd></div></div></div></dialog>
        <dialog id="notesConfirm" class="notes-dialog notes-confirm" aria-labelledby="notesConfirmTitle"><div class="notes-confirm-mark">${icon('trash')}</div><h3 id="notesConfirmTitle">确认操作</h3><p id="notesConfirmMessage"></p><div class="notes-confirm-actions"><button id="notesConfirmCancel" class="notes-button" type="button">取消</button><button id="notesConfirmAccept" class="notes-button notes-button--danger" type="button">确认</button></div></dialog>
    </div>`;
}
