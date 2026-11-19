export function template() { return `<div class="memo-app">
<svg aria-hidden="true" hidden><defs>
<symbol id="i-leaf" viewBox="0 0 24 24"><path d="M20 4C8 2 3 8 5 15c4 7 14 5 15-11Z"/><path d="M4 21 16 9M10 15v-4m4 0h4"/></symbol>
<symbol id="i-search" viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/></symbol>
<symbol id="i-grid" viewBox="0 0 24 24"><rect x="4" y="4" width="6" height="6" rx="1.5"/><rect x="14" y="4" width="6" height="6" rx="1.5"/><rect x="4" y="14" width="6" height="6" rx="1.5"/><rect x="14" y="14" width="6" height="6" rx="1.5"/></symbol>
<symbol id="i-pin" viewBox="0 0 24 24"><path d="m15 3 6 6-4 1-4 5-4-4 5-4 1-4ZM9 15l-6 6"/></symbol>
<symbol id="i-archive" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v12h14V8M10 12h4"/></symbol>
<symbol id="i-trash" viewBox="0 0 24 24"><path d="M4 6h16M9 6V3h6v3M6 6l1 14h10l1-14M10 10v6M14 10v6"/></symbol>
<symbol id="i-edit" viewBox="0 0 24 24"><path d="m15 4 5 5M4 20l5-1L20 8a2 2 0 0 0-4-4L5 15l-1 5Z"/></symbol>
<symbol id="i-moon" viewBox="0 0 24 24"><path d="M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z"/></symbol>
<symbol id="i-sun" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></symbol>
<symbol id="i-focus" viewBox="0 0 24 24"><path d="M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5"/></symbol>
<symbol id="i-download" viewBox="0 0 24 24"><path d="M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5"/></symbol>
<symbol id="i-check" viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"/></symbol>
<symbol id="i-send" viewBox="0 0 24 24"><path d="m3 11 18-8-8 18-2-8-8-2Zm8 2L21 3"/></symbol>
<symbol id="i-list" viewBox="0 0 24 24"><rect x="3" y="4" width="4" height="4" rx="1"/><rect x="3" y="15" width="4" height="4" rx="1"/><path d="M11 6h10M11 17h10"/></symbol>
<symbol id="i-lock" viewBox="0 0 24 24"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/></symbol>
<symbol id="i-calendar" viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 11h18"/></symbol>
<symbol id="i-close" viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18"/></symbol>
<symbol id="i-restore" viewBox="0 0 24 24"><path d="M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v5l3 2"/></symbol>
<symbol id="i-eye" viewBox="0 0 24 24"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></symbol>
</defs></svg>
<header class="topbar">
 <div class="brand"><div class="brand-mark"><svg><use href="#i-leaf"/></svg></div><div><strong>随记</strong><span>A LITTLE SPACE FOR YOUR MIND</span></div></div>
 <label class="search"><svg><use href="#i-search"/></svg><input id="searchInput" type="search" placeholder="搜索内容、标题或标签" aria-label="搜索备忘录"><kbd>Ctrl K</kbd></label>
 <div class="header-actions"><button class="text-button export-header" id="exportAll" aria-label="导出当前筛选的 Markdown" title="导出当前筛选的 Markdown"><svg><use href="#i-download"/></svg><span>导出</span></button><button class="icon-button" id="focusButton" title="专注记录" aria-label="专注记录" aria-pressed="false"><svg><use href="#i-focus"/></svg></button></div>
</header>
<div class="workspace" id="workspace"><div class="layout">
 <aside class="sidebar"><p class="sidebar-label">我的记录</p><nav id="filters" aria-label="记录筛选"></nav><div class="tag-section"><p class="sidebar-label">随心分类</p><div class="tag-nav" id="tagNav"></div></div><div class="local-note"><svg><use href="#i-lock"/></svg>记录保存在本机<br><span id="saveStatus" role="status" aria-live="polite">正在读取本机记录…</span></div></aside>
 <main class="main-column"><div class="section-heading"><div><div class="eyebrow">CAPTURE THE LITTLE THINGS</div><h1 id="viewTitle">一些想法，一点日常。</h1><p id="viewDescription">不必想好再动笔，先把此刻留下。</p></div><span class="heading-badge" id="headingCount"></span></div>
 <section class="composer" id="composer" aria-label="记录一条随记"><div class="composer-intro"><span class="avatar">我</span><span>此刻的你，有什么想记下？</span></div><div class="compose-disclosure" id="composeDisclosure"><input class="compose-title" id="composeTitle" placeholder="给这条随记一个标题（可选）" aria-label="新随记标题" maxlength="160"></div><textarea id="composeBody" aria-label="新随记内容" placeholder="一个想法、一句摘录，或今天要做的小事…" maxlength="100000"></textarea><div class="composer-bottom"><div class="composer-tools"><button class="icon-button" id="insertChecklist" title="插入待办清单" aria-label="插入待办清单"><svg><use href="#i-list"/></svg></button><input class="composer-tag-input" id="composeTags" placeholder="添加标签，用空格分隔" aria-label="新随记标签"></div><button class="publish" id="publishButton" disabled>记下来 <svg><use href="#i-send"/></svg><kbd>Ctrl ↵</kbd></button></div></section>
 <div class="compose-hint"><button type="button" id="recoverDraft" hidden>恢复之前的草稿</button><span id="draftStatus">支持 Markdown 与待办清单</span><span id="draftLength">0 字</span></div>
 <div class="compact-date"><label for="compactDate">按日期查找</label><input type="date" id="compactDate" aria-label="按日期筛选随记"><button type="button" id="clearDate" aria-label="清除日期筛选" hidden>清除</button></div>
 <div class="feed-toolbar"><strong id="feedLabel">最近的随记</strong><span class="line"></span><button class="clear-filters" id="clearFilters" hidden>清除筛选</button><span id="feedCount"></span></div><div class="feed" id="feed"></div>
 </main>
 <aside class="aside"><section class="date-card"><div class="date-top"><button type="button" class="icon-button" id="previousMonth" aria-label="上个月">‹</button><span id="calendarMonth"></span><button type="button" class="icon-button" id="nextMonth" aria-label="下个月">›</button></div><div class="date-number" id="calendarDate"></div><p class="date-desc" id="calendarWeekday"></p><div class="weekdays"><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span></div><div class="calendar" id="calendar"></div></section><p class="aside-caption">点选日期，找回那天留下的想法。<br>有圆点的日子，藏着你的记录。</p><section class="activity"><div class="activity-heading"><span>最近七天</span><strong id="weekCount"></strong></div><div class="activity-bars" id="activityBars"></div><p class="activity-note">值得留下的，你说了算。</p></section></aside>
</div></div>
<div class="toast" id="toast" role="status" aria-live="polite"><span id="toastMessage"></span><button id="toastClose" aria-label="关闭提示"><svg><use href="#i-close"/></svg></button></div>
<dialog id="editDialog" aria-label="编辑随记"><div class="dialog-panel"><div class="editor-top"><small id="editorStatus">编辑完成后保存</small><div class="memo-editor-actions"><button class="icon-button preview-button" id="previewButton" aria-label="切换 Markdown 预览" title="切换 Markdown 预览" aria-pressed="false"><svg><use href="#i-eye"/></svg></button><button class="icon-button" id="exportNote" title="导出这条随记" aria-label="导出这条随记"><svg><use href="#i-download"/></svg></button><button class="icon-button" id="editorClose" title="关闭编辑" aria-label="关闭编辑"><svg><use href="#i-close"/></svg></button></div></div><input class="editor-title" id="editorTitle" placeholder="无标题的随记" aria-label="随记标题" maxlength="160"><textarea class="editor-body" id="editorBody" aria-label="随记内容" maxlength="100000"></textarea><div class="editor-preview memo-content" id="editorPreview" hidden></div><div class="editor-bottom"><input class="editor-tag-input" id="editorTags" aria-label="标签，用空格分隔" placeholder="标签，用空格分隔"><button class="text-button" id="recoverEdit" hidden>恢复之前的编辑</button><button class="done-button" id="saveAsNew" hidden>草稿另存为新随记</button><button class="done-button" id="editorDone">完成</button></div><p class="editor-hint">支持 # 标题、**粗体**、引用与 - [ ] 清单。点击完成保存。</p></div></dialog>
</div>`; }
