"""Open the packaged text diff tool through an isolated Windows quick host."""
import argparse
import importlib.util
import json
import shutil
import tempfile
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

spec = importlib.util.spec_from_file_location('memo_native', Path(__file__).with_name('memo-native-smoke.py'))
native = importlib.util.module_from_spec(spec)
spec.loader.exec_module(native)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--exe', type=Path, required=True)
    executable = parser.parse_args().exe.resolve()
    assert executable.is_file()
    assert json.loads((native.ROOT / 'tests/native-webview.config.json').read_text(encoding='utf-8'))['identifier'] == native.IDENTIFIER
    assert native.IDENTIFIER.encode('ascii') in executable.read_bytes(), 'Refusing a non-isolated executable'
    fixture = Path(tempfile.mkdtemp(prefix='dtkit-text-diff-native-'))
    copied = fixture / executable.name
    shutil.copy2(executable, copied)
    (fixture / 'portable.json').write_text('{}', encoding='utf-8')
    print(f'Isolated native fixture: {fixture}', flush=True)
    with sync_playwright() as playwright:
        process, browser, page, log = native.launch(playwright, copied, fixture, 'text-diff')
        try:
            expect(page.locator('#diffLeft')).to_be_visible()
            page.locator('#diffLeft').fill('相同\n左侧文字')
            page.locator('#diffRight').fill('相同\n右侧文字')
            expect(page.locator('#diffStatus')).to_contain_text('1 处差异')
            expect(page.locator('.diff-row[data-kind="change"] .diff-mark')).to_have_text(['左', '右'])
            assert page.evaluate('window.__TAURI__.window.getCurrentWindow().label').startswith('quick-host-')
            print('Native text diff: quick host, line alignment and inline differences passed')
        finally:
            native.stop(process, browser, log)
