"""Verify the DtKit lazy entry, mocked native calls, and independent page layouts."""
import importlib.util
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

spec = importlib.util.spec_from_file_location('multi_page', Path(__file__).with_name('multi-page-ui-smoke.py'))
multi = importlib.util.module_from_spec(spec)
spec.loader.exec_module(multi)
ARTIFACTS = Path(__file__).resolve().parent / 'artifacts' / 'sendinfo'

with multi.production_url() as base_url, sync_playwright() as p:
    browser = p.chromium.launch(headless=True, channel='msedge')
    context = browser.new_context(viewport={'width': 1000, 'height': 760})
    context.add_init_script(multi.MOCK)
    context.add_init_script("""(() => {
      const original = window.__TAURI__.core.invoke;
      window.__sendinfoStarted = false;
      window.__sendinfoOpens = 0;
      window.__TAURI__.core.invoke = async (command, args) => {
        if (command === 'sendinfo_component_status') return {installed:true,running:window.__sendinfoStarted};
        if (command === 'open_sendinfo_component') {window.__sendinfoStarted=true;window.__sendinfoOpens++;return;}
        return original(command,args);
      };
    })();""")
    page = context.new_page()
    errors = []; page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(base_url + '/quick.html?kind=tool&toolId=sendinfo', wait_until='networkidle')
    expect(page.locator('.sendinfo-state')).to_contain_text('未运行')
    assert not page.evaluate('window.__sendinfoStarted')
    page.get_by_role('button', name='打开连接组件').click()
    expect(page.locator('.sendinfo-state')).to_contain_text('独立运行')
    page.get_by_role('button', name='打开连接组件').click()
    expect(page.locator('.sendinfo-state')).to_contain_text('前置窗口')
    assert page.evaluate('window.__sendinfoOpens')==2, 'Running components must still receive the open action'
    page.evaluate("window.__sendinfoStarted=false;window.dispatchEvent(new Event('focus'))")
    expect(page.locator('.sendinfo-state')).to_contain_text('未运行')
    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=str(ARTIFACTS / 'dtkit-entry.png'), full_page=True)
    page.set_viewport_size({'width': 420, 'height': 760})
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')
    assert not errors, errors
    browser.close()
print('PASS: lazy DtKit entry, open action, refreshed running state, narrow layout')
