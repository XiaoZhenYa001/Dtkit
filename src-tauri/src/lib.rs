// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

// 桌面整理模块
mod alarm_scheduler;
mod desktop;
mod file_output;
mod infrastructure;
mod path_safety;
mod system_actions;

use alarm_scheduler::{
    ack_missed_alarm_triggers, create_quick_countdown, stop_background_alarm_audio,
    sync_alarm_tasks, take_missed_alarm_triggers, AlarmScheduler,
};
use desktop::commands::*;
use desktop::hotzone::{
    get_hotzone_pos, is_hotzone_running, stop_hotzone_monitor, update_hotzone_pos,
    update_panel_bounds, HotZoneConfig, HotZoneMonitor,
};
use desktop::space::{
    desktop_space_hide, desktop_space_ready, desktop_space_show, get_desktop_organizer_mode,
    set_desktop_organizer_mode, DesktopSpaceManager,
};
use desktop::space_settings::{get_desktop_space_settings, update_desktop_space_settings};
use file_output::write_qr_code;
use infrastructure::autostart::{get_autostart_status, set_autostart_enabled};
use infrastructure::cleanup::{
    get_cleanup_status, restore_latest_cleanup, run_storage_cleanup, schedule_automatic_cleanup,
    set_automatic_cleanup_enabled, set_cleanup_retention_days, CleanupManager,
};
use infrastructure::clipboard_puzzle::{
    puzzle_asset, puzzle_close, puzzle_collect, puzzle_copy, puzzle_copy_text, puzzle_edit,
    puzzle_get, puzzle_import_content, puzzle_import_image, puzzle_open, puzzle_open_url,
    puzzle_output, puzzle_overview, puzzle_remove, puzzle_retention, puzzle_take_clipboard,
    PuzzleManager,
};
use infrastructure::context_menu::{
    scan_context_menu_items, set_context_menu_enabled, ContextMenuManager,
};
use infrastructure::file_batch::{
    collect_file_batch_sources, get_file_batch_status, preview_file_batch, restore_file_batch,
    start_file_batch,
};
use infrastructure::jobs::{cancel_job, get_jobs, JobManager};
use infrastructure::launch::{create_tool_launcher, LaunchRuntime, LaunchTarget};
use infrastructure::memos::{
    create_memo, delete_memo_permanently, list_memos, set_memo_state, update_memo, MemoManager,
};
use infrastructure::palette::{open_local_search_result, search_local_files, LocalSearchManager};
use infrastructure::passwords::{
    audit_password_security, commit_password_import, copy_password, copy_password_field,
    discard_password_import, empty_password_trash, export_password_entries, get_password_detail,
    get_password_entry_for_edit, get_password_overview, get_password_settings, list_passwords,
    open_password_url, preview_password_import, remove_password_entry, restore_password_entry,
    save_password_entry, set_password_favorite, set_password_settings,
    update_password_import_entry, PasswordVaultManager,
};
use infrastructure::quick_host::{
    dismiss_quick_host, open_quick_host, touch_quick_host_activity, QuickHostManager,
};
use infrastructure::region_mirror::{
    control_region_mirror, list_region_mirrors, start_region_mirror, RegionMirrorManager,
};
use infrastructure::resources::{
    get_resource_policy, get_resource_snapshot, release_idle_resources, set_minimize_mode,
    set_resource_policy, MinimizeMode, ResourceGovernor,
};
use infrastructure::screen_color_picker::{
    cancel_screen_color_pick, finish_screen_color_pick, get_screen_color_pick_capture,
    start_screen_color_pick, ScreenColorPickerManager,
};
use infrastructure::screenshot::{
    cancel_screen_region_capture, finish_screen_region_capture, get_screen_region_capture,
    save_annotated_screenshot, start_screen_region_capture, ScreenRegionCaptureManager,
};
use infrastructure::screenshot_content::{copy_screenshot_to_clipboard, recognize_screenshot_text};
use infrastructure::shortcuts::{
    get_shortcut_bindings, handle_shortcut, remove_shortcut_binding, replace_shortcut_bindings,
    upsert_shortcut_binding, ShortcutRegistry,
};
use infrastructure::snippets::{delete_snippet, save_snippet, search_snippets, SnippetManager};
use infrastructure::software_analysis::{
    analyze_software_space, cancel_software_analysis, list_installed_software,
    release_software_analysis, reveal_software_location, SoftwareAnalysisManager,
};
use infrastructure::sticky_notes::{
    close_sticky_note, create_sticky_note, delete_sticky_note, get_sticky_note,
    import_sticky_notes, list_sticky_notes, open_sticky_note, restore_sticky_note,
    save_sticky_note, set_sticky_note_collapsed, set_sticky_notes_visible, trash_sticky_note,
    StickyNoteManager,
};
use infrastructure::storage::{
    get_storage_layout, get_storage_usage, migrate_storage_root, StorageManager,
};
use infrastructure::system_assistant::{
    add_system_startup_item, adopt_system_startup_backups, create_system_startup_recovery,
    forget_system_startup_backup, open_system_startup_folder, open_system_startup_settings,
    reveal_system_startup_item, scan_system_startup_items, set_system_startup_enabled,
    SystemAssistantManager,
};
use infrastructure::timetable::{
    close_timetable_widget, open_timetable_widget, pin_timetable_widget,
};
use infrastructure::tool_modules::{
    get_tool_module_settings, set_tool_module_enabled, ToolModuleManager,
};
use infrastructure::transfer_station::{
    export_transfer_item, get_lan_share, import_transfer_files, list_transfer_items,
    open_transfer_item, remove_transfer_item, restore_transfer_item,
    schedule_transfer_expiry_check, start_lan_share, stop_lan_share, TransferStationManager,
};
use infrastructure::whiteboard::{
    discard_whiteboard_draft, get_whiteboard_thumbnail, list_whiteboards, load_whiteboard,
    release_whiteboard_edit, save_whiteboard, save_whiteboard_draft, take_over_whiteboard_edit,
    WhiteboardEditManager,
};
use system_actions::{
    lock_screen, open_project_page, open_release_page, run_program, schedule_shutdown,
};

