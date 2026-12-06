//! The component owns its tray and one lazy native Win32 management window.
use crate::native_view::View;
use crate::{api::Shared, Control, Options};
use anyhow::Result;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;
use tao::{
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy},
    platform::run_return::EventLoopExtRunReturn,
};
use tray_icon::{
    menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem},
    Icon, MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent,
};

pub enum UiEvent {
    Ready(Shared, Control),
    Open(tokio::sync::oneshot::Sender<std::result::Result<(), String>>),
    PickFolder(tokio::sync::oneshot::Sender<std::result::Result<Option<String>, String>>),
    Tray(TrayIconEvent),
    Menu(MenuEvent),
    Stopped(std::result::Result<(), String>),
    Command(u64, u16, u16),
    Reply(
        u64,
        &'static str,
        std::result::Result<serde_json::Value, String>,
    ),
    FolderPicked(u64, u16, std::result::Result<Option<String>, String>),
}
pub type Proxy = EventLoopProxy<UiEvent>;
pub static WINDOW_OPEN: AtomicBool = AtomicBool::new(false);
const TITLE: &str = "SendInfo · 手机连接";
const ICON: &[u8] = include_bytes!("../assets/icon.rgba");
fn show(
    view: &mut Option<View>,
    target: &tao::event_loop::EventLoopWindowTarget<UiEvent>,
    app: &Shared,
    _control: &Control,
    runtime: &tokio::runtime::Runtime,
    proxy: &Proxy,
) -> Result<()> {
    if let Some(view) = view {
        view.window.set_minimized(false);
        view.window.set_visible(true);
        view.window.set_focus();
        return Ok(());
    }
    *view = Some(View::new(
        target,
        app.clone(),
        proxy.clone(),
        runtime.handle().clone(),
    )?);
    WINDOW_OPEN.store(true, Ordering::Release);
    Ok(())
}
pub(crate) fn notice(message: &str) {
    use windows::{
        core::PCWSTR,
        Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONINFORMATION, MB_OK},
    };
    let text: Vec<u16> = message.encode_utf16().chain(Some(0)).collect();
    let title: Vec<u16> = TITLE.encode_utf16().chain(Some(0)).collect();
    unsafe {
        MessageBoxW(
            None,
            PCWSTR(text.as_ptr()),
            PCWSTR(title.as_ptr()),
            MB_OK | MB_ICONINFORMATION,
        );
    }
}
fn choose_folder(owner: isize, file: bool) -> Result<Option<String>> {
    use windows::Win32::{
        Foundation::HWND,
        System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_INPROC_SERVER},
        UI::Shell::{
            FileOpenDialog, IFileOpenDialog, FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR, FOS_PICKFOLDERS,
            SIGDN_FILESYSPATH,
        },
    };
    unsafe {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
        dialog.SetOptions(
            dialog.GetOptions()?
                | if file {
                    FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR
                } else {
                    FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR
                },
        )?;
        let hwnd = HWND(owner as *mut std::ffi::c_void);
        if let Err(error) = dialog.Show(hwnd) {
            if error.code().0 as u32 == 0x800704C7 {
                return Ok(None);
            }
            return Err(error.into());
        }
        let path = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
        let result = path.to_string();
        CoTaskMemFree(Some(path.as_ptr().cast()));
        Ok(Some(result?))
    }
}
pub(crate) fn picker_command(owner: isize, file: bool) -> Result<std::process::Command> {
    use std::os::windows::process::CommandExt;
    let mut command = std::process::Command::new(std::env::current_exe()?);
    command
        .args([
            if file { "--pick-file" } else { "--pick-folder" },
            &owner.to_string(),
            &std::process::id().to_string(),
        ])
        .creation_flags(0x08000000)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    Ok(command)
}
pub(crate) fn run_folder_picker(owner: isize, parent: u32, file: bool) -> Result<()> {
    use windows::Win32::System::{
        Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED},
        Threading::{OpenProcess, WaitForSingleObject, INFINITE, PROCESS_SYNCHRONIZE},
    };
    // A crashed parent must not leave an orphaned dialog. Normal closes kill only this owned child.
    let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, parent)? }.0 as isize;
    std::thread::spawn(move || {
        unsafe {
            WaitForSingleObject(windows::Win32::Foundation::HANDLE(handle as _), INFINITE);
        }
        std::process::exit(0);
    });
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
    }
    let result = choose_folder(owner, file);
    unsafe {
        CoUninitialize();
    }
    println!("{}", serde_json::to_string(&result?)?);
    Ok(())
}
pub fn run(options: Options, runtime: tokio::runtime::Runtime) -> Result<()> {
    use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
    unsafe {
        SetCurrentProcessExplicitAppUserModelID(windows::core::w!("DtKit.SendInfo.Receiver"))?;
    }
    let mut events = EventLoopBuilder::<UiEvent>::with_user_event().build();
    let proxy = events.create_proxy();
    let tray_proxy = proxy.clone();
    TrayIconEvent::set_event_handler(Some(move |event| {
        let _ = tray_proxy.send_event(UiEvent::Tray(event));
    }));
    let menu_proxy = proxy.clone();
    MenuEvent::set_event_handler(Some(move |event| {
        let _ = menu_proxy.send_event(UiEvent::Menu(event));
    }));
    let status = MenuItem::with_id("status", "SendInfo · 正在启动", false, None);
    let open = MenuItem::with_id("open", "打开手机连接", true, None);
    let exit = MenuItem::with_id("exit", "退出连接组件", true, None);
    let menu = Menu::new();
    menu.append_items(&[&status, &PredefinedMenuItem::separator(), &open, &exit])?;
    let tray = TrayIconBuilder::new()
        .with_id("sendinfo-receiver")
        .with_icon(Icon::from_rgba(ICON.to_vec(), 32, 32)?)
        .with_menu(Box::new(menu))
        .with_menu_on_left_click(false)
        .with_tooltip("SendInfo 手机连接 · 正在启动")
        .build()?;
    let worker_proxy = proxy.clone();
    let worker = runtime.spawn(async move {
        let result = crate::serve(options, worker_proxy.clone())
            .await
            .map_err(|e| format!("{e:#}"));
        let _ = worker_proxy.send_event(UiEvent::Stopped(result));
    });
    let mut ready: Option<(Shared, Control)> = None;
    let mut view: Option<View> = None;
    let mut outcome = Ok(());
    events.run_return(|event, target, flow| {
        *flow = ControlFlow::Wait;
        let mut open_requested = false;
        match event {
            Event::UserEvent(UiEvent::Ready(app, control)) => {
                status.set_text(format!("接收已启动 · 端口 {}", app.port));
                let _ = tray.set_tooltip(Some("SendInfo 手机连接 · 后台接收中"));
                ready = Some((app, control));
            }
            Event::UserEvent(UiEvent::Open(reply)) => {
                let result = if let Some((app, control)) = &ready {
                    show(&mut view, target, app, control, &runtime, &proxy)
                        .map_err(|e| e.to_string())
                } else {
                    Err("接收组件正在启动，请稍后再试".into())
                };
                let _ = reply.send(result);
            }
            Event::UserEvent(UiEvent::PickFolder(reply)) => {
                if let Some(view) = view.as_mut() {
                    view.pick_folder(0, Some(reply));
                } else {
                    let _ = reply.send(Err("请先打开连接组件窗口".into()));
                }
            }
            Event::UserEvent(UiEvent::FolderPicked(generation, field, result)) => {
                if let Some(view) = view.as_mut().filter(|v| v.generation == generation) {
                    view.folder_picked(field, result);
                }
            }
            Event::UserEvent(UiEvent::Tray(
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
                | TrayIconEvent::DoubleClick {
                    button: MouseButton::Left,
                    ..
                },
            )) => open_requested = true,
            Event::UserEvent(UiEvent::Menu(event)) => match event.id.as_ref() {
                "open" => open_requested = true,
                "exit" => {
                    if let Some((app, _)) = &ready {
                        if app.uploads.lock().unwrap().is_empty() {
                            app.stop.notify_one()
                        } else {
                            notice("文件正在接收。请完成传输或在手机取消后再退出组件。");
                        }
                    }
                }
                _ => {}
            },
            Event::WindowEvent {
                window_id,
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if view.as_ref().is_some_and(|v| v.window.id() == window_id) {
                    view.take();
                    WINDOW_OPEN.store(false, Ordering::Release);
                }
            }
            Event::WindowEvent {
                window_id,
                event: WindowEvent::Resized(_),
                ..
            } => {
                if let Some(view) = view.as_ref().filter(|v| v.window.id() == window_id) {
                    view.layout();
                }
            }
            Event::WindowEvent {
                window_id,
                event: WindowEvent::ScaleFactorChanged { .. },
                ..
            } => {
                if let Some(view) = view.as_mut().filter(|v| v.window.id() == window_id) {
                    view.fonts();
                    view.layout();
                }
            }
            Event::UserEvent(UiEvent::Command(generation, id, code)) => {
                if let Some(view) = view.as_mut().filter(|v| v.generation == generation) {
                    view.command(id, code);
                }
            }
            Event::UserEvent(UiEvent::Reply(generation, action, result)) => {
                if let Some(view) = view.as_mut().filter(|v| v.generation == generation) {
                    view.reply(action, result);
                }
            }
            Event::UserEvent(UiEvent::Stopped(result)) => {
                view.take();
                WINDOW_OPEN.store(false, Ordering::Release);
                if let Err(error) = result {
                    if ready.is_some() {
                        notice(&format!("连接组件已停止：{error}"));
                    }
                    outcome = Err(anyhow::anyhow!(error));
                }
                *flow = ControlFlow::Exit;
            }
            _ => {}
        }
        if !matches!(*flow, ControlFlow::Exit) {
            if let Some(view) = view.as_mut() {
                if Instant::now() >= view.next_refresh {
                    view.refresh();
                }
                *flow = ControlFlow::WaitUntil(view.next_refresh);
            }
        }
        if open_requested {
            if let Some((app, control)) = &ready {
                if let Err(error) = show(&mut view, target, app, control, &runtime, &proxy) {
                    notice(&format!("无法打开窗口：{error}"));
                }
            }
        }
    });
    drop(view);
    drop(tray);
    if let Some((app, _)) = ready {
        app.stop.notify_one();
    }
    let _ = runtime.block_on(worker);
    outcome
}
