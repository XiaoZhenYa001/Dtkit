"""Browser behavior with a deterministic IPC mock; native windows are tested separately."""

import functools
import http.server
import tempfile
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
NOTE_ID = "11111111-1111-4111-8111-111111111111"
SECOND_ID = "22222222-2222-4222-8222-222222222222"
SCREENSHOTS = Path(tempfile.gettempdir())
MOCK = r"""
window.__noteCalls = [];
window.__noteItems = [];
window.__noteListeners = {};
window.__noteFailure = {};
window.__holdNoteSaves = false;
window.__pendingNoteSaves = [];
window.__nextNoteNumber = 1;
window.__notesEmit = (id) => {
    for (const callback of window.__noteListeners['sticky-notes-changed'] || []) {
        callback({payload:{id}});
    }
};
window.__notesSet = (items) => {
    window.__noteItems = structuredClone(items);
    window.__notesEmit(items[0]?.id || '');
};
window.__notesUpdate = (id, changes) => {
    window.__noteItems = window.__noteItems.map(note => note.id === id ? {...note,...changes} : note);
    window.__notesEmit(id);
};
window.__note = (overrides = {}) => ({
    id:'11111111-1111-4111-8111-111111111111', title:'购物清单', content:'牛奶\n苹果',
    color:'yellow', pinned:true, createdAt:Date.now(), updatedAt:Date.now(),
    revision:1, trashedAt:null, opened:false, ...overrides
});
window.__commitNoteSave = (draft) => {
    if (window.__noteFailure.save_sticky_note) throw window.__noteFailure.save_sticky_note;
    const current = window.__noteItems.find(note => note.id === draft.id);
    if (!current) throw '便签不存在';
    if (current.revision !== draft.revision) throw '便签已在其他位置修改，请重新加载';
    const saved = {...current,...draft,revision:current.revision + 1,updatedAt:Date.now()};
    window.__notesUpdate(draft.id,saved);
    return structuredClone(saved);
};
window.__releaseNoteSave = () => {
    const pending = window.__pendingNoteSaves.shift();
    if (!pending) throw new Error('No pending save');
    try { pending.resolve(window.__commitNoteSave(pending.draft)); }
    catch (error) { pending.reject(error); }
};
window.__requestNoteClose = () => {
    for (const callback of window.__noteListeners['sticky-note-close-request'] || []) {
        callback({payload:null});
    }
};
window.__TAURI__ = {
    core:{invoke:async (command,args = {}) => {
        window.__noteCalls.push({command,args:structuredClone(args)});
        if (window.__noteFailure[command]) throw window.__noteFailure[command];
        if (command === 'list_sticky_notes') return structuredClone(window.__noteItems);
        if (command === 'update_library_sticky_note') {
            const note = window.__noteItems.find(item => item.id === args.draft.id);
            if (note?.opened || note?.trashedAt) throw '请先关闭小窗';
            return window.__commitNoteSave(args.draft);
        }
        if (command === 'set_sticky_note_organization') {
            const action = args.action;
            window.__notesUpdate(args.id, ['pin','unpin'].includes(action)
                ? {libraryPinned:action === 'pin'} : {archived:action === 'archive'});
            return null;
        }
        if (command === 'set_sticky_note_completed') {
            window.__notesUpdate(args.id,{completed:args.completed});
            return null;
        }
        if (command === 'set_sticky_note_category') {
            window.__notesUpdate(args.id,{category:args.category || ''});
            return null;
        }
        if (command === 'create_sibling_sticky_note') {
            const serial = String(window.__nextNoteNumber++).padStart(12,'0');
            const note = window.__note({id:`cccccccc-cccc-4ccc-8ccc-${serial}`,title:'',content:'',opened:true,...args.seed});
            window.__noteItems.push(note);
            window.__notesEmit(note.id);
            return structuredClone(note);
        }
        if (command === 'get_sticky_note') {
            const note = window.__noteItems.find(item => item.id === args.id);
            if (!note) throw '便签不存在';
            return structuredClone(note);
        }
        if (command === 'create_sticky_note') {
            const serial = String(window.__nextNoteNumber++).padStart(12,'0');
            const note = window.__note({id:`aaaaaaaa-aaaa-4aaa-8aaa-${serial}`,title:'',content:'',...args.seed});
            window.__noteItems.push(note);
            window.__notesEmit(note.id);
            return structuredClone(note);
        }
        if (command === 'import_sticky_notes') {
            const imported = args.notes.map(seed => {
                const serial = String(window.__nextNoteNumber++).padStart(12,'0');
                return window.__note({...seed,id:`bbbbbbbb-bbbb-4bbb-8bbb-${serial}`});
            });
            window.__noteItems.push(...imported); window.__notesEmit('');
            return structuredClone(imported);
        }
        if (command === 'set_sticky_note_collapsed') return args.collapsed;
        if (command === 'set_sticky_notes_visible') return window.__noteItems.filter(note => note.opened).length;
        if (command === 'open_sticky_note') {
            window.__notesUpdate(args.id,{opened:true});
            return null;
        }
        if (command === 'close_sticky_note') {
            window.__notesUpdate(args.id,{opened:false});
            return null;
        }
        if (command === 'save_sticky_note') {
            const draft = structuredClone(args.draft);
            if (window.__holdNoteSaves) return new Promise((resolve,reject) => {
                window.__pendingNoteSaves.push({draft,resolve,reject});
            });
            return window.__commitNoteSave(draft);
        }
        if (command === 'trash_sticky_note') {
            const note = window.__noteItems.find(item => item.id === args.id);
            if (note?.opened) throw '请先关闭便签窗口';
            window.__notesUpdate(args.id,{trashedAt:Date.now()});
            return null;
        }
        if (command === 'restore_sticky_note') {
            window.__notesUpdate(args.id,{trashedAt:null});
            return null;
        }
        if (command === 'delete_sticky_note') {
            const note = window.__noteItems.find(item => item.id === args.id);
            if (!note?.trashedAt) throw '请先移入回收站';
            window.__noteItems = window.__noteItems.filter(item => item.id !== args.id);
            window.__notesEmit(args.id);
            return null;
        }
        if (['get_tool_module_settings','get_shortcut_bindings','take_missed_alarm_triggers'].includes(command)) return [];
        if (command === 'get_resource_policy') return {minimizeMode:'efficient'};
        return null;
    }},
    event:{listen:async (name,callback) => {
        (window.__noteListeners[name] ||= new Set()).add(callback);
        return () => window.__noteListeners[name].delete(callback);
    }},
    window:{getCurrentWindow:() => ({startDragging:async () => {}})}
};
"""


