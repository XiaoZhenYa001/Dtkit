use super::launch::keep_native_work;
use super::screenshot_content::{decode_png, png_bytes};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, LogicalSize, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub(crate) const PIN_LABEL_PREFIX: &str = "screenshot-pin-";
const MAX_PINNED_COUNT: usize = 24;
const MIN_PIN_WIDTH: f64 = 140.0;
const MIN_PIN_HEIGHT: f64 = 96.0;
const MAX_PIN_WIDTH: f64 = 2400.0;
const MAX_PIN_HEIGHT: f64 = 1600.0;
const MIN_OPACITY: f64 = 0.25;
const MAX_OPACITY: f64 = 1.0;

#[derive(Clone)]
struct PinnedShot {
    data_url: String,
    width: u32,
    height: u32,
    title: String,
    always_on_top: bool,
    opacity: f64,
}

#[derive(Default)]
pub(crate) struct ScreenshotPinManager {
    next_label: AtomicU64,
    pins: Mutex<HashMap<String, PinnedShot>>,
}

impl ScreenshotPinManager {
    pub(crate) fn release_window(&self, label: &str) {
        if let Ok(mut pins) = self.pins.lock() {
            pins.remove(label);
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PinnedShotPayload {
    label: String,
    data_url: String,
    width: u32,
    height: u32,
    title: String,
    always_on_top: bool,
    opacity: f64,
    initial_width: f64,
    initial_height: f64,
}

pub(crate) fn clamp_opacity(value: f64) -> f64 {
    if !value.is_finite() {
        return MAX_OPACITY;
    }
    value.clamp(MIN_OPACITY, MAX_OPACITY)
}

pub(crate) fn clamp_initial_size(
    width: u32,
    height: u32,
    scale_factor: f64,
    monitor_logical_w: f64,
    monitor_logical_h: f64,
) -> (f64, f64) {
    let sf = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    let mut w = (f64::from(width.max(1)) / sf).max(1.0);
    let mut h = (f64::from(height.max(1)) / sf).max(1.0);
    let max_w = (monitor_logical_w * 0.78).clamp(320.0, MAX_PIN_WIDTH);
    let max_h = (monitor_logical_h * 0.78).clamp(240.0, MAX_PIN_HEIGHT);

    if w > max_w || h > max_h {
        let ratio = (max_w / w).min(max_h / h);
        w *= ratio;
        h *= ratio;
    }
    if w < MIN_PIN_WIDTH || h < MIN_PIN_HEIGHT {
        let up = (MIN_PIN_WIDTH / w).max(MIN_PIN_HEIGHT / h).min(3.0);
        if w * up <= max_w && h * up <= max_h {
            w *= up;
            h *= up;
        }
    }
    (
        w.clamp(MIN_PIN_WIDTH, MAX_PIN_WIDTH).round(),
        h.clamp(MIN_PIN_HEIGHT, MAX_PIN_HEIGHT).round(),
    )
}

fn clamp_pin_resize(width: f64, height: f64) -> Result<(f64, f64), String> {
    if !width.is_finite() || !height.is_finite() {
        return Err("贴图尺寸无效".to_string());
    }
    Ok((
        width.clamp(MIN_PIN_WIDTH, MAX_PIN_WIDTH).round(),
        height.clamp(MIN_PIN_HEIGHT, MAX_PIN_HEIGHT).round(),
    ))
}

fn ensure_pin_window(window: &WebviewWindow) -> Result<String, String> {
    let label = window.label().to_string();
    if !label.starts_with(PIN_LABEL_PREFIX) {
        return Err("仅贴图悬浮窗可执行该操作".to_string());
    }
    Ok(label)
}

fn monitor_logical_bounds(app: &AppHandle, fallback_window: &WebviewWindow) -> (f64, f64, f64) {
    let monitor = fallback_window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten());
    if let Some(monitor) = monitor {
        let sf = monitor.scale_factor();
        let size = monitor.work_area().size;
        return (
            sf,
            f64::from(size.width) / sf.max(1.0),
            f64::from(size.height) / sf.max(1.0),
        );
    }
    (1.0, 1440.0, 900.0)
}

#[tauri::command]
pub(crate) async fn pin_screenshot(
    window: WebviewWindow,
    manager: tauri::State<'_, ScreenshotPinManager>,
    data_url: String,
    title: Option<String>,
) -> Result<String, String> {
    let app = window.app_handle().clone();
    let _work = keep_native_work(&app);

    let decoded_info =
        tokio::task::spawn_blocking(move || -> Result<(String, u32, u32), String> {
            let bytes = png_bytes(&data_url)?;
            let image = decode_png(&bytes)?;
            let (width, height) = image.dimensions();
            Ok((data_url, width, height))
        })
        .await
        .map_err(|error| format!("读取贴图数据失败: {error}"))??;

    let (validated_data_url, width, height) = decoded_info;
    let clean_title = title
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| value.chars().take(48).collect::<String>())
        .unwrap_or_else(|| "DtKit 贴图".to_string());

    let sequence = manager.next_label.fetch_add(1, Ordering::Relaxed) + 1;
    let label = format!("{PIN_LABEL_PREFIX}{sequence}");

    {
        let mut pins = manager
            .pins
            .lock()
            .map_err(|_| "贴图状态不可用".to_string())?;
        if pins.len() >= MAX_PINNED_COUNT {
            return Err(format!(
                "置顶贴图数量已达上限（{MAX_PINNED_COUNT} 张），请先关闭部分贴图"
            ));
        }
        pins.insert(
            label.clone(),
            PinnedShot {
                data_url: validated_data_url,
                width,
                height,
                title: clean_title.clone(),
                always_on_top: true,
                opacity: 1.0,
            },
        );
    }

    let (sf, mon_w, mon_h) = monitor_logical_bounds(&app, &window);
    let (init_w, init_h) = clamp_initial_size(width, height, sf, mon_w, mon_h);

    let build_result =
        WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("screenshot-pin.html".into()))
            .title(&clean_title)
            .decorations(false)
            .transparent(true)
            .resizable(true)
            .minimizable(false)
            .maximizable(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .shadow(false)
            .inner_size(init_w, init_h)
            .min_inner_size(MIN_PIN_WIDTH, MIN_PIN_HEIGHT)
            .center()
            .build();

    if let Err(error) = build_result {
        manager.release_window(&label);
        return Err(format!("创建贴图悬浮窗失败: {error}"));
    }

    Ok(label)
}

#[tauri::command]
pub(crate) fn get_screenshot_pin_data(
    window: WebviewWindow,
    manager: tauri::State<'_, ScreenshotPinManager>,
) -> Result<PinnedShotPayload, String> {
    let label = ensure_pin_window(&window)?;
    let (sf, mon_w, mon_h) = monitor_logical_bounds(window.app_handle(), &window);
    let pins = manager
        .pins
        .lock()
        .map_err(|_| "贴图状态不可用".to_string())?;
    let shot = pins
        .get(&label)
        .ok_or_else(|| "贴图数据不存在或已关闭".to_string())?;
    let (initial_width, initial_height) =
        clamp_initial_size(shot.width, shot.height, sf, mon_w, mon_h);
    Ok(PinnedShotPayload {
        label,
        data_url: shot.data_url.clone(),
        width: shot.width,
        height: shot.height,
        title: shot.title.clone(),
        always_on_top: shot.always_on_top,
        opacity: shot.opacity,
        initial_width,
        initial_height,
    })
}

#[tauri::command]
pub(crate) fn set_screenshot_pin_always_on_top(
    window: WebviewWindow,
    manager: tauri::State<'_, ScreenshotPinManager>,
    always_on_top: bool,
) -> Result<bool, String> {
    let label = ensure_pin_window(&window)?;
    window
        .set_always_on_top(always_on_top)
        .map_err(|error| format!("切换贴图置顶状态失败: {error}"))?;
    if let Ok(mut pins) = manager.pins.lock() {
        if let Some(shot) = pins.get_mut(&label) {
            shot.always_on_top = always_on_top;
        }
    }
    Ok(always_on_top)
}

#[tauri::command]
pub(crate) fn set_screenshot_pin_opacity(
    window: WebviewWindow,
    manager: tauri::State<'_, ScreenshotPinManager>,
    opacity: f64,
) -> Result<f64, String> {
    let label = ensure_pin_window(&window)?;
    let clamped = clamp_opacity(opacity);
    if let Ok(mut pins) = manager.pins.lock() {
        if let Some(shot) = pins.get_mut(&label) {
            shot.opacity = clamped;
        }
    }
    Ok(clamped)
}

#[tauri::command]
pub(crate) fn set_screenshot_pin_size(
    window: WebviewWindow,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let _label = ensure_pin_window(&window)?;
    let (w, h) = clamp_pin_resize(width, height)?;
    window
        .set_size(LogicalSize::new(w, h))
        .map_err(|error| format!("调整贴图尺寸失败: {error}"))
}

#[tauri::command]
pub(crate) fn close_screenshot_pin(
    window: WebviewWindow,
    manager: tauri::State<'_, ScreenshotPinManager>,
) -> Result<(), String> {
    let label = ensure_pin_window(&window)?;
    manager.release_window(&label);
    window
        .close()
        .map_err(|error| format!("关闭贴图失败: {error}"))
}

#[cfg(test)]
mod tests {
    use super::{clamp_initial_size, clamp_opacity, PinnedShot, ScreenshotPinManager};

