//! The receiver is a separate executable. Registering these commands starts no worker or listener.
use std::path::PathBuf;
use tauri::{Manager, WebviewWindow};

fn executable(window: &WebviewWindow) -> Result<PathBuf, String> {
    let label = window.label();
    if label != "main" && !label.starts_with(super::quick_host::QUICK_HOST_LABEL_PREFIX) {
        return Err("此窗口不能管理手机连接组件".into());
    }
    executable_path(window.app_handle())
}
pub(crate) fn executable_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let installed = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("components/sendinfo-receiver.exe");
    if installed.is_file() {
        return Ok(installed);
    }
    #[cfg(debug_assertions)]
    {
        let local = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../components/sendinfo-receiver/target/release/sendinfo-receiver.exe");
        if local.is_file() {
            return Ok(local);
        }
    }
    Err("尚未安装手机连接组件，请先运行 npm run build:sendinfo 或使用包含组件的安装包".into())
}
#[tauri::command]
pub(crate) async fn sendinfo_component_status(
    window: WebviewWindow,
) -> Result<serde_json::Value, String> {
    let executable = match executable(&window) {
        Ok(path) => path,
        Err(message) => {
            return Ok(serde_json::json!({"installed":false,"running":false,"message":message}))
        }
    };
    tauri::async_runtime::spawn_blocking(move || {
        let mut command = std::process::Command::new(executable);
        command.arg("--status");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let output = command.output().map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err("读取组件状态失败".into());
        }
        let mut status: serde_json::Value =
            serde_json::from_slice(&output.stdout).map_err(|e| e.to_string())?;
        status["installed"] = true.into();
        Ok(status)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub(crate) async fn open_sendinfo_component(window: WebviewWindow) -> Result<(), String> {
    if !window
        .app_handle()
        .state::<super::tool_modules::ToolModuleManager>()
        .is_enabled("sendinfo")
    {
        return Err("手机连接入口已停用".into());
    }
    let executable = executable(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut command = std::process::Command::new(executable);
        command.arg("--open");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let output = command.output().map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err(
                "启动连接组件失败，请检查 %LOCALAPPDATA%\\DtKit\\SendInfo\\last-error.txt".into(),
            );
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
