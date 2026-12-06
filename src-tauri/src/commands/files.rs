use crate::alarm_scheduler::AlarmScheduler;
use crate::infrastructure::alarm_tones;
use crate::infrastructure::storage::StorageManager;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use std::process::Command;
use tauri::{AppHandle, Manager};

#[derive(Serialize, Deserialize)]
pub(crate) struct AudioFileInfo {
    pub(crate) name: String,
    pub(crate) path: String,
    pub(crate) size: u64,
}

/// 扫描托管数据目录中的 Kits/Alarm 音频文件夹
#[tauri::command]
pub(crate) async fn scan_audio_files(app: AppHandle) -> Result<Vec<AudioFileInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let alarms = app.state::<AlarmScheduler>();
        let _guard = alarms.migration_guard()?;
        let audio_dir = app.state::<StorageManager>().layout()?.kits.join("Alarm");

        if let Err(error) = alarm_tones::ensure_builtin_tones(&audio_dir) {
            // A read-only directory may still contain playable user-provided audio.
            eprintln!("[Alarm] 内置提示音不可写: {error}");
        }

        let mut audio_files = Vec::new();
        let supported_extensions = ["wav", "mp3", "ogg", "m4a"];
        let entries = fs::read_dir(&audio_dir).map_err(|e| format!("读取音频目录失败: {e}"))?;

        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                if let Some(ext) = path.extension() {
                    let extension = ext.to_string_lossy().to_ascii_lowercase();
                    if supported_extensions.contains(&extension.as_str()) {
                        let metadata = entry
                            .metadata()
                            .map_err(|e| format!("读取文件元数据失败: {e}"))?;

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

        audio_files.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(audio_files)
    })
    .await
    .map_err(|error| format!("扫描音频目录任务异常结束: {error}"))?
}

/// 打开音频文件夹
#[tauri::command]
pub(crate) async fn open_audio_folder(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let audio_dir = app.state::<StorageManager>().layout()?.kits.join("Alarm");
        if !audio_dir.exists() {
            fs::create_dir_all(&audio_dir).map_err(|e| format!("创建音频目录失败: {e}"))?;
        }

        #[cfg(target_os = "windows")]
        {
            Command::new("explorer")
                .arg(audio_dir.to_string_lossy().to_string())
                .spawn()
                .map_err(|e| format!("打开文件夹失败: {e}"))?;
            Ok(())
        }

        #[cfg(not(target_os = "windows"))]
        {
            Err("此功能仅支持Windows系统".to_string())
        }
    })
    .await
    .map_err(|error| format!("打开音频文件夹任务异常结束: {error}"))?
}

/// 打开文件所在目录
#[tauri::command]
pub(crate) async fn open_file_location(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if path.trim().is_empty() {
            return Err("文件路径不能为空".to_string());
        }

        #[cfg(target_os = "windows")]
        {
            Command::new("explorer")
                .args(["/select,", &path])
                .spawn()
                .map_err(|e| format!("打开目录失败: {e}"))?;
        }

        #[cfg(target_os = "macos")]
        {
            Command::new("open")
                .args(["-R", &path])
                .spawn()
                .map_err(|e| format!("打开目录失败: {e}"))?;
        }

        #[cfg(target_os = "linux")]
        {
            if let Some(parent) = Path::new(&path).parent() {
                Command::new("xdg-open")
                    .arg(parent)
                    .spawn()
                    .map_err(|e| format!("打开目录失败: {e}"))?;
            }
        }

        Ok(())
    })
    .await
    .map_err(|error| format!("打开目录任务异常结束: {error}"))?
}

/// 打开本地文件（直接通过系统默认关联打开，避免经过 cmd shell 解析）
#[tauri::command]
pub(crate) async fn open_file(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            return Err("文件路径不能为空".to_string());
        }
        let target = Path::new(trimmed);
        if !target.exists() {
            return Err("文件不存在".to_string());
        }
        opener::open(target).map_err(|e| format!("打开文件失败: {e}"))
    })
    .await
    .map_err(|error| format!("打开文件任务异常结束: {error}"))?
}
