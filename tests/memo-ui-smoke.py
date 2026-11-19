"""Exercise the packaged memo tool using an isolated, revision-checked IPC mock.

Run npm run build first; no native files or real notes are touched.
"""
import importlib.util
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

# localStorage provides a shared mock disk, not the production storage mechanism.
# The storage event models native notifications to other windows.
MOCK = multi.MOCK + r"""
(() => {
  const invoke = window.__TAURI__.core.invoke;
  const key = '__memo_test_disk';
  const get = () => JSON.parse(localStorage.getItem(key) || '[]');
  const fire = id => {
    for (const callback of window.__multiListeners['memos-changed'] || []) callback({payload:{id}});
  };
  window.addEventListener('storage', event => { if (event.key === key) fire(null); });
  window.__TAURI__.core.invoke = async (command, args = {}) => {
    if (!['list_memos','create_memo','update_memo','set_memo_state','delete_memo_permanently'].includes(command)) return invoke(command,args);
    window.__multiCalls.push({command,args:structuredClone(args)});
    if (window.__memoDelay && command === 'create_memo') await new Promise(resolve => {window.__memoResume = resolve;});
    const notes = get();
    if (command === 'list_memos') return structuredClone(notes);
    let note;
    if (command === 'create_memo') {
      const now = Date.now();
      note = {id:crypto.randomUUID(),...args.seed,pinned:false,archived:false,trashedAt:null,createdAt:now,updatedAt:now,revision:1};
      notes.push(note);
    } else {
      const draft = args.draft || args;
      note = notes.find(n => n.id === draft.id);
      if (!note || note.revision !== draft.revision) throw '备忘录版本冲突，请重新读取后处理未保存的内容';
      if (command === 'update_memo') Object.assign(note,{title:draft.title,body:draft.body,tags:draft.tags});
      if (command === 'set_memo_state') {
        if (args.action === 'pin') note.pinned = true;
        if (args.action === 'unpin') note.pinned = false;
        if (args.action === 'archive') note.archived = true;
        if (args.action === 'unarchive') note.archived = false;
        if (args.action === 'trash') note.trashedAt = Date.now();
        if (args.action === 'restore') note.trashedAt = null;
      }
      if (command === 'delete_memo_permanently') notes.splice(notes.indexOf(note),1);
      note.revision++; note.updatedAt = Date.now();
    }
    localStorage.setItem(key, JSON.stringify(notes));
    fire(note.id);
    return command === 'delete_memo_permanently' ? null : structuredClone(note);
  };
})();
"""

def open_tool(context, base, errors, instance):
    page = context.new_page()
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(base + f'/quick.html?kind=tool&toolId=memo&instanceId={instance}', wait_until='networkidle')
    page.wait_for_function('() => window.__DTKIT_TOOL_PAGE__?.ready')
    expect(page.locator('#composeBody')).to_be_visible()
    return page


