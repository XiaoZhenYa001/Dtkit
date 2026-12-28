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
                # WebView2 may still be navigating away from its initial blank page.
                page.wait_for_function('Boolean(window.__TAURI__?.core?.invoke)', timeout=25000)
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
    kits = fixture / 'data' / 'Kits'
    old_memos = kits / 'Memos' / 'memos.json'
    old_notes = kits / 'StickyNotes' / 'notes.json'
    memo_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    sticky_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    base = dict(pinned=True, createdAt=1681111111111, updatedAt=1681111111133, trashedAt=None, revision=3)
    memo = dict(base, id=memo_id, title='长备忘录', body='原生迁移测试 📝' + '字'*30000,
                tags=['测试'], archived=True)
    sticky = dict(base, id=sticky_id, title='旧便签', content='保留内容', color='pink', completed=True)
    for path, record in [(old_notes, sticky), (old_memos, memo)]:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(dict(version=1, notes=[record]), ensure_ascii=False), encoding='utf-8')
    process, browser, page, log = launch(playwright, executable, fixture)
    try:
        page.wait_for_selector('#notesList[data-layout="timeline"]')
        records = {note['id']: note for note in invoke(page, 'list_sticky_notes')}
        assert set(records) == {sticky_id, memo_id}
        assert records[sticky_id]['completed'] and records[sticky_id]['pinned']
        note = records[memo_id]
        assert note['content'] == memo['body'] and note['tags'] == memo['tags']
        assert note['archived'] and note['libraryPinned'] and not note['pinned']
        assert note['createdAt'] == memo['createdAt']
        page.evaluate("""async () => { window.noteEvents = []; window.noteUnlisten = await
            window.__TAURI__.event.listen('sticky-notes-changed', e => window.noteEvents.push(e.payload)); }""")
        invoke(page, 'set_sticky_note_organization', dict(id=memo_id, action='unarchive'))
        invoke(page, 'open_sticky_note', dict(id=memo_id))
        deadline = time.monotonic() + 15
        while not any('sticky-note.html' in p.url for p in page.context.pages):
            assert time.monotonic() < deadline
            page.wait_for_timeout(50)
        editor = next(p for p in page.context.pages if 'sticky-note.html' in p.url)
        editor.wait_for_selector('#noteContent:enabled')
        assert editor.locator('#noteContent').input_value() == memo['body']
        editor.locator('#noteContent').fill('小窗同步后的内容')
        editor.locator('#noteClose').click()
        page.wait_for_function("""async id => {
            const n=await window.__TAURI__.core.invoke('get_sticky_note',{id});
            return !n.opened && n.content === '小窗同步后的内容' && window.noteEvents.some(e=>e.id===id);
        }""", arg=memo_id)
        note = invoke(page, 'get_sticky_note', dict(id=memo_id))
        assert note['tags'] == ['测试'] and note['libraryPinned'] and not note['archived']
        draft = {key: note[key] for key in ('id', 'title', 'content', 'color', 'pinned', 'tags', 'revision')}
        draft.update(content='已保存的内容 📝', tags=['已改'])
        updated = invoke(page, 'update_library_sticky_note', {'draft': draft})
        assert updated['revision'] == note['revision'] + 1
        conflict = page.evaluate("""async draft => {
          try { await window.__TAURI__.core.invoke('update_library_sticky_note', {draft}); return ''; }
          catch (error) { return String(error); }
        }""", draft)
        assert '其他位置' in conflict
        invoke(page, 'set_sticky_note_organization', dict(id=memo_id, action='archive'))
        invoke(page, 'trash_sticky_note', dict(id=sticky_id))
        invoke(page, 'delete_sticky_note', dict(id=sticky_id))
    finally:
        stop(process, browser, log)

    process, browser, page, log = launch(playwright, executable, fixture, 'sticky-notes')
    try:
        notes = invoke(page, 'list_sticky_notes')
        assert len(notes) == 1 and notes[0]['content'] == draft['content'] and notes[0]['archived']
        assert notes[0]['tags'] == ['已改']
        invoke(page, 'trash_sticky_note', dict(id=memo_id))
        invoke(page, 'restore_sticky_note', dict(id=memo_id))
        assert invoke(page, 'get_sticky_note', dict(id=memo_id))['archived']
        assert json.loads(old_notes.read_text(encoding='utf-8'))['notes'] == [sticky]
        assert json.loads(old_memos.read_text(encoding='utf-8'))['notes'] == [memo]
        print('PASS: memo launcher, migration, long text, desktop synchronization, revision conflict, archive, restart')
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