static APP_SUSPENDED: AtomicBool = AtomicBool::new(false);
static DEEP_SLEEP_CLOSING: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MainWindowCloseBehavior {
    HideToTray,
    DestroyWebview,
}

fn main_window_close_behavior(mode: MinimizeMode) -> MainWindowCloseBehavior {
    match mode {
        MinimizeMode::Standard | MinimizeMode::Efficient => MainWindowCloseBehavior::HideToTray,
        MinimizeMode::Deep => MainWindowCloseBehavior::DestroyWebview,
    }
}

fn emit_main_power_state(app: &AppHandle, suspended: bool, closing: bool) {
    if suspended {
        app.state::<SoftwareAnalysisManager>().cancel_window("main");
    }
    let mode = app.state::<ResourceGovernor>().mode();
    let _ = app.emit_to(
        "main",
        "app-power-state",
        serde_json::json!({
            "suspended": suspended,
            "mode": mode,
            "closing": closing
        }),
    );
}

#[cfg(target_os = "windows")]
fn set_webview_memory_target(window: &WebviewWindow, low_memory: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows_webview2::core::Interface;

    let _ = window.with_webview(move |platform_webview| {
        let controller = platform_webview.controller();
        let result = unsafe {
            controller
                .CoreWebView2()
                .and_then(|webview| webview.cast::<ICoreWebView2_19>())
                .and_then(|webview| {
                    webview.SetMemoryUsageTargetLevel(if low_memory {
                        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
                    } else {
                        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
                    })
                })
        };

        if let Err(error) = result {
            eprintln!("[PowerLifecycle] 设置 WebView2 内存目标失败: {error}");
        }
    });
}

#[cfg(not(target_os = "windows"))]
fn set_webview_memory_target(_window: &WebviewWindow, _low_memory: bool) {}

fn ensure_desktop_organizer_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window("desktop-organizer") {
        return Ok(window);
    }

    let window = WebviewWindowBuilder::new(
        app,
        "desktop-organizer",
        WebviewUrl::App("desktop-organizer/index.html".into()),
    )
    .title("桌面整理")
    .disable_drag_drop_handler()
    .inner_size(550.0, 450.0)
    .min_inner_size(400.0, 300.0)
    .resizable(true)
    .transparent(false)
    .decorations(false)
    .always_on_top(true)
    .visible(false)
    .skip_taskbar(true)
    .shadow(false)
    .build()
    .map_err(|error| format!("创建桌面整理窗口失败: {error}"))?;
    position_desktop_organizer_at_top_right(&window)?;
    Ok(window)
}

fn fit_window_rect(
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    monitor_position: PhysicalPosition<i32>,
    monitor_size: PhysicalSize<u32>,
    margin: u32,
) -> (PhysicalPosition<i32>, PhysicalSize<u32>) {
    let max_width = monitor_size
        .width
        .saturating_sub(margin.saturating_mul(2))
        .max(1);
    let max_height = monitor_size
        .height
        .saturating_sub(margin.saturating_mul(2))
        .max(1);
    let fitted_size = PhysicalSize::new(size.width.min(max_width), size.height.min(max_height));
    let min_x = monitor_position.x.saturating_add(margin as i32);
    let min_y = monitor_position.y.saturating_add(margin as i32);
    let max_x = monitor_position
        .x
        .saturating_add(monitor_size.width as i32)
        .saturating_sub(fitted_size.width as i32)
        .saturating_sub(margin as i32)
        .max(min_x);
    let max_y = monitor_position
        .y
        .saturating_add(monitor_size.height as i32)
        .saturating_sub(fitted_size.height as i32)
        .saturating_sub(margin as i32)
        .max(min_y);
    (
        PhysicalPosition::new(
            position.x.clamp(min_x, max_x),
            position.y.clamp(min_y, max_y),
        ),
        fitted_size,
    )
}

fn organizer_monitor(window: &WebviewWindow) -> Result<tauri::Monitor, String> {
    window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or_else(|| "无法获取桌面整理所在显示器".to_string())
}

fn fit_desktop_organizer_to_screen(window: &WebviewWindow) -> Result<(), String> {
    let monitor = organizer_monitor(window)?;
    let position = window
        .outer_position()
        .map_err(|error| format!("读取桌面整理位置失败: {error}"))?;
    let size = window
        .outer_size()
        .map_err(|error| format!("读取桌面整理尺寸失败: {error}"))?;
    let (position, size) =
        fit_window_rect(position, size, *monitor.position(), *monitor.size(), 12);
    window
        .set_size(size)
        .map_err(|error| format!("调整桌面整理尺寸失败: {error}"))?;
    window
        .set_position(position)
        .map_err(|error| format!("调整桌面整理位置失败: {error}"))
}

fn position_desktop_organizer_at_top_right(window: &WebviewWindow) -> Result<(), String> {
    let monitor = organizer_monitor(window)?;
    let size = window
        .outer_size()
        .map_err(|error| format!("读取桌面整理尺寸失败: {error}"))?;
    let preferred = PhysicalPosition::new(
        monitor.position().x + monitor.size().width as i32 - size.width as i32 - 12,
        monitor.position().y + 12,
    );
    let (position, size) =
        fit_window_rect(preferred, size, *monitor.position(), *monitor.size(), 12);
    window
        .set_size(size)
        .map_err(|error| format!("调整桌面整理尺寸失败: {error}"))?;
    window
        .set_position(position)
        .map_err(|error| format!("设置桌面整理初始位置失败: {error}"))
}

