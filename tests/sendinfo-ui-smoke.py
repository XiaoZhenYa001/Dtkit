"""Verify the DtKit SendInfo entry and its recovery from mocked native errors."""
import importlib.util
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

spec = importlib.util.spec_from_file_location('multi_page', Path(__file__).with_name('multi-page-ui-smoke.py'))
multi = importlib.util.module_from_spec(spec)
spec.loader.exec_module(multi)
ARTIFACTS = Path(__file__).resolve().parent / 'artifacts' / 'sendinfo'
TOOL_PATH = '/quick.html?kind=tool&toolId=sendinfo'
SENDINFO_MOCK = """(() => {
  const original = window.__TAURI__.core.invoke;
  const state = window.__sendinfo = {
    started: false, opens: 0, checks: 0,
    installed: true, message: null, delayStatus: false, delayOpen: false,
  };
  window.__TAURI__.core.invoke = async (command, args) => {
    if (command === 'sendinfo_component_status') {
      state.checks++;
      if (state.delayStatus) {
        state.delayStatus = false;
        return new Promise((_, reject) => { state.rejectStatus = reject; });
      }
      return { installed: state.installed, running: state.started, message: state.message };
    }
    if (command === 'open_sendinfo_component') {
      state.opens++;
      if (state.delayOpen) {
        state.delayOpen = false;
        await new Promise((_, reject) => { state.rejectOpen = reject; });
      }
      state.started = true;
      return;
    }
    return original(command, args);
  };
})();"""


def dispatch_resume_and_focus(page):
    page.evaluate("""() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new CustomEvent('dtkit:power-state', { detail: { suspended: false } }));
    }""")


def check_recovery(page, status, open_button, refresh_button):
    page.evaluate('window.__sendinfo.delayStatus = true')
    refresh_button.click()
    expect(status).to_contain_text('未运行')
    expect(open_button).to_be_disabled(timeout=1000)
    expect(refresh_button).to_be_disabled(timeout=1000)
    checks = page.evaluate('window.__sendinfo.checks')
    dispatch_resume_and_focus(page)
    assert page.evaluate('window.__sendinfo.checks') == checks, 'Status reads must not overlap'

    page.evaluate("window.__sendinfo.rejectStatus('测试状态异常')")
    expect(status).to_contain_text('读取组件状态失败：测试状态异常')
    expect(refresh_button).to_be_enabled()
    page.evaluate("Object.assign(window.__sendinfo, { installed: false, message: '测试缺少连接组件' })")
    refresh_button.click()
    expect(status).to_contain_text('测试缺少连接组件')
    expect(open_button).to_be_disabled(timeout=1000)
    expect(refresh_button).to_be_enabled()

    page.evaluate('window.__sendinfo.installed = true')
    refresh_button.click()
    expect(status).to_contain_text('未运行')
    expect(open_button).to_be_enabled()
    page.evaluate('window.__sendinfo.delayOpen = true')
    open_button.click()
    expect(status).to_contain_text('正在打开连接组件…')
    expect(open_button).to_have_text('正在打开…')
    expect(open_button).to_be_disabled(timeout=1000)
    expect(refresh_button).to_be_disabled(timeout=1000)
    checks, opens = page.evaluate('[window.__sendinfo.checks, window.__sendinfo.opens]')
    dispatch_resume_and_focus(page)
    assert page.evaluate('window.__sendinfo.checks') == checks, 'Status reads must wait for open to finish'
    page.evaluate("window.__sendinfo.rejectOpen('测试启动异常')")
    expect(status).to_contain_text('打开连接组件失败：测试启动异常')
    dispatch_resume_and_focus(page)
    assert page.evaluate('window.__sendinfo.checks') == checks, 'Automatic reads must preserve the launch error'
    expect(status).to_contain_text('打开连接组件失败：测试启动异常')
    expect(open_button).to_be_enabled()
    expect(refresh_button).to_be_enabled()
    open_button.click()
    expect(status).to_contain_text('独立运行')
    assert page.evaluate('window.__sendinfo.opens') == opens + 1, 'Explicit retry must launch once'


def check_unavailable_bridge(browser, base_url):
    page = browser.new_page()
    page.goto(base_url + TOOL_PATH, wait_until='networkidle')
    expect(page.get_by_role('status').filter(has_text='请在 Windows 桌面应用中使用手机连接。')).to_be_visible()
    expect(page.get_by_role('button', name='打开连接组件')).to_be_disabled(timeout=1000)
    expect(page.get_by_role('button', name='刷新状态')).to_be_disabled(timeout=1000)
    page.close()

with multi.production_url() as base_url, sync_playwright() as p:
    browser = p.chromium.launch(headless=True, channel='msedge')
    context = browser.new_context(viewport={'width': 1000, 'height': 760})
    context.add_init_script(multi.MOCK + SENDINFO_MOCK)
    page = context.new_page()
    errors = []; page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(base_url + TOOL_PATH, wait_until='networkidle')
    status = page.locator('.sendinfo-state')
    open_button = page.locator('[data-action="open"]')
    refresh_button = page.get_by_role('button', name='刷新状态')
    expect(status).to_contain_text('未运行')
    assert not page.evaluate('window.__sendinfo.started')
    open_button.click()
    expect(status).to_contain_text('独立运行')
    open_button.click()
    expect(status).to_contain_text('前置窗口')
    assert page.evaluate('window.__sendinfo.opens') == 2, 'Running components must still receive the open action'
    page.evaluate("window.__sendinfo.started = false; window.dispatchEvent(new Event('focus'))")
    expect(status).to_contain_text('未运行')
    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=str(ARTIFACTS / 'dtkit-entry.png'), full_page=True)
    page.set_viewport_size({'width': 420, 'height': 760})
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')
    check_recovery(page, status, open_button, refresh_button)
    check_unavailable_bridge(browser, base_url)
    assert not errors, errors
    browser.close()
print('PASS: lazy DtKit entry, foreground action, status and launch recovery, unavailable bridge, narrow layout')