    #[test]
    fn initial_size_preserves_aspect_within_monitor_bounds() {
        let (w, h) = clamp_initial_size(2560, 1440, 1.0, 1920.0, 1080.0);
        assert!(w <= 1920.0 * 0.78 + 1.0);
        assert!(h <= 1080.0 * 0.78 + 1.0);
        assert!(((w / h) - (16.0 / 9.0)).abs() < 0.03);
    }

    #[test]
    fn opacity_and_zoom_clamping_stays_within_safe_range() {
        assert!((clamp_opacity(0.05) - 0.25).abs() < f64::EPSILON);
        assert!((clamp_opacity(2.5) - 1.0).abs() < f64::EPSILON);
        assert!((clamp_opacity(f64::NAN) - 1.0).abs() < f64::EPSILON);
        let (min_w, min_h) = clamp_initial_size(16, 16, 1.0, 1440.0, 900.0);
        assert!(min_w >= 140.0 && min_h >= 96.0);
    }

    #[test]
    fn pin_manager_inserts_tracks_and_releases_windows() {
        let manager = ScreenshotPinManager::default();
        manager.pins.lock().unwrap().insert(
            "screenshot-pin-1".into(),
            PinnedShot {
                data_url: "data:image/png;base64,AA==".into(),
                width: 320,
                height: 200,
                title: "test".into(),
                always_on_top: true,
                opacity: 1.0,
            },
        );
        assert_eq!(manager.pins.lock().unwrap().len(), 1);
        manager.release_window("screenshot-pin-1");
        assert!(manager.pins.lock().unwrap().is_empty());
    }
}