fn ensure_main_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    let alarm_scheduler = app.state::<AlarmScheduler>();
    let _audio_transition = alarm_scheduler.begin_main_restore();
    app.state::<QuickHostManager>().restore_retained(app);
    if app.state::<LaunchRuntime>().enter_main() {
        start_main_services(app, false);
    }
    APP_SUSPENDED.store(false, Ordering::Relaxed);
    DEEP_SLEEP_CLOSING.store(false, Ordering::Relaxed);

    if let Some(window) = app.get_webview_window("main") {
        set_webview_memory_target(&window, false);
        // 先解除前端休眠状态，再显示窗口，避免入场动画停在透明首帧。
        emit_main_power_state(window.app_handle(), false, false);
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(window);
    }

    WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .disable_drag_drop_handler()
        .title("DtKit")
        .inner_size(1000.0, 600.0)
        .min_inner_size(760.0, 480.0)
        .build()
        .map_err(|error| format!("恢复 DtKit 主窗口失败: {error}"))
}

fn start_main_services(app: &AppHandle, windowless: bool) {
    if let Err(error) = app.state::<CleanupManager>().restore(app) {
        eprintln!("[CleanupManager] 忽略无效的已保存策略: {error}");
    }
    if let Err(error) = app.state::<ShortcutRegistry>().restore(app) {
        eprintln!("[ShortcutRegistry] 忽略无效的已保存配置: {error}");
    }
    schedule_automatic_cleanup(app);
    schedule_transfer_expiry_check(app);
    let alarm_app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = alarm_app
            .state::<AlarmScheduler>()
            .restore_saved_tasks(&alarm_app)
            .await
        {
            eprintln!("[AlarmScheduler] 忽略无效的已保存任务: {error}");
        }
    });
    // A standalone tool does not start unrelated desktop services. Resume the
    // saved desktop mode only once the full app is actually requested.
    if windowless {
        app.state::<DesktopSpaceManager>().resume_background(app);
    } else {
        app.state::<DesktopSpaceManager>().resume(app);
    }
}

fn launch_target(app: &AppHandle, target: LaunchTarget) -> Result<(), String> {
    match target {
        LaunchTarget::Main => ensure_main_window(app).map(|_| ()),
        LaunchTarget::Autostart => {
            if app.state::<LaunchRuntime>().enter_background() {
                APP_SUSPENDED.store(true, Ordering::Relaxed);
                start_main_services(app, true);
            }
            Ok(())
        }
        LaunchTarget::Tool(tool_id) => {
            if !app.state::<ToolModuleManager>().is_enabled(&tool_id) {
                return Err("该工具模块已停用".to_string());
            }
            let target = infrastructure::quick_host::QuickHostTarget::tool(tool_id)?;
            app.state::<QuickHostManager>()
                .open(app, target)
                .map(|_| ())
        }
    }
}

fn request_main_sleep(app: &AppHandle) {
    let token = app.state::<LaunchRuntime>().request_sleep();
    let _ = app.emit_to(
        "main",
        "main-sleep-request",
        serde_json::json!({ "token": token }),
    );
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        if app.state::<LaunchRuntime>().finish_sleep(token) {
            // No acknowledgement means drafts may not have reached durable storage.
            // Hide and suspend the existing WebView instead of discarding it.
            if let Some(window) = app.get_webview_window("main") {
                set_webview_memory_target(&window, true);
                let _ = window.hide();
            }
        }
    });
}

#[tauri::command]
fn sleep_main_window(window: WebviewWindow) -> Result<bool, String> {
    if window.label() != "main"
        && !window
            .label()
            .starts_with(infrastructure::quick_host::QUICK_HOST_LABEL_PREFIX)
    {
        return Err("当前窗口不能让主界面休眠".to_string());
    }
    let app = window.app_handle();
    if app.get_webview_window("main").is_none() {
        return Ok(false);
    }
    APP_SUSPENDED.store(true, Ordering::Relaxed);
    emit_main_power_state(app, true, true);
    request_main_sleep(app);
    Ok(true)
}

#[tauri::command]
fn main_sleep_ready(window: WebviewWindow, token: u64, ready: bool) -> Result<(), String> {
    if window.label() != "main" {
        return Err("只有主窗口可以确认主界面休眠".to_string());
    }
    let app = window.app_handle();
    if !app.state::<LaunchRuntime>().finish_sleep(token) {
        return Ok(()); // A restored/newer window invalidated this old response.
    }
    if ready {
        window
            .state::<PasswordVaultManager>()
            .release_cached_index();
        DEEP_SLEEP_CLOSING.store(true, Ordering::Relaxed);
        window.close().map_err(|error| {
            DEEP_SLEEP_CLOSING.store(false, Ordering::Relaxed);
            error.to_string()
        })
    } else {
        set_webview_memory_target(&window, true);
        window.hide().map_err(|error| error.to_string())
    }
}

fn setup_tray(app: &mut tauri::App) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "show-main", "显示 DtKit", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &quit_item])?;
    let mut builder = TrayIconBuilder::with_id("dtkit-tray")
        .tooltip("DtKit")
        .menu(&menu)
        .show_menu_on_left_click(false);

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

// 哈希计算相关
use md5::Md5;
use sha1::Sha1;
use sha2::{Digest, Sha256, Sha512};

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