def test_workflows(context, base, errors):
    page = open_tool(context, base, errors, 'memo-test-a')
    page.locator('#composeBody').fill('需要记录的文字\n- [ ] 第一项')
    page.locator('#publishButton').click()
    expect(page.locator('#feed')).to_contain_text('需要记录的文字')
    page.locator('#searchInput').fill('不存在的词')
    expect(page.locator('#feed')).not_to_contain_text('需要记录的文字')
    page.locator('#searchInput').fill('需要记录')
    expect(page.locator('#feed')).to_contain_text('需要记录的文字')
    page.locator('#searchInput').fill('')
    page.locator('#feed [data-action="edit"]').first.click()
    expect(page.locator('#editDialog')).to_be_visible()
    page.locator('#editorBody').fill('修改后的内容')
    page.locator('#editorDone').click()
    expect(page.locator('#feed')).to_contain_text('修改后的内容')
    page.reload(wait_until='networkidle')
    expect(page.locator('#feed')).to_contain_text('修改后的内容')
    page.locator('#feed [data-action="archive"]').first.click()
    page.locator('#filters [data-filter="archive"]').click()
    expect(page.locator('#feed')).to_contain_text('修改后的内容')
    page.locator('#feed [data-action="unarchive"]').first.click()
    page.locator('#filters [data-filter="all"]').click()
    expect(page.locator('#feed')).to_contain_text('修改后的内容')
    second = open_tool(context, base, errors, 'memo-test-b')
    expect(second.locator('#feed')).to_contain_text('修改后的内容')
    page.locator('#feed [data-action="trash"]').first.click()
    page.locator('#filters [data-filter="trash"]').click()
    expect(page.locator('#feed')).to_contain_text('修改后的内容')
    page.locator('#feed [data-action="restore"]').click()
    page.locator('#filters [data-filter="all"]').click()
    expect(page.locator('#feed')).to_contain_text('修改后的内容')
    expect(second.locator('#feed')).to_contain_text('修改后的内容')
    # An outdated editor cannot overwrite a newer edit; preserve it for saving separately.
    page.locator('#feed [data-action="edit"]').first.click()
    second.locator('#feed [data-action="edit"]').first.click()
    page.locator('#editorBody').fill('窗口一的未保存内容')
    second.locator('#editorBody').fill('窗口二的更新')
    second.locator('#editorDone').click()
    expect(second.locator('#feed')).to_contain_text('窗口二的更新')
    page.locator('#editorDone').click()
    expect(page.locator('#editorStatus')).to_contain_text('版本冲突')
    expect(page.locator('#editorBody')).to_have_value('窗口一的未保存内容')
    expect(page.locator('#saveAsNew')).to_be_visible()
    page.locator('#saveAsNew').click()
    expect(page.locator('#feed')).to_contain_text('窗口一的未保存内容')
    expect(page.locator('#feed')).to_contain_text('窗口二的更新')
    # A storage failure must not allow closing the only copy of an edit.
    page.locator('#feed [data-action="edit"]').first.click()
    page.evaluate("""() => { window.__setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function(k,v) { if(k.startsWith('dtkit.memo.edit.')) throw new Error('quota'); return window.__setItem.call(this,k,v); }; }""")
    page.locator('#editorBody').fill('不能丢失的编辑')
    page.locator('#editorClose').click()
    expect(page.locator('#editDialog')).to_be_visible()
    expect(page.locator('#editorBody')).to_have_value('不能丢失的编辑')
    expect(page.locator('#editorStatus')).to_contain_text('草稿暂存失败')
    page.evaluate('() => { Storage.prototype.setItem = window.__setItem; }')
    page.locator('#editorClose').click()
    # Pending create locks the input so later typing cannot be silently erased.
    page.evaluate('window.__memoDelay = true')
    page.locator('#composeBody').fill('缓慢保存的记录')
    page.locator('#publishButton').click()
    expect(page.locator('#composeBody')).to_be_disabled()
    page.evaluate('window.__memoDelay = false; window.__memoResume()')
    expect(page.locator('#feed')).to_contain_text('缓慢保存的记录')
    expect(second.locator('#feed')).to_contain_text('缓慢保存的记录')
    expect(page.locator('#composeBody')).to_be_enabled()
    # Filter selection retains keyboard focus when the list is rerendered.
    page.locator('#filters [data-filter="pinned"]').focus()
    page.locator('#filters [data-filter="pinned"]').press('Enter')
    expect(page.locator('#filters [data-filter="pinned"]')).to_be_focused()
    page.locator('#filters [data-filter="all"]').click()
    page.locator('#composeBody').fill('尚未发布的草稿')
    page.reload(wait_until='networkidle')
    expect(page.locator('#composeBody')).to_have_value('尚未发布的草稿')
    for width, height in ((1366, 900), (760, 800), (390, 844)):
        page.set_viewport_size({'width':width, 'height':height})
        for theme in ('light', 'dark'):
            page.evaluate('(theme) => document.documentElement.dataset.theme = theme', theme)
            page.wait_for_timeout(200)  # Allow the reduced-motion color transition to settle.
            assert page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1')
            assert page.locator('#workspace').evaluate('(el) => el.scrollWidth <= el.clientWidth + 1')
            assert_text_contrast(page.locator('#viewTitle'))
            assert_text_contrast(page.locator('#feed .memo-card .memo-content p').first)
            assert_text_contrast(page.locator('#filters .nav-item.active span'))
            expect(page.locator('#publishButton')).to_be_enabled()
            assert_text_contrast(page.locator('#publishButton'))
            page.screenshot(path=str(ARTIFACTS / f'memo-{theme}-{width}.png'))
        if width < 1150:
            expect(page.locator('#exportAll')).to_be_visible()
            date = page.locator('#compactDate')
            expect(date).to_be_visible()
            date.fill('2001-01-01')
            expect(page.locator('#feed')).not_to_contain_text('缓慢保存的记录')
            page.locator('#clearDate').click()
            expect(page.locator('#feed')).to_contain_text('缓慢保存的记录')
            if width == 390:
                with page.expect_download() as download_info:
                    page.locator('#exportAll').click()
                download = download_info.value
                assert '缓慢保存的记录' in Path(download.path()).read_text(encoding='utf-8')
    page.close()
    second.close()


def run(base):
    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    errors = []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        context = browser.new_context(viewport={'width':1366,'height':900}, reduced_motion='reduce')
        context.add_init_script(MOCK)
        context.add_init_script("document.addEventListener('securitypolicyviolation', e => { if(e.violatedDirective.startsWith('style-src')) console.error('MEMO_CSP_STYLE:'+e.violatedDirective); });")
        context.on('page', lambda page: page.on('console', lambda msg: errors.append(msg.text) if msg.text.startswith('MEMO_CSP_STYLE:') else None))
        def apply_csp(route):
            response = route.fetch()
            headers = dict(response.headers)
            if 'text/html' in headers.get('content-type', ''):
                headers['content-security-policy'] = multi.CSP
            route.fulfill(response=response, headers=headers)
        context.route(base + '/**', apply_csp)
        try:
            test_workflows(context, base, errors)
            assert not errors, errors
        except Exception:
            for i, page in enumerate(context.pages):
                page.screenshot(path=str(ARTIFACTS / f'failure-{i}.png'), full_page=True)
            raise
        finally:
            context.close()
            browser.close()
    print(f'Memo UI smoke passed; screenshots={ARTIFACTS}', flush=True)


if __name__ == '__main__':
    with multi.production_url() as base_url:
        run(base_url)