def tool_view(page):
    """Tools in the main app live in an isolated page; quick/editor entries are direct."""
    if page.locator("#toolLibraryView").count():
        return page.frame_locator("iframe.tool-page-frame:not([hidden])")
    return page


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def call_count(page, command):
    return page.evaluate("command => window.__noteCalls.filter(call => call.command === command).length", command)


def wait_for_calls(page, command, count):
    page.wait_for_function(
        "({command,count}) => window.__noteCalls.filter(call => call.command === command).length === count",
        arg={"command": command, "count": count},
    )


def note_card(page, note_id):
    return tool_view(page).locator(f'.notes-card[data-note-id="{note_id}"]')


def open_editor(browser, base_url, errors, *, width=340, height=390):
    page = browser.new_page(viewport={"width": width, "height": height})
    page.add_init_script(MOCK + "\nwindow.__noteItems = [window.__note({opened:true})];")
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(f"{base_url}/sticky-note.html?id={NOTE_ID}", wait_until="networkidle")
    expect(tool_view(page).locator("#noteTitle")).to_have_value("购物清单")
    expect(tool_view(page).locator("#noteContent")).to_have_value("牛奶\n苹果")
    expect(tool_view(page).locator("#noteSaveStatus")).to_have_attribute("data-state", "saved")
    return page