// ============================================
// 哈希计算相关命令
// ============================================

/// 计算文本的哈希值
#[tauri::command]
fn calculate_text_hash(
    text: String,
    algorithms: Vec<String>,
    uppercase: bool,
) -> Result<HashMap<String, String>, String> {
    let mut results = HashMap::new();
    let bytes = text.as_bytes();

    for algo in algorithms {
        let hash = match algo.to_lowercase().as_str() {
            "md5" => {
                let mut hasher = Md5::new();
                hasher.update(bytes);
                hex::encode(hasher.finalize())
            }
            "sha1" | "sha-1" => {
                let mut hasher = Sha1::new();
                hasher.update(bytes);
                hex::encode(hasher.finalize())
            }
            "sha256" | "sha-256" => {
                let mut hasher = Sha256::new();
                hasher.update(bytes);
                hex::encode(hasher.finalize())
            }
            "sha512" | "sha-512" => {
                let mut hasher = Sha512::new();
                hasher.update(bytes);
                hex::encode(hasher.finalize())
            }
            _ => continue,
        };

        let hash = if uppercase { hash.to_uppercase() } else { hash };
        results.insert(algo, hash);
    }

    Ok(results)
}

/// 计算文件的哈希值（支持大文件流式处理）
#[tauri::command]
async fn calculate_file_hash(
    app: AppHandle,
    file_path: String,
    algorithms: Vec<String>,
    uppercase: bool,
    task_id: String,
) -> Result<HashMap<String, String>, String> {
    let path = Path::new(&file_path);
    if !path.exists() {
        return Err("文件不存在".to_string());
    }

    let file = File::open(path).map_err(|e| format!("无法打开文件: {}", e))?;
    let file_size = file.metadata().map_err(|e| e.to_string())?.len();
    let mut reader = BufReader::new(file);

    // 初始化所有需要的 hasher
    let mut md5_hasher: Option<Md5> = None;
    let mut sha1_hasher: Option<Sha1> = None;
    let mut sha256_hasher: Option<Sha256> = None;
    let mut sha512_hasher: Option<Sha512> = None;

    for algo in &algorithms {
        match algo.to_lowercase().as_str() {
            "md5" => md5_hasher = Some(Md5::new()),
            "sha1" | "sha-1" => sha1_hasher = Some(Sha1::new()),
            "sha256" | "sha-256" => sha256_hasher = Some(Sha256::new()),
            "sha512" | "sha-512" => sha512_hasher = Some(Sha512::new()),
            _ => {}
        }
    }

    // 流式读取文件
    let mut buffer = [0u8; 65536]; // 64KB 缓冲区
    let mut total_read: u64 = 0;
    let mut last_progress: u64 = 0;

    loop {
        let bytes_read = reader
            .read(&mut buffer)
            .map_err(|e| format!("读取文件失败: {}", e))?;
        if bytes_read == 0 {
            break;
        }

        let chunk = &buffer[..bytes_read];

        // 更新所有 hasher
        if let Some(ref mut h) = md5_hasher {
            h.update(chunk);
        }
        if let Some(ref mut h) = sha1_hasher {
            h.update(chunk);
        }
        if let Some(ref mut h) = sha256_hasher {
            h.update(chunk);
        }
        if let Some(ref mut h) = sha512_hasher {
            h.update(chunk);
        }

        total_read += bytes_read as u64;

        // 每 1MB 发送一次进度更新
        if total_read - last_progress > 1048576 || total_read == file_size {
            let progress = if file_size > 0 {
                (total_read as f64 / file_size as f64) * 100.0
            } else {
                100.0
            };
            let _ = app.emit(
                "hash-progress",
                serde_json::json!({
                    "taskId": task_id,
                    "progress": progress,
                    "bytesProcessed": total_read,
                    "totalBytes": file_size
                }),
            );
            last_progress = total_read;
        }
    }

    // 收集结果
    let mut results = HashMap::new();

    for algo in algorithms {
        let hash = match algo.to_lowercase().as_str() {
            "md5" => md5_hasher.take().map(|h| hex::encode(h.finalize())),
            "sha1" | "sha-1" => sha1_hasher.take().map(|h| hex::encode(h.finalize())),
            "sha256" | "sha-256" => sha256_hasher.take().map(|h| hex::encode(h.finalize())),
            "sha512" | "sha-512" => sha512_hasher.take().map(|h| hex::encode(h.finalize())),
            _ => None,
        };

        if let Some(h) = hash {
            let h = if uppercase { h.to_uppercase() } else { h };
            results.insert(algo, h);
        }
    }

    Ok(results)
}

// ============================================
// 闹钟音频文件管理
// ============================================

#[derive(Serialize, Deserialize)]
struct AudioFileInfo {
    name: String,
    path: String,
    size: u64,
}

