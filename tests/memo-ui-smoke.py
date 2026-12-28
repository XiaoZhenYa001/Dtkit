"""Exercise the packaged memo tool using an isolated, revision-checked IPC mock.

Run npm run build first; no native files or real notes are touched.
"""
import importlib.util
import os
import re
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

spec = importlib.util.spec_from_file_location("multi_page", Path(__file__).with_name("multi-page-ui-smoke.py"))
multi = importlib.util.module_from_spec(spec)
spec.loader.exec_module(multi)
ARTIFACTS = Path(__file__).resolve().parents[1] / ".tmp" / "memo-ui"


def assert_text_contrast(locator):
    colors = locator.evaluate("""node => {
      const backgrounds=[];
      for(let el=node; el; el=el.parentElement) backgrounds.push(getComputedStyle(el).backgroundColor);
      return {foreground:getComputedStyle(node).color, backgrounds};
    }""")
    def rgba(value):
        assert value.startswith('rgb'), value
        numbers = [float(x) for x in re.findall(r'[\d.]+', value)]
        assert len(numbers) in (3, 4), value
        return numbers[:3], numbers[3] if len(numbers) == 4 else 1
    # Composite transparent backgrounds over the opaque ancestors.
    background = [255.0, 255.0, 255.0]
    for value in reversed(colors['backgrounds']):
        rgb, alpha = rgba(value)
        background = [alpha * x + (1 - alpha) * y for x, y in zip(rgb, background)]
    foreground, alpha = rgba(colors['foreground'])
    foreground = [alpha * x + (1 - alpha) * y for x, y in zip(foreground, background)]
    def luminance(rgb):
        components = [value / 255 for value in rgb]
        linear = [value / 12.92 if value <= .04045 else ((value + .055) / 1.055) ** 2.4 for value in components]
        return .2126 * linear[0] + .7152 * linear[1] + .0722 * linear[2]
    low, high = sorted((luminance(background), luminance(foreground)))
    ratio = (high + .05) / (low + .05)
    assert ratio >= 4.5, (colors, background, ratio)

spec = importlib.util.spec_from_file_location("library", Path(__file__).with_name("sticky-notes-library-ui-smoke.py"))
library = importlib.util.module_from_spec(spec)
spec.loader.exec_module(library)

# Share the same simulated disk across two windows, using the sticky editor IPC fixture.
MOCK = library.MOCK + r"""
(() => {
    const key = '__memo_test_disk';
    Object.defineProperty(window, '__noteItems', {
        configurable: true,
        get() { return JSON.parse(localStorage.getItem(key) || '[]'); },
        set(notes) { localStorage.setItem(key, JSON.stringify(notes)); }
    });
    addEventListener('storage', event => { if (event.key === key) window.__notesEmit(''); });
    const base = window.__TAURI__.core.invoke;
    window.__TAURI__.core.invoke = async (command, args = {}) => {
        if (command !== 'create_sticky_note') return base(command, args);
        if (window.__memoDelay) await new Promise(resolve => {window.__memoResume = resolve;});
        const note = window.__note({id:crypto.randomUUID(),libraryPinned:false,...args.seed});
        window.__noteItems = [note, ...window.__noteItems];
        window.__notesEmit(note.id);
        return note;
    };
})();
"""


def open_tool(context, base, errors, instance, tool='memo'):
    page = context.new_page()
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(base + f'/quick.html?kind=tool&toolId={tool}&instanceId={instance}', wait_until='networkidle')
    expect(page.locator('#notesList')).to_have_attribute('data-layout', 'timeline' if tool == 'memo' else 'grid')
    return page


