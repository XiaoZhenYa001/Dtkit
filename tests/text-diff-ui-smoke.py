"""Exercise the packaged text comparison tool with isolated browser data."""
import importlib.util
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

spec = importlib.util.spec_from_file_location('multi_page', Path(__file__).with_name('multi-page-ui-smoke.py'))
multi = importlib.util.module_from_spec(spec)
spec.loader.exec_module(multi)
artifacts = Path(__file__).resolve().parents[1] / '.tmp' / 'text-diff-ui'

def run(base):
    artifacts.mkdir(parents=True, exist_ok=True)
    errors = []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        context = browser.new_context(viewport={'width':1200, 'height':900}, reduced_motion='reduce')
        context.add_init_script(multi.MOCK)
        page = context.new_page()
        page.on('pageerror', lambda error: errors.append(str(error)))
        try:
            page.goto(base + '/quick.html?kind=tool&toolId=text-diff&instanceId=diff-test', wait_until='networkidle')
            page.wait_for_function('window.__DTKIT_TOOL_PAGE__?.ready')
            page.locator('#diffLeft').fill('alpha\n今天天气好 ☀️\n<script>alert(1)</script>\nlast')
            page.locator('#diffRight').fill('alpha\n今天天气很好 ☀️\n<script>alert(1)</script>\ninsert\nlast')
            expect(page.locator('#diffStatus')).to_contain_text('2 处差异')
            expect(page.locator('.diff-row[data-kind="change"] .diff-mark')).to_contain_text(['很'])
            expect(page.locator('.diff-row[data-kind="insert"] .diff-line-no')).to_have_text(['', '4'])
            assert page.locator('#diffRows script').count() == 0
            page.locator('#diffNext').click()
            expect(page.locator('#diffPosition')).to_have_text('2 / 2')
            page.locator('#diffSwap').click()
            expect(page.locator('#diffStatus')).to_contain_text('删除 1 行')
            snapshot = page.evaluate('window.__DTKIT_TOOL_PAGE__.snapshot()')
            page.reload(wait_until='networkidle')
            page.wait_for_function('window.__DTKIT_TOOL_PAGE__?.ready')
            page.evaluate('snapshot => window.__DTKIT_TOOL_PAGE__.restore(snapshot)', snapshot)
            assert 'insert' in page.locator('#diffLeft').input_value()
            page.locator('#diffLeft').fill('Alpha  B')
            page.locator('#diffRight').fill('alpha B')
            page.locator('#diffIgnoreWhitespace').check()
            page.locator('#diffIgnoreCase').check()
            expect(page.locator('#diffStatus')).to_have_text('在当前选项下无差异。')
            page.locator('#diffLeft').fill('x' * 500001)
            expect(page.locator('#diffStatus')).to_contain_text('超过 50 万字符')
            page.locator('#diffLeft').fill('Hello\n这是旧内容')
            page.locator('#diffRight').fill('Hello\n这是新内容')
            expect(page.locator('#diffStatus')).to_contain_text('1 处差异')
            for theme in ['light','dark']:
                page.evaluate('(theme) => document.documentElement.setAttribute("data-theme", theme)', theme)
                for width in [1200, 760, 390]:
                    page.set_viewport_size({'width':width,'height':850})
                    assert page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1')
                    page.screenshot(path=str(artifacts / f'{theme}-{width}.png'))
            assert not errors, errors
        except Exception:
            page.screenshot(path=str(artifacts / 'failure.png'))
            raise
        finally:
            browser.close()
    print('Text diff UI smoke passed', flush=True)

if __name__ == '__main__':
    with multi.production_url() as base:
        run(base)