/// 扫描托管数据目录中的 Kits/Alarm 音频文件夹
#[tauri::command]
fn scan_audio_files(app: AppHandle) -> Result<Vec<AudioFileInfo>, String> {
    let alarms = app.state::<AlarmScheduler>();
    let _guard = alarms.migration_guard()?;
    let audio_dir = app.state::<StorageManager>().layout()?.kits.join("Alarm");

    if let Err(error) = infrastructure::alarm_tones::ensure_builtin_tones(&audio_dir) {
        // A read-only directory may still contain playable user-provided audio.
        eprintln!("[Alarm] 内置提示音不可写: {error}");
    }

    let mut audio_files = Vec::new();

    // 支持的音频格式
    let supported_extensions = ["wav", "mp3", "ogg", "m4a"];

    // 读取目录
    let entries = fs::read_dir(&audio_dir).map_err(|e| format!("读取音频目录失败: {}", e))?;

    for entry in entries.flatten() {
        let path = entry.path();

        // 只处理文件
        if path.is_file() {
            if let Some(ext) = path.extension() {
                let extension = ext.to_string_lossy().to_ascii_lowercase();

                // 检查是否为支持的音频格式
                if supported_extensions.contains(&extension.as_str()) {
                    let metadata = entry
                        .metadata()
                        .map_err(|e| format!("读取文件元数据失败: {}", e))?;

                    let file_name = path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("未知文件")
                        .to_string();

                    audio_files.push(AudioFileInfo {
                        name: file_name,
                        path: path.to_string_lossy().to_string(),
                        size: metadata.len(),
                    });
                }
            }
        }
    }

    // 按文件名排序
    audio_files.sort_by(|a, b| a.name.cmp(&b.name));

    Ok(audio_files)
}

/// 打开音频文件夹
#[tauri::command]
fn open_audio_folder(app: AppHandle) -> Result<(), String> {
    let audio_dir = app.state::<StorageManager>().layout()?.kits.join("Alarm");

    // 如果目录不存在，创建它
    if !audio_dir.exists() {
        fs::create_dir_all(&audio_dir).map_err(|e| format!("创建音频目录失败: {}", e))?;
    }

    // 使用Windows资源管理器打开文件夹
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg(audio_dir.to_string_lossy().to_string())
            .spawn()
            .map_err(|e| format!("打开文件夹失败: {}", e))?;
    }

    #[cfg(not(target_os = "windows"))]
    {
        return Err("此功能仅支持Windows系统".to_string());
    }

    Ok(())
}

/// 打开文件所在目录
#[tauri::command]
fn open_file_location(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .args(["/select,", &path])
            .spawn()
            .map_err(|e| format!("打开目录失败: {}", e))?;
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .args(["-R", &path])
            .spawn()
            .map_err(|e| format!("打开目录失败: {}", e))?;
    }

    #[cfg(target_os = "linux")]
    {
        if let Some(parent) = Path::new(&path).parent() {
            Command::new("xdg-open")
                .arg(parent)
                .spawn()
                .map_err(|e| format!("打开目录失败: {}", e))?;
        }
    }

    Ok(())
}

/// 打开文件
#[tauri::command]
fn open_file(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", "", &path])
            .spawn()
            .map_err(|e| format!("打开文件失败: {}", e))?;
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("打开文件失败: {}", e))?;
    }

    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("打开文件失败: {}", e))?;
    }

    Ok(())
}

// 桌面整理热区监听启动命令
#[tauri::command]
fn start_hotzone_monitor(app: AppHandle) -> Result<(), String> {
    // A persisted desktop-space choice must never revive the classic hot zone,
    // including an old frontend waking after main-window deep sleep.
    if !app.state::<DesktopSpaceManager>().classic_allowed() {
        return Ok(());
    }
    // 如果已经在运行，不要重复启动
    if is_hotzone_running() {
        return Ok(());
    }

    let config = HotZoneConfig::default();
    let monitor = HotZoneMonitor::new(config);

    let app_handle = app.clone();
    monitor.start(move |show| {
        if show {
            // The monitor runs on its own thread. Create and operate the lazy
            // organizer WebView on Tauri's UI thread only after a real trigger.
            let ui_app = app_handle.clone();
            let _ = app_handle.run_on_main_thread(move || {
                if !is_hotzone_running() || !ui_app.state::<DesktopSpaceManager>().classic_allowed()
                {
                    return;
                }
                if let Ok(window) = ensure_desktop_organizer_window(&ui_app) {
                    if !desktop::classic_motion::is_transitioning(&window) {
                        if let Ok(monitor) = organizer_monitor(&window) {
                            let monitor_pos = monitor.position();
                            let scale_factor = monitor.scale_factor();
                            let margin_top = (10.0 * scale_factor) as i32;
                            let (stored_x, _stored_width) = get_hotzone_pos();
                            if stored_x >= 0 {
                                let panel_y = monitor_pos.y + margin_top;
                                let _ =
                                    window.set_position(PhysicalPosition::new(stored_x, panel_y));
                            }
                        }
                        let _ = fit_desktop_organizer_to_screen(&window);
                    }
                    if let (Ok(position), Ok(size)) = (window.outer_position(), window.outer_size())
                    {
                        update_hotzone_pos(position.x, size.width as i32);
                        update_panel_bounds(
                            position.x,
                            position.y,
                            size.width as i32,
                            size.height as i32,
                        );
                    }
                    let _ = ui_app
                        .state::<DesktopSpaceManager>()
                        .show_classic_if_allowed(&window);
                }
            });
        } else {
            let ui_app = app_handle.clone();
            let _ = app_handle.run_on_main_thread(move || {
                if let Some(window) = ui_app.get_webview_window("desktop-organizer") {
                    if APP_SUSPENDED.load(Ordering::Relaxed) {
                        let _ = window.close();
                    } else {
                        let _ = desktop::classic_motion::set_visible(&window, false);
                    }
                }
            });
        }
    });

    Ok(())
}

// 更新热区位置（从前端调用）
#[tauri::command]
fn update_hotzone_position(
    x: i32,
    width: i32,
    y: Option<i32>,
    height: Option<i32>,
) -> Result<(), String> {
    update_hotzone_pos(x, width);
    if let (Some(y), Some(height)) = (y, height) {
        update_panel_bounds(x, y, width, height);
    }
    Ok(())
}