def test_workflows(context, base, errors):
    home = context.new_page()
    home.add_init_script("localStorage.setItem('dtkit_favorites', JSON.stringify(['memo','sticky-notes']))")
    home.goto(base, wait_until='networkidle')
    for name in ('便签','备忘录','随记'):
        home.locator('#searchInput').fill(name)
        expect(home.locator('[data-tool-id="sticky-notes"] .tool-card__title')).to_have_text('随记')
        expect(home.locator('[data-tool-id="memo"]')).to_have_count(0)
        expect(home.locator('[data-tool-id="sticky-notes"] .tool-card__favorite--active')).to_have_count(1)
    home.close()
    page = open_tool(context, base, errors, 'memo-test-a')
    feed = page.locator('#notesList')
    page.evaluate("""localStorage.setItem('dtkit.memo.compose.previous', JSON.stringify({
      title:'旧草稿', body:'需要记录的文字', tags:'历史', time:Date.now()}))""")
    page.locator('#notesCreate').click()
    page.locator('#notesRecover').click()
    page.locator('#notesConfirmAccept').click()
    expect(page.locator('#notesComposeContent')).to_have_value('需要记录的文字')
    expect(page.locator('#notesComposeTags')).to_have_value('历史')
    page.locator('#notesComposeTitle').fill('迭代计划')
    page.locator('#notesComposeTags').fill('工作 设计')
    page.locator('#notesComposeContent').fill('**本周**要做的事 #进度\n- [ ] 设计评审\n- [x] 同步记录\n<img src=x>')
    page.locator('#notesFocus').click()
    page.locator('#notesPreview').click()
    expect(page.locator('#notesPreviewBody strong')).to_have_text('本周')
    expect(page.locator('#notesPreviewBody img')).to_have_count(0)
    page.locator('#notesComposeSubmit').click()
    expect(feed).to_contain_text('迭代计划')
    assert page.evaluate("localStorage.getItem('dtkit.memo.compose.previous')") is None
    note_id = feed.locator('[data-note-id]').get_attribute('data-note-id')
    record = library.card(page, note_id)
    record.locator('[data-task-line="1"]').check()
    expect(record.locator('.notes-card__progress')).to_contain_text('2/2')
    page.locator('#notesSearch').fill('不存在的词')
    expect(record).to_have_count(0)
    page.locator('#notesSearch').fill('#工作 进度')
    expect(record).to_be_visible()
    page.locator('#notesSearch').fill('')
    page.locator('#notesDate').click()
    page.locator('[data-month="-1"]').click()
    page.locator('[data-month="1"]').click()
    page.locator('#notesDays button:has(i)').click()
    expect(page.locator('#notesClearDate')).to_be_visible()
    expect(record).to_be_visible()
    page.locator('#notesClearDate').click()
    library.menu_action(page, note_id, 'pin')
    expect(page.locator('#notesPinnedCount')).to_have_text('1')
    assert not page.evaluate('window.__noteItems[0].pinned')
    library.menu_action(page, note_id, 'archive')
    expect(record).to_have_count(0)
    page.locator('#notesArchiveTab').click()
    library.menu_action(page, note_id, 'unarchive')
    expect(record).to_have_count(0)
    page.locator('#notesActiveTab').click()
    library.menu_action(page, note_id, 'trash')
    page.locator('#notesTrashTab').click()
    record.locator('[data-note-action="restore"]').click()
    page.locator('#notesActiveTab').click()
    expect(record).to_be_visible()
    second = open_tool(context, base, errors, 'memo-test-b', 'sticky-notes')
    card = library.card(second, note_id)
    expect(card).to_contain_text('迭代计划')
    card.locator('.notes-card__actions > [data-note-action="open"]').click()
    expect(record).to_contain_text('桌面已打开')
    assert page.evaluate('window.__noteItems.length') == 1
    library.menu_action(page, note_id, 'close')
    # A stale edit can be saved as a new record without overwriting the other page.
    for p in (page, second):
        p.locator('.notes-card__actions > [data-note-action="edit"]').click()
    page.locator('#notesComposeContent').fill('窗口一的未保存内容')
    second.locator('#notesComposeContent').fill('窗口二的更新')
    second.locator('#notesComposeSubmit').click()
    expect(card).to_contain_text('窗口二的更新')
    page.locator('#notesComposeSubmit').click()
    expect(page.locator('#notesComposeNotice')).to_contain_text('其他位置')
    expect(page.locator('#notesComposeContent')).to_have_value('窗口一的未保存内容')
    page.locator('#notesSaveCopy').click()
    expect(feed).to_contain_text('窗口一的未保存内容')
    expect(feed).to_contain_text('窗口二的更新')
    record.locator('.notes-card__actions > [data-note-action="edit"]').click()
    page.evaluate("""() => { window.__setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function(k,v) { if(k.startsWith('dtkit.notes.draft.')) throw new Error('quota'); return window.__setItem.call(this,k,v); }; }""")
    page.locator('#notesComposeContent').fill('不能丢失的编辑')
    expect(page.locator('#notesComposeNotice')).to_contain_text('草稿暂存失败')
    expect(page.locator('#notesComposeContent')).to_have_value('不能丢失的编辑')
    page.evaluate('() => { Storage.prototype.setItem = window.__setItem; }')
    page.locator('#notesComposeCancel').click()
    page.locator('#notesConfirmAccept').click()
    page.evaluate('window.__memoDelay = true')
    page.locator('#notesCreate').click()
    page.locator('#notesComposeContent').fill('缓慢保存的记录')
    page.locator('#notesComposeSubmit').click()
    expect(page.locator('#notesComposeContent')).to_be_disabled()
    page.evaluate('window.__memoDelay = false; window.__memoResume()')
    expect(feed).to_contain_text('缓慢保存的记录')
    expect(second.locator('#notesList')).to_contain_text('缓慢保存的记录')
    page.locator('#notesPinnedTab').press('Enter')
    expect(page.locator('#notesPinnedTab')).to_be_focused()
    page.locator('#notesActiveTab').click()
    page.locator('#notesCreate').click()
    page.locator('#notesComposeContent').fill('尚未发布的草稿')
    page.reload(wait_until='networkidle')
    page.locator('#notesCreate').click()
    page.locator('#notesRecover').click()
    page.locator('#notesConfirmAccept').click()
    expect(page.locator('#notesComposeContent')).to_have_value('尚未发布的草稿')
    page.locator('#notesComposeCancel').click()
    with page.expect_download() as downloaded:
        page.locator('#notesExportMarkdown').click()
    assert '缓慢保存的记录' in Path(downloaded.value.path()).read_text(encoding='utf-8')
    for theme in ('light','dark'):
        page.emulate_media(color_scheme=theme)
        for width in (1366, 760, 390):
            page.set_viewport_size({'width':width,'height':900})
            assert page.locator('.notes-shell').evaluate('el=>el.scrollWidth<=el.clientWidth+1')
            assert_text_contrast(page.locator('.notes-markdown p').first)
            page.screenshot(path=str(ARTIFACTS / f'memo-{theme}-{width}.png'))
    page.close()
    second.close()


