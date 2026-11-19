"""Test memo IPC and persistence using a copied, isolated native-smoke build.

Build with tests/native-webview.config.json, then pass --exe. The fixture is
portable and uses a fresh WebView profile; production data is never accessed.
"""
import argparse
import json
import os
import shutil
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.request import urlopen

from playwright.sync_api import sync_playwright

IDENTIFIER = 'com.administrator.dtkit.native-smoke'
ROOT = Path(__file__).resolve().parents[1]


def launch(playwright, executable, fixture, tool_id='memo'):
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    env = dict(os.environ)
    env['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = f'--remote-debugging-port={port}'
    env['WEBVIEW2_USER_DATA_FOLDER'] = str(fixture / 'profile')
    log = (fixture / 'native.log').open('ab')
    process = subprocess.Popen([str(executable), '--tool', tool_id], cwd=fixture, env=env,
                               stdout=log, stderr=log, creationflags=subprocess.CREATE_NO_WINDOW)
    try:
        deadline = time.monotonic() + 35
        while time.monotonic() < deadline:
            assert process.poll() is None, 'Native process exited before startup'
            try:
                with urlopen(f'http://127.0.0.1:{port}/json/version', timeout=.3) as response:
                    if json.load(response).get('webSocketDebuggerUrl'):
                        break
            except OSError:
                time.sleep(.1)
        else:
            raise AssertionError('WebView debugging endpoint did not start')
        browser = playwright.chromium.connect_over_cdp(f'http://127.0.0.1:{port}')
        deadline = time.monotonic() + 25
        while time.monotonic() < deadline:
            if browser.contexts and browser.contexts[0].pages:
                page = browser.contexts[0].pages[0]
                if page.evaluate('Boolean(window.__TAURI__?.core?.invoke)'):
                    layout = page.evaluate('window.__TAURI__.core.invoke("get_storage_layout")')
                    assert Path(layout['root']).resolve() == (fixture / 'data').resolve(), layout
                    return process, browser, page, log
            time.sleep(.1)
        raise AssertionError('Native bridge did not start')
    except Exception:
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=10)
        log.close()
        raise


def stop(process, browser, log):
    if process.poll() is None:
        process.terminate()
        process.wait(timeout=10)
    browser.close()
    log.close()


def invoke(page, command, args=None):
    return page.evaluate('({command,args}) => window.__TAURI__.core.invoke(command,args)',
                         {'command': command, 'args': args or {}})


def run(playwright, executable, fixture):
    process, browser, page, log = launch(playwright, executable, fixture)
    try:
        assert invoke(page, 'list_memos') == []
        page.evaluate('''async () => { window.memoEvents = []; window.memoUnlisten = await
            window.__TAURI__.event.listen('memos-changed', e => window.memoEvents.push(e.payload)); }''')
        note = invoke(page, 'create_memo', {'seed': {'title': '原生测试', 'body': '- [ ] 一项 📝', 'tags': ['测试']}})
        draft = {key: note[key] for key in ('id', 'title', 'body', 'tags', 'revision')}
        draft['body'] = '已保存的内容 📝'
        updated = invoke(page, 'update_memo', {'draft': draft})
        assert updated['revision'] == 2 and updated['body'] == draft['body']
        conflict = page.evaluate('''async draft => {
          try { await window.__TAURI__.core.invoke('update_memo', {draft}); return ''; }
          catch (error) { return String(error); }
        }''', draft)
        assert '冲突' in conflict
        archived = invoke(page, 'set_memo_state', {'id': note['id'], 'revision': 2, 'action': 'archive'})
        assert archived['archived'] and archived['revision'] == 3
        page.wait_for_function('id => window.memoEvents.some(e => e.id === id)', arg=note['id'])
    finally:
        stop(process, browser, log)

    process, browser, page, log = launch(playwright, executable, fixture)
    try:
        notes = invoke(page, 'list_memos')
        assert len(notes) == 1 and notes[0]['body'] == '已保存的内容 📝' and notes[0]['archived']
        trashed = invoke(page, 'set_memo_state', {'id': note['id'], 'revision': notes[0]['revision'], 'action': 'trash'})
        restored = invoke(page, 'set_memo_state', {'id': note['id'], 'revision': trashed['revision'], 'action': 'restore'})
        assert restored['trashedAt'] is None and restored['archived']
        trashed = invoke(page, 'set_memo_state', {'id': note['id'], 'revision': restored['revision'], 'action': 'trash'})
        invoke(page, 'delete_memo_permanently', {'id': note['id'], 'revision': trashed['revision']})
        assert invoke(page, 'list_memos') == []
        print('Native memo IPC: persistence across restart, revision conflicts, events, archive and trash passed')
    finally:
        stop(process, browser, log)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--exe', type=Path, required=True)
    executable = parser.parse_args().exe.resolve()
    assert executable.is_file()
    assert json.loads((ROOT / 'tests/native-webview.config.json').read_text(encoding='utf-8'))['identifier'] == IDENTIFIER
    assert IDENTIFIER.encode('ascii') in executable.read_bytes(), 'Refusing a non-isolated executable'
    fixture = Path(tempfile.mkdtemp(prefix='dtkit-memo-native-'))
    copied = fixture / executable.name
    shutil.copy2(executable, copied)
    (fixture / 'portable.json').write_text('{}', encoding='utf-8')
    print(f'Isolated native fixture: {fixture}', flush=True)
    with sync_playwright() as playwright:
        run(playwright, copied, fixture)