#[tauri::command]
fn clamp_desktop_organizer_window(app: AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("desktop-organizer")
        .ok_or_else(|| "桌面整理窗口尚未创建".to_string())?;
    fit_desktop_organizer_to_screen(&window)
}

// 停止桌面整理热区监听
#[tauri::command]
fn stop_hotzone(app: AppHandle) -> Result<(), String> {
    desktop::hotzone::set_user_interacting(false);
    stop_hotzone_monitor();
    if let Some(window) = app.get_webview_window("desktop-organizer") {
        desktop::classic_motion::cancel(&window);
        let _ = window.close();
    }
    Ok(())
}

// 检查热区监听状态
#[tauri::command]
fn get_hotzone_status() -> bool {
    is_hotzone_running()
}

// 显示/隐藏桌面整理窗口
#[tauri::command]
async fn toggle_desktop_organizer(app: AppHandle, show: bool) -> Result<(), String> {
    if !app.state::<DesktopSpaceManager>().classic_allowed() {
        return Ok(());
    }
    if show {
        let window = ensure_desktop_organizer_window(&app)?;
        if !desktop::classic_motion::is_transitioning(&window) {
            fit_desktop_organizer_to_screen(&window)?;
        }
        desktop::space::show_classic_window(&app, window).await?;
    } else if let Some(window) = app.get_webview_window("desktop-organizer") {
        desktop::hotzone::set_user_interacting(false);
        if APP_SUSPENDED.load(Ordering::Relaxed) {
            window.close().map_err(|e| e.to_string())?;
        } else {
            desktop::classic_motion::request_visible(window, false).await?;
        }
    }
    Ok(())
}