def test_main_panel(browser, base_url, errors):
    page = browser.new_page(viewport={"width": 1180, "height": 920})
    page.add_init_script(MOCK)
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(base_url, wait_until="networkidle")
    page.locator('[data-tool-id="sticky-notes"] .tool-card__title').click()
    expect(tool_view(page).locator(".notes-shell")).to_be_visible()
    expect(tool_view(page).locator(".notes-card")).to_have_count(0)
    expect(tool_view(page).locator("#notesCreate")).to_be_enabled()

    # Creation is persisted before opening its editor, and an open note cannot be archived.
    tool_view(page).locator("#notesQuickCreate").click()
    expect(tool_view(page).locator(".notes-card")).to_have_count(1)
    wait_for_calls(page, "open_sticky_note", 1)
    commands = page.evaluate("window.__noteCalls.map(call => call.command)")
    assert commands.index("create_sticky_note") < commands.index("open_sticky_note")
    expect(tool_view(page).locator('[data-note-action="trash"]')).to_be_disabled()
    assert page.evaluate("window.__noteItems[0].title === '' && window.__noteItems[0].content === ''")

    page.evaluate(r"""window.__notesSet([
        window.__note({title:'工作 <img src=x onerror=alert(1)>',content:'明天的设计评审'}),
        window.__note({id:'22222222-2222-4222-8222-222222222222',title:'周末',content:'购物牛奶',color:'green'})
    ])""")
    expect(tool_view(page).locator(".notes-card")).to_have_count(2)
    expect(note_card(page, NOTE_ID)).to_contain_text("工作 <img src=x onerror=alert(1)>")
    assert tool_view(page).locator(".notes-card img").count() == 0
    assert tool_view(page).locator(".notes-card input, .notes-card textarea, .notes-card [contenteditable=true]").count() == 0
    tool_view(page).locator("#notesSearch").fill("设计评审")
    expect(tool_view(page).locator(".notes-card")).to_have_count(1)
    expect(note_card(page, NOTE_ID)).to_be_visible()
    tool_view(page).locator("#notesSearch").fill("周末")
    expect(note_card(page, SECOND_ID)).to_be_visible()
    tool_view(page).locator("#notesSearch").fill("不存在的文字")
    expect(tool_view(page).locator(".notes-card")).to_have_count(0)
    tool_view(page).locator("#notesSearch").fill("")
    expect(tool_view(page).locator(".notes-card")).to_have_count(2)

    # Open errors are visible and do not lose the persisted note.
    page.evaluate("window.__noteFailure.open_sticky_note = '创建便签窗口失败'")
    note_card(page, NOTE_ID).locator('.notes-card__actions > [data-note-action="open"]').click()
    expect(tool_view(page).locator("#notesNotice")).to_contain_text("创建便签窗口失败")
    expect(note_card(page, NOTE_ID)).to_be_visible()
    page.evaluate("delete window.__noteFailure.open_sticky_note")
    # Default card body click opens in-library editor without spawning desktop window.
    note_card(page, NOTE_ID).locator('.notes-card__content').click()
    expect(tool_view(page).locator('#notesComposer')).to_be_visible()
    tool_view(page).locator('#notesComposeCancel').click()
    expect(tool_view(page).locator('#notesComposer')).not_to_be_visible()

    note_card(page, NOTE_ID).locator('summary').click()
    note_card(page, NOTE_ID).locator('[data-note-action="trash"]').click()
    expect(tool_view(page).locator(".notes-card")).to_have_count(1)
    tool_view(page).locator("#notesTrashTab").click()
    expect(note_card(page, NOTE_ID)).to_be_visible()
    note_card(page, NOTE_ID).locator('[data-note-action="restore"]').click()
    expect(tool_view(page).locator(".notes-card")).to_have_count(0)
    tool_view(page).locator("#notesActiveTab").click()
    expect(tool_view(page).locator(".notes-card")).to_have_count(2)
    note_card(page, NOTE_ID).locator('summary').click()
    note_card(page, NOTE_ID).locator('[data-note-action="trash"]').click()
    tool_view(page).locator("#notesTrashTab").click()
    expect(note_card(page, NOTE_ID)).to_be_visible()
    note_card(page, NOTE_ID).locator('summary').click()
    note_card(page, NOTE_ID).locator('[data-note-action="delete"]').click()
    expect(tool_view(page).locator('#notesConfirm')).to_be_visible()
    tool_view(page).locator('#notesConfirmCancel').click()
    expect(tool_view(page).locator('#notesConfirm')).not_to_be_visible()
    expect(note_card(page, NOTE_ID)).to_be_visible()
    assert call_count(page, "delete_sticky_note") == 0
    note_card(page, NOTE_ID).locator('summary').click()
    note_card(page, NOTE_ID).locator('[data-note-action="delete"]').click()
    tool_view(page).locator('#notesConfirmAccept').click()
    expect(tool_view(page).locator(".notes-card")).to_have_count(0)
    wait_for_calls(page, "delete_sticky_note", 1)
    tool_view(page).locator("#notesActiveTab").click()

    # Closing a page releases subscriptions; reopening refreshes persisted records.
    # Ordinary navigation keeps a suspended history page available to return to.
    notes_tab = page.locator('.tab--active').get_attribute('data-tab-id')
    page.locator('#addTabBtn').click()
    page.locator(f'.tab[data-tab-id="{notes_tab}"] .tab__close').click()
    page.wait_for_function("(window.__noteListeners['sticky-notes-changed']?.size || 0) === 0")
    page.locator('[data-tool-id="sticky-notes"] .tool-card__title').click()
    expect(tool_view(page).locator(".notes-card")).to_have_count(1)
    assert page.evaluate("window.__noteListeners['sticky-notes-changed'].size") == 1
    page.screenshot(path=str(SCREENSHOTS / "dtkit-sticky-notes-page.png"), full_page=True)
    page.set_viewport_size({"width": 700, "height": 850})
    assert tool_view(page).locator(".notes-shell").evaluate("element => element.scrollWidth <= element.clientWidth + 1")
    page.screenshot(path=str(SCREENSHOTS / "dtkit-sticky-notes-narrow.png"), full_page=True)

    preview = browser.new_page(viewport={"width": 1000, "height": 800})
    preview.goto(base_url, wait_until="networkidle")
    preview.locator('[data-tool-id="sticky-notes"] .tool-card__title').click()
    expect(tool_view(preview).locator("#notesCreate")).to_be_disabled()
    expect(tool_view(preview).locator("#notesNotice")).to_contain_text("桌面版")
    preview.close()
    page.close()


