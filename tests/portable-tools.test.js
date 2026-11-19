import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const registry = fs.readFileSync(new URL('../src/tools/toolRegistry.js', import.meta.url), 'utf8');
const snippets = fs.readFileSync(new URL('../src-tauri/src/infrastructure/snippets.rs', import.meta.url), 'utf8');
const snippetUi = fs.readFileSync(new URL('../src/tools/text-snippets/index.js', import.meta.url), 'utf8');
const screenshot = fs.readFileSync(new URL('../src-tauri/src/infrastructure/screenshot.rs', import.meta.url), 'utf8');
const screenshotUi = fs.readFileSync(new URL('../src/tools/screenshot-annotator/index.js', import.meta.url), 'utf8');
const screenshotTemplate = fs.readFileSync(new URL('../src/tools/screenshot-annotator/template.js', import.meta.url), 'utf8');
const qr = fs.readFileSync(new URL('../src/tools/qr-generator/index.js', import.meta.url), 'utf8');
const qrCore = fs.readFileSync(new URL('../src/tools/qr-generator/core.js', import.meta.url), 'utf8');

test('tool modules stay lazy and disabled modules cannot load', () => {
    assert.match(registry, /if \(!tool\.enabled\) throw new Error/);
    assert.match(registry, /options\.includeDisabled/);
});

test('text snippets use a bounded lazy native cache without polling', () => {
    assert.match(snippets, /RwLock<Option<\(PathBuf, Vec<Snippet>\)>>/);
    assert.match(snippets, /MAX_RESULTS/);
    assert.doesNotMatch(snippets, /sleep\(|interval/);
    assert.match(snippetUi, /id="snippetEditorCancel" type="button"/);
    assert.match(snippetUi, /saving = true/);
});

test('screenshot capture releases every GDI resource and is user-triggered', () => {
    assert.match(screenshot, /ReleaseDC/);
    assert.match(screenshot, /DeleteDC/);
    assert.match(screenshot, /DeleteObject/);
    assert.match(screenshotUi, /captureGeneration \+= 1/);
    assert.match(screenshotUi, /releaseBackground\(view\)/);
    assert.doesNotMatch(screenshotUi, /\bprompt\(/);
    assert.match(screenshotUi, /captureInlineText/);
    assert.match(screenshotUi, /new History\(/);
    assert.match(screenshotUi, /renderDocument\(/);
    assert.match(screenshotUi, /captureShapeMenu/);
    assert.match(screenshotUi, /captureCornerRadius/);
    assert.match(screenshotUi, /event\.key === 'Enter' && !event\.shiftKey/);
    assert.match(screenshotUi, /captureBrushCursor/);
    assert.match(screenshotUi, /isQuickHost\(\) && view\.nativeReady/);
    assert.match(screenshotUi, /screen-region-captured/);
    assert.match(screenshotUi, /start_screen_region_capture/);
    assert.doesNotMatch(screenshotUi, /capture_screen_for_annotation/);
    assert.match(screenshot, /ScreenRegionCaptureManager/);
    assert.match(screenshot, /start_screen_region_capture/);
    assert.match(screenshot, /finish_screen_region_capture/);
    assert.match(screenshot, /capture_automatic_long_region/);
    assert.match(screenshot, /long_capture_match::reliable_overlap/);
    assert.match(screenshot, /WM_MOUSEWHEEL/);
    assert.match(screenshot, /MAX_SCREENSHOT_BYTES/);
    assert.match(screenshot, /DwmFlush/);
    assert.match(screenshot, /wait_for_hidden_window\(\)\.await/);
    assert.match(screenshot, /hide_quick_hosts_for_capture/);
    assert.match(screenshot, /QUICK_HOST_LABEL_PREFIX/);
    assert.match(screenshot, /long_direction:\s*Option<String>/);
    assert.match(screenshotTemplate, /id="captureLong"/);
    assert.match(screenshotUi, /cancel_screen_region_capture/);
    assert.match(screenshotUi, /copy_screenshot_to_clipboard/);
    assert.match(screenshotUi, /recognize_screenshot_text/);
    const hideWait = screenshot.slice(screenshot.indexOf('pub(crate) async fn wait_for_hidden_window'), screenshot.indexOf('#[derive(Clone, Debug, Serialize)]'));
    assert.doesNotMatch(hideWait, /from_millis\(120\)/);
    assert.match(screenshotUi, /function beginPan/);
    assert.match(screenshotUi, /event\.ctrlKey/);
});

test('temporary QR reuses transfer station commands', () => {
    assert.match(qr, /invoke\('import_transfer_files'/);
    assert.match(qr, /invoke\('start_lan_share'/);
    assert.match(qr, /invoke\('stop_lan_share'/);
    assert.doesNotMatch(qr, /setInterval/);
    assert.match(qr, /qrGeneration \+= 1/);
    assert.match(qr, /aria-selected/);
    assert.match(qrCore, /relativeLuminance/);
});