#[tauri::command]
fn set_classic_motion_preferences(
    window: WebviewWindow,
    reduced_motion: bool,
    ready: Option<bool>,
) -> Result<(), String> {
    if !["main", "desktop-organizer"].contains(&window.label()) {
        return Err("此窗口不能更改分类侧栏动效".into());
    }
    desktop::classic_motion::set_reduced_motion(reduced_motion);
    if ready == Some(true) && window.label() == "desktop-organizer" {
        desktop::classic_motion::mark_ready(&window);
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let arguments = std::env::args().skip(1).collect::<Vec<_>>();
    let initial_target = match LaunchTarget::parse(&arguments) {
        Ok(target) => target,
        Err(error) => {
            eprintln!("[Launch] {error}");
            return;
        }
    };
    tauri::Builder::default()
        // 必须最先注册：第二个进程只负责唤醒现有窗口，不初始化托盘、快捷键或 WebView。
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let result = LaunchTarget::parse(&args.into_iter().skip(1).collect::<Vec<_>>())
                .and_then(|target| launch_target(app, target));
            if let Err(error) = result {
                eprintln!("[SingleInstance] 启动请求失败: {error}");
            }
        }))
        .manage(LaunchRuntime::default())
        .manage(AlarmScheduler::default())
        .manage(DesktopSpaceManager::default())
        .manage(StorageManager::default())
        .manage(CleanupManager::default())
        .manage(JobManager::default())
        .manage(LocalSearchManager::default())
        .manage(TransferStationManager::default())
        .manage(ResourceGovernor::default())
        .manage(ShortcutRegistry::default())
        .manage(QuickHostManager::default())
        .manage(ScreenColorPickerManager::default())
        .manage(ScreenRegionCaptureManager::default())
        .manage(RegionMirrorManager::default())
        .manage(WhiteboardEditManager::default())
        .manage(PuzzleManager::default())
        .manage(PasswordVaultManager::default())
        .manage(SnippetManager::default())
        .manage(StickyNoteManager::default())
        .manage(MemoManager::default())
        .manage(SystemAssistantManager::default())
        .manage(SoftwareAnalysisManager::default())
        .manage(ContextMenuManager::default())
        .manage(ToolModuleManager::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    handle_shortcut(app, shortcut, event.state());
                })
                .build(),
        )
        .setup(move |app| {
            setup_tray(app)?;
            app.state::<StorageManager>()
                .initialize(app.handle())
                .map_err(std::io::Error::other)?;
            app.state::<JobManager>()
                .initialize_launch_lifecycle(app.handle());
            if let Err(error) = app.state::<ResourceGovernor>().restore(app.handle()) {
                eprintln!("[ResourceGovernor] 忽略无效的已保存策略: {error}");
            }
            if let Err(error) = app.state::<ToolModuleManager>().restore(app.handle()) {
                eprintln!("[ToolModuleManager] 忽略无效的已保存配置: {error}");
            }
            if let Err(error) = app
                .state::<DesktopSpaceManager>()
                .restore_config(app.handle())
            {
                eprintln!("[DesktopSpace] 忽略无效的已保存配置: {error}");
            }
            launch_target(app.handle(), initial_target.clone()).map_err(std::io::Error::other)?;
            let _ = app; // 消除未使用警告
            Ok(())
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show-main" => {
                if let Err(error) = ensure_main_window(app) {
                    eprintln!("[PowerLifecycle] {error}");
                }
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|app, event| {
            let should_restore = matches!(
                event,
                TrayIconEvent::DoubleClick {
                    button: MouseButton::Left,
                    ..
                } | TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            );
            if should_restore {
                if let Err(error) = ensure_main_window(app) {
                    eprintln!("[PowerLifecycle] {error}");
                }
            }
        })
        .on_window_event(|window, event| {
            if matches!(
                event,
                tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed
            ) {
                window
                    .state::<ScreenColorPickerManager>()
                    .cancel_window(window.app_handle(), window.label());
                window
                    .state::<ScreenRegionCaptureManager>()
                    .cancel_window(window.app_handle(), window.label());
            }
            if matches!(event, tauri::WindowEvent::Destroyed) {
                window
                    .state::<SoftwareAnalysisManager>()
                    .cancel_window(window.label());
                window
                    .state::<PuzzleManager>()
                    .release_window(window.label());
                window
                    .state::<WhiteboardEditManager>()
                    .release_window(window.label());
                let app = window.app_handle().clone();
                tauri::async_runtime::spawn(infrastructure::launch::finish_tool_only_if_idle(app));
            }
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Resized(_)) {
                let minimized = window.is_minimized().unwrap_or(false);
                // A screenshot must keep this WebView alive and its taskbar
                // entry available even when deep-sleep minimize is enabled.
                if window
                    .state::<ScreenRegionCaptureManager>()
                    .preserve_taskbar_window(window.app_handle(), "main", minimized)
                {
                    return;
                }
                if minimized {
                    window
                        .state::<SoftwareAnalysisManager>()
                        .cancel_window("main");
                }
                let mode = window.state::<ResourceGovernor>().mode();
                let suspended = minimized && mode != MinimizeMode::Standard;
                let was_suspended = APP_SUSPENDED.swap(suspended, Ordering::Relaxed);
                if suspended != was_suspended {
                    emit_main_power_state(
                        window.app_handle(),
                        suspended,
                        minimized && mode == MinimizeMode::Deep,
                    );

                    if let Some(main_window) = window.app_handle().get_webview_window("main") {
                        set_webview_memory_target(
                            &main_window,
                            minimized && mode == MinimizeMode::Efficient,
                        );
                    }
                }

                if minimized {
                    if let Some(organizer_window) =
                        window.app_handle().get_webview_window("desktop-organizer")
                    {
                        if mode == MinimizeMode::Standard {
                            let _ = organizer_window.hide();
                        } else {
                            let _ = organizer_window.close();
                        }
                    }

                    if mode == MinimizeMode::Deep && suspended != was_suspended {
                        request_main_sleep(window.app_handle());
                    }
                }
            }

            // 右上角关闭只进入托盘；真正退出只允许由托盘菜单触发。
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                window
                    .state::<SoftwareAnalysisManager>()
                    .cancel_window(window.label());
                if window.label() == "desktop-organizer" {
                    desktop::hotzone::set_user_interacting(false);
                }
                if window.label() != "main" {
                    return;
                }
                // 深度休眠由最小化流程主动销毁 WebView，此时允许窗口正常关闭。
                if DEEP_SLEEP_CLOSING.swap(false, Ordering::Relaxed) {
                    return;
                }

                let mode = window.state::<ResourceGovernor>().mode();
                let close_behavior = main_window_close_behavior(mode);
                let suspended = mode != MinimizeMode::Standard;
                APP_SUSPENDED.store(suspended, Ordering::Relaxed);
                emit_main_power_state(window.app_handle(), suspended, mode == MinimizeMode::Deep);

                let app = window.app_handle();
                if mode == MinimizeMode::Standard {
                    if let Some(organizer_window) = app.get_webview_window("desktop-organizer") {
                        let _ = organizer_window.hide();
                    }
                } else if let Some(organizer_window) = app.get_webview_window("desktop-organizer") {
                    let _ = organizer_window.close();
                }

                if close_behavior == MainWindowCloseBehavior::DestroyWebview {
                    api.prevent_close();
                    request_main_sleep(app);
                    return;
                }

                api.prevent_close();
                if mode == MinimizeMode::Efficient {
                    if let Some(main_window) = app.get_webview_window("main") {
                        set_webview_memory_target(&main_window, true);
                    }
                }
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            ack_missed_alarm_triggers,
            get_autostart_status,
            infrastructure::sendinfo::sendinfo_component_status,
            infrastructure::sendinfo::open_sendinfo_component,
            set_autostart_enabled,
            create_tool_launcher,
            main_sleep_ready,
            sleep_main_window,
            list_sticky_notes,
            list_memos,
            create_memo,
            update_memo,
            set_memo_state,
            delete_memo_permanently,
            create_sticky_note,
            import_sticky_notes,
            get_sticky_note,
            save_sticky_note,
            open_sticky_note,
            close_sticky_note,
            set_sticky_note_collapsed,
            set_sticky_notes_visible,
            trash_sticky_note,
            restore_sticky_note,
            delete_sticky_note,
            open_timetable_widget,
            close_timetable_widget,
            pin_timetable_widget,
            start_region_mirror,
            list_region_mirrors,
            control_region_mirror,
            greet,
            write_qr_code,
            run_program,
            open_release_page,
            open_project_page,
            schedule_shutdown,
            lock_screen,
            calculate_text_hash,
            calculate_file_hash,
            open_file_location,
            open_file,
            scan_audio_files,
            open_audio_folder,
            sync_alarm_tasks,
            create_quick_countdown,
            search_local_files,
            open_local_search_result,
            take_missed_alarm_triggers,
            stop_background_alarm_audio,
            set_minimize_mode,
            get_storage_layout,
            get_storage_usage,
            migrate_storage_root,
            get_cleanup_status,
            set_automatic_cleanup_enabled,
            set_cleanup_retention_days,
            run_storage_cleanup,
            restore_latest_cleanup,
            collect_file_batch_sources,
            preview_file_batch,
            start_file_batch,
            get_file_batch_status,
            restore_file_batch,
            list_transfer_items,
            import_transfer_files,
            export_transfer_item,
            open_transfer_item,
            remove_transfer_item,
            restore_transfer_item,
            get_lan_share,
            start_lan_share,
            stop_lan_share,
            get_jobs,
            cancel_job,
            get_resource_policy,
            set_resource_policy,
            get_resource_snapshot,
            release_idle_resources,
            get_shortcut_bindings,
            upsert_shortcut_binding,
            remove_shortcut_binding,
            replace_shortcut_bindings,
            get_desktop_space_settings,
            update_desktop_space_settings,
            open_quick_host,
            dismiss_quick_host,
            touch_quick_host_activity,
            list_whiteboards,
            puzzle_overview,
            puzzle_open,
            puzzle_close,
            puzzle_edit,
            puzzle_copy,
            puzzle_remove,
            puzzle_retention,
            puzzle_collect,
            puzzle_take_clipboard,
            puzzle_import_image,
            puzzle_asset,
            puzzle_output,
            puzzle_copy_text,
            puzzle_get,
            puzzle_import_content,
            puzzle_open_url,
            load_whiteboard,
            save_whiteboard,
            save_whiteboard_draft,
            discard_whiteboard_draft,
            get_whiteboard_thumbnail,
            take_over_whiteboard_edit,
            release_whiteboard_edit,
            list_passwords,
            get_password_overview,
            get_password_detail,
            get_password_entry_for_edit,
            save_password_entry,
            remove_password_entry,
            restore_password_entry,
            empty_password_trash,
            export_password_entries,
            preview_password_import,
            update_password_import_entry,
            commit_password_import,
            discard_password_import,
            copy_password,
            copy_password_field,
            open_password_url,
            set_password_favorite,
            audit_password_security,
            get_password_settings,
            set_password_settings,
            scan_system_startup_items,
            scan_context_menu_items,
            list_installed_software,
            analyze_software_space,
            cancel_software_analysis,
            release_software_analysis,
            reveal_software_location,
            set_context_menu_enabled,
            set_system_startup_enabled,
            add_system_startup_item,
            forget_system_startup_backup,
            adopt_system_startup_backups,
            create_system_startup_recovery,
            open_system_startup_folder,
            reveal_system_startup_item,
            open_system_startup_settings,
            search_snippets,
            save_snippet,
            delete_snippet,
            start_screen_region_capture,
            cancel_screen_region_capture,
            get_screen_region_capture,
            finish_screen_region_capture,
            save_annotated_screenshot,
            copy_screenshot_to_clipboard,
            recognize_screenshot_text,
            start_screen_color_pick,
            cancel_screen_color_pick,
            get_screen_color_pick_capture,
            finish_screen_color_pick,
            get_tool_module_settings,
            set_tool_module_enabled,
            // 桌面整理命令
            desktop_scan,
            desktop_search,
            desktop_list_folder,
            desktop_open_file,
            desktop_preview_file,
            desktop_locate_file,
            desktop_rename_file,
            desktop_get_file_path,
            desktop_get_path,
            desktop_get_icon,
            desktop_list_apps,
            desktop_save_app,
            desktop_set_app_category,
            desktop_reset_app,
            desktop_open_app,
            desktop_locate_app,
            desktop_get_app_icon,
            get_desktop_organizer_mode,
            set_desktop_organizer_mode,
            desktop_space_ready,
            desktop_space_show,
            desktop_space_hide,
            start_hotzone_monitor,
            stop_hotzone,
            get_hotzone_status,
            toggle_desktop_organizer,
            set_classic_motion_preferences,
            update_hotzone_position,
            clamp_desktop_organizer_window,
            get_screen_bounds,
            set_user_interacting
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<DesktopSpaceManager>().shutdown();
            }
            if let tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } = event
            {
                if app.state::<LaunchRuntime>().is_tool_only() {
                    api.prevent_exit();
                    let app = app.clone();
                    tauri::async_runtime::spawn(infrastructure::launch::finish_tool_only_if_idle(
                        app,
                    ));
                } else {
                    // A full app launch is tray resident even when no WebView
                    // has ever been created, or the main WebView was destroyed.
                    api.prevent_exit();
                }
            }
        });
}