def test_editor(browser, base_url, errors):
    page = open_editor(browser, base_url, errors)
    tool_view(page).locator("#noteTitle").fill("工作 <img src=x onerror=alert(1)>")
    tool_view(page).locator("#noteContent").fill("第一行\n第二行 <script>alert(1)</script>")
    expect(tool_view(page).locator("#noteSaveStatus")).to_have_attribute("data-state", "saved")
    page.wait_for_function("window.__noteItems[0].content.includes('第二行')")
    assert tool_view(page).locator("img").count() == 0
    tool_view(page).locator('#noteAppearance').click()
    tool_view(page).locator('[data-note-color="blue"]').click()
    tool_view(page).locator("#notePin").click()
    expect(tool_view(page).locator("#notePin")).to_have_attribute("aria-pressed", "false")
    page.wait_for_function("window.__noteItems[0].color === 'blue' && !window.__noteItems[0].pinned")
    tool_view(page).locator("#noteCategory").select_option("加急")
    page.wait_for_function("window.__noteItems[0].category === '加急'")
    tool_view(page).locator("#noteTagInput").fill("日常")
    tool_view(page).locator("#noteTagInput").press("Enter")
    expect(tool_view(page).locator("#noteTagsList")).to_contain_text("#日常")
    page.wait_for_function("Array.isArray(window.__noteItems[0].tags) && window.__noteItems[0].tags.includes('日常')")
    tool_view(page).locator("#noteContent").press("Control+n")
    wait_for_calls(page, "create_sibling_sticky_note", 1)
    expect(tool_view(page).locator("#noteSaveStatus")).to_have_attribute("data-state", "saved")

    # Delayed acknowledgments must not overwrite edits made while a save was in flight.
    page.evaluate("window.__holdNoteSaves = true")
    tool_view(page).locator("#noteTitle").fill("首次保存中")
    page.wait_for_function("window.__pendingNoteSaves.length === 1")
    first_revision = page.evaluate("window.__pendingNoteSaves[0].draft.revision")
    tool_view(page).locator("#noteContent").fill("保存过程中继续输入，不能丢失")
    page.evaluate("window.__releaseNoteSave()")
    page.wait_for_function("window.__pendingNoteSaves.length === 1")
    assert page.evaluate("window.__pendingNoteSaves[0].draft.revision") == first_revision + 1
    assert page.evaluate("window.__pendingNoteSaves[0].draft.content") == "保存过程中继续输入，不能丢失"
    page.evaluate("window.__releaseNoteSave()")
    expect(tool_view(page).locator("#noteSaveStatus")).to_have_attribute("data-state", "saved")
    expect(tool_view(page).locator("#noteContent")).to_have_value("保存过程中继续输入，不能丢失")
    assert page.evaluate("window.__noteItems[0].content") == "保存过程中继续输入，不能丢失"
    page.evaluate("window.__holdNoteSaves = false")
    page.screenshot(path=str(SCREENSHOTS / "dtkit-sticky-note-editor.png"), full_page=True)
    page.set_viewport_size({"width": 260, "height": 240})
    assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1")
    assert tool_view(page).locator("#noteContent").bounding_box()["height"] > 30
    page.close()