def run(base, *, server_sends_csp=False):
    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    errors = []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        context = browser.new_context(viewport={'width':1366,'height':900}, reduced_motion='reduce')
        context.add_init_script(MOCK)
        context.add_init_script("document.addEventListener('securitypolicyviolation', e => { if(e.violatedDirective.startsWith('style-src')) console.error('MEMO_CSP_STYLE:'+e.violatedDirective); });")
        context.on('page', lambda page: page.on('console', lambda msg: errors.append(msg.text) if msg.text.startswith('MEMO_CSP_STYLE:') else None))
        def apply_csp(route):
            if route.request.resource_type != 'document':
                route.continue_()
                return
            response = route.fetch()
            headers = dict(response.headers)
            if 'text/html' in headers.get('content-type', ''):
                headers['content-security-policy'] = multi.CSP
            route.fulfill(response=response, headers=headers)
        if not server_sends_csp:
            context.route(base + '/**', apply_csp)
        try:
            test_workflows(context, base, errors)
            assert not errors, errors
        except Exception:
            for i, page in enumerate(context.pages):
                page.screenshot(path=str(ARTIFACTS / f'failure-{i}.png'), full_page=True)
            raise
        finally:
            context.unroute_all(behavior='ignoreErrors')
            context.close()
            browser.close()
    print(f'Memo UI smoke passed; screenshots={ARTIFACTS}', flush=True)


if __name__ == '__main__':
    with multi.production_url(csp=multi.CSP) as base_url:
        run(base_url, server_sends_csp=not os.environ.get('DTKIT_TEST_BASE_URL'))