#[cfg(test)]
mod window_bounds_tests {
    use super::{fit_window_rect, main_window_close_behavior, MainWindowCloseBehavior};
    use crate::infrastructure::resources::MinimizeMode;
    use tauri::{PhysicalPosition, PhysicalSize};

    #[test]
    fn organizer_is_pulled_back_inside_a_small_primary_monitor() {
        let (position, size) = fit_window_rect(
            PhysicalPosition::new(1350, 10),
            PhysicalSize::new(550, 450),
            PhysicalPosition::new(0, 0),
            PhysicalSize::new(1366, 768),
            12,
        );

        assert_eq!(position, PhysicalPosition::new(804, 12));
        assert_eq!(size, PhysicalSize::new(550, 450));
    }

    #[test]
    fn organizer_supports_negative_monitor_origins_and_oversized_preferences() {
        let (position, size) = fit_window_rect(
            PhysicalPosition::new(-2100, -50),
            PhysicalSize::new(2200, 1200),
            PhysicalPosition::new(-1920, 0),
            PhysicalSize::new(1920, 1080),
            12,
        );

        assert_eq!(position, PhysicalPosition::new(-1908, 12));
        assert_eq!(size, PhysicalSize::new(1896, 1056));
    }

    #[test]
    fn close_behavior_keeps_every_mode_alive_in_the_tray() {
        assert_eq!(
            main_window_close_behavior(MinimizeMode::Standard),
            MainWindowCloseBehavior::HideToTray
        );
        assert_eq!(
            main_window_close_behavior(MinimizeMode::Efficient),
            MainWindowCloseBehavior::HideToTray
        );
        assert_eq!(
            main_window_close_behavior(MinimizeMode::Deep),
            MainWindowCloseBehavior::DestroyWebview
        );
    }
}