def test_close_safety(browser, base_url, errors):
    page = open_editor(browser, base_url, errors)
    page.evaluate("window.__holdNoteSaves = true")
    tool_view(page).locator("#noteContent").fill("关闭之前必须确认这段内容已保存")
    tool_view(page).locator("#noteClose").click()
    page.wait_for_function("window.__pendingNoteSaves.length === 1")
    assert call_count(page, "close_sticky_note") == 0
    page.evaluate("window.__releaseNoteSave()")
    wait_for_calls(page, "close_sticky_note", 1)
    assert page.evaluate("window.__noteItems[0].content") == "关闭之前必须确认这段内容已保存"
    page.close()

    # Native close requests use the same save barrier; failure keeps the draft editable.
    page = open_editor(browser, base_url, errors)
    page.evaluate("window.__noteFailure.save_sticky_note = '磁盘暂时不可写'")
    tool_view(page).locator("#noteContent").fill("保存失败时保留的草稿")
    page.evaluate("window.__requestNoteClose()")
    expect(tool_view(page).locator("#noteSaveStatus")).to_have_attribute("data-state", "error")
    expect(tool_view(page).locator("#noteRetry")).to_be_visible()
    expect(tool_view(page).locator("#noteContent")).to_have_value("保存失败时保留的草稿")
    expect(tool_view(page).locator("#noteContent")).to_be_editable()
    assert call_count(page, "close_sticky_note") == 0
    page.evaluate("delete window.__noteFailure.save_sticky_note")
    tool_view(page).locator("#noteRetry").click()
    expect(tool_view(page).locator("#noteSaveStatus")).to_have_attribute("data-state", "saved")
    assert page.evaluate("window.__noteItems[0].content") == "保存失败时保留的草稿"
    tool_view(page).locator("#noteClose").click()
    wait_for_calls(page, "close_sticky_note", 1)
    page.close()


handler = functools.partial(QuietHandler, directory=str(ROOT / "dist"))
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
try:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        try:
            page_errors = []
            url = f"http://127.0.0.1:{server.server_port}"
            test_main_panel(browser, url, page_errors)
            test_editor(browser, url, page_errors)
            test_close_safety(browser, url, page_errors)
            assert page_errors == [], page_errors
            print("PASS: note creation/open/search, trash/restore/delete confirmation, escaped text, listener cleanup, browser fallback, autosave/pin/color, save race, close barrier, error recovery, narrow layout")
        finally:
            browser.close()
finally:
    server.shutdown()
    server.server_close()
