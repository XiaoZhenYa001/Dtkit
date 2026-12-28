"""Check built-in tones through the real Windows bridge in an isolated portable fixture."""
import argparse
import importlib.util
import json
import shutil
import tempfile
import wave
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

spec = importlib.util.spec_from_file_location('memo_native', Path(__file__).with_name('memo-native-smoke.py'))
native = importlib.util.module_from_spec(spec)
spec.loader.exec_module(native)


def run(playwright, executable, fixture):
    process, browser, page, log = native.launch(playwright, executable, fixture, 'alarm-clock')
    try:
        expect(page.locator('.alarm-clock-view')).to_be_visible()
        files = native.invoke(page, 'scan_audio_files')
        tones = {item['name']: item for item in files if item['name'].startswith('dtkit-')}
        expected_files = {
            'dtkit-林间微风.wav',
            'dtkit-星河八音盒.wav',
            'dtkit-晴空钢琴.wav',
            'dtkit-云端竖琴.wav',
            'dtkit-活力晨醒.wav',
            'dtkit-晨光.wav',
            'dtkit-水滴.wav',
            'dtkit-轻钟.wav',
        }
        assert set(tones) == expected_files, tones
        for item in tones.values():
            path = Path(item['path']).resolve()
            assert path.is_relative_to((fixture / 'data').resolve()), path
            with wave.open(str(path), 'rb') as audio:
                assert audio.getnchannels() == 1 and audio.getsampwidth() == 2
                assert 2 <= audio.getnframes() / audio.getframerate() <= 9
            # Decode via the actual WebView asset URL, without playing sound.
            result = page.evaluate('''async path => {
              const audio = new Audio();
              audio.preload = 'auto';
              audio.src = window.__TAURI__.core.convertFileSrc(path);
              return await new Promise(resolve => {
                const timer = setTimeout(() => resolve('timeout'), 6000);
                audio.addEventListener('canplay', () => { clearTimeout(timer); resolve('ok'); }, {once:true});
                audio.addEventListener('error', () => { clearTimeout(timer); resolve('error'); }, {once:true});
                audio.load();
              });
            }''', str(path))
            assert result == 'ok', (path, result)
        page.locator('#alarmActionTrigger').click()
        expect(page.locator('#alarmActionMenu')).to_be_visible()
        page.locator('#alarmActionMenu [data-value="sound"]').click()
        expect(page.locator('.alarm-audio-item')).to_have_count(8)
        expect(page.locator('.alarm-audio-name')).to_have_text([
            '林间微风', '星河八音盒', '晴空钢琴', '云端竖琴', '活力晨醒', '晨光', '水滴', '轻钟'
        ])
        page.locator('.alarm-audio-item').nth(1).click()
        page.locator('#alarmTaskName').fill('隔离音效测试')
        page.locator('[data-instant-minutes="5"]').click()
        expect(page.locator('.alarm-task-name').filter(has_text='5 分钟倒计时')).to_be_visible()
        expect(page.locator('#alarmTaskName')).to_have_value('隔离音效测试')
        expect(page.locator('#alarmActionType')).to_have_value('sound')
        page.locator('#addTaskBtn').click()
        expect(page.locator('.alarm-task-name').filter(has_text='隔离音效测试')).to_be_visible()
        data = page.evaluate("JSON.parse(localStorage.getItem('alarm_clock_data'))")
        timer = next(task for task in data['tasks'] if task['name'] == '5 分钟倒计时')
        assert timer['action'] == 'notify' and timer['config']['totalSeconds'] == 300
        task = next(task for task in data['tasks'] if task['name'] == '隔离音效测试')
        assert task['config']['audioPath'] == tones['dtkit-星河八音盒.wav']['path']
        print('Native alarm tones: installed, decoded in WebView and selected path persisted')
    finally:
        native.stop(process, browser, log)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--exe', type=Path, required=True)
    executable = parser.parse_args().exe.resolve()
    assert executable.is_file()
    assert json.loads((native.ROOT / 'tests/native-webview.config.json').read_text(encoding='utf-8'))['identifier'] == native.IDENTIFIER
    assert native.IDENTIFIER.encode('ascii') in executable.read_bytes(), 'Refusing a non-isolated executable'
    fixture = Path(tempfile.mkdtemp(prefix='dtkit-alarm-tones-native-'))
    copied = fixture / executable.name
    shutil.copy2(executable, copied)
    (fixture / 'portable.json').write_text('{}', encoding='utf-8')
    print(f'Isolated native fixture: {fixture}', flush=True)
    with sync_playwright() as playwright:
        run(playwright, copied, fixture)
