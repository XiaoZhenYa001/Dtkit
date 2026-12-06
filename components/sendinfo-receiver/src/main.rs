#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod admin;
mod api;
mod desktop;
mod native_theme;
mod native_view;
mod outbox;
mod platform;
mod store;

use anyhow::{bail, Context, Result};
use axum::{
    extract::{Request, State},
    http::StatusCode,
    middleware::{self, Next},
    response::{IntoResponse, Response},
};
use fs2::FileExt;
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

#[derive(Clone, Serialize, Deserialize)]
struct Control {
    port: u16,
    token: String,
    pid: u32,
}
struct Options {
    data: PathBuf,
    serve: bool,
    control: bool,
    status: bool,
    bind: String,
    port: u16,
    max_file: u64,
}
impl Options {
    fn default_data() -> Result<PathBuf> {
        Ok(dirs::data_local_dir()
            .context("找不到用户数据目录")?
            .join("DtKit")
            .join("SendInfo"))
    }
    fn parse() -> Result<Self> {
        let mut result = Self {
            data: Self::default_data()?,
            serve: false,
            control: false,
            status: false,
            bind: "0.0.0.0".into(),
            port: 47437,
            max_file: 2 * 1024 * 1024 * 1024,
        };
        let mut args = std::env::args().skip(1);
        while let Some(arg) = args.next() {
            match arg.as_str() {
                "--serve" => result.serve = true,
                "--open" => {}
                "--control-url" => result.control = true,
                "--status" => result.status = true,
                "--data-dir" => result.data = PathBuf::from(args.next().context("缺少数据目录")?),
                "--bind" => result.bind = args.next().context("缺少监听地址")?,
                "--port" => result.port = args.next().context("缺少端口")?.parse()?,
                "--max-file-mib" => {
                    let mib: u64 = args.next().context("缺少大小")?.parse()?;
                    if !(1..=65536).contains(&mib) {
                        bail!("文件上限应为 1–65536 MiB")
                    }
                    result.max_file = mib * 1024 * 1024;
                }
                _ => bail!("未知参数: {arg}"),
            }
        }
        if !result.data.is_absolute() {
            bail!("数据目录必须为绝对路径")
        }
        let flags = std::env::args().collect::<Vec<_>>();
        let saved = result.data.join("network.json");
        if saved.is_file() {
            let config: serde_json::Value = serde_json::from_slice(&std::fs::read(saved)?)?;
            if !flags.iter().any(|v| v == "--bind") {
                result.bind = config["bind"].as_str().context("监听配置损坏")?.into();
            }
            if !flags.iter().any(|v| v == "--port") {
                result.port = config["port"]
                    .as_u64()
                    .context("端口配置损坏")?
                    .try_into()?;
            }
            if !flags.iter().any(|v| v == "--max-file-mib") {
                result.max_file = config["maxFileBytes"]
                    .as_u64()
                    .filter(|n| *n >= 1024 * 1024 && *n <= 65536 * 1024 * 1024)
                    .context("文件限制配置损坏")?;
            }
        }
        Ok(result)
    }
}
fn control_path(options: &Options) -> PathBuf {
    options.data.join("control.dpapi")
}
fn main() {
    if let Err(error) = run() {
        let reason = format!("{error:#}");
        eprintln!("SendInfo: {reason}");
        if let Ok(options) = Options::parse() {
            let _ = std::fs::create_dir_all(&options.data);
            let _ = std::fs::write(options.data.join("last-error.txt"), &reason);
        }
        if std::env::args_os().len() == 1 {
            desktop::notice(&format!("无法启动手机连接：{reason}"));
        }
        std::process::exit(1);
    }
}
fn run() -> Result<()> {
    let arguments: Vec<_> = std::env::args().collect();
    if arguments.len() == 4 && ["--pick-folder", "--pick-file"].contains(&arguments[1].as_str()) {
        return desktop::run_folder_picker(
            arguments[2].parse()?,
            arguments[3].parse()?,
            arguments[1] == "--pick-file",
        );
    }
    let options = Options::parse()?;
    if options.status {
        let running = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(options.data.join("instance.lock"))
            .map(|file| file.try_lock_exclusive().is_err())
            .unwrap_or(false);
        println!("{}", serde_json::json!({"running":running}));
        return Ok(());
    }
    std::fs::create_dir_all(&options.data)?;
    if !options.serve {
        return launch(options);
    }
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(options.data.join("instance.lock"))?;
    if lock.try_lock_exclusive().is_err() {
        return Ok(());
    }
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .max_blocking_threads(4)
        .enable_all()
        .build()?;
    desktop::run(options, runtime)?;
    drop(lock);
    Ok(())
}
fn launch(options: Options) -> Result<()> {
    let error_path = options.data.join("last-error.txt");
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(options.data.join("instance.lock"))?;
    let mut starter = None;
    if lock.try_lock_exclusive().is_ok() {
        let _ = std::fs::remove_file(control_path(&options));
        let fresh_diagnostics = match std::fs::remove_file(&error_path) {
            Ok(()) => true,
            Err(error) => error.kind() == std::io::ErrorKind::NotFound,
        };
        FileExt::unlock(&lock)?;
        let mut command = std::process::Command::new(std::env::current_exe()?);
        command
            .args(["--serve", "--data-dir"])
            .arg(&options.data)
            .args([
                "--bind",
                &options.bind,
                "--port",
                &options.port.to_string(),
                "--max-file-mib",
                &(options.max_file / 1024 / 1024).to_string(),
            ]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000 | 0x00000200);
        }
        let worker = command
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()?;
        starter = Some((worker, fresh_diagnostics));
    }
    for _ in 0..100 {
        if let Ok(bytes) = std::fs::read(control_path(&options)) {
            if let Ok(control) = platform::protect(&bytes, true)
                .and_then(|b| Ok(serde_json::from_slice::<Control>(&b)?))
            {
                if std::net::TcpStream::connect_timeout(
                    &([127, 0, 0, 1], control.port).into(),
                    Duration::from_millis(100),
                )
                .is_ok()
                {
                    let url = format!("http://127.0.0.1:{}/#{}", control.port, control.token);
                    if options.control {
                        println!("{url}")
                    } else {
                        open_window(&control)?;
                    }
                    return Ok(());
                }
            }
        }
        if let Some((worker, fresh_diagnostics)) = starter.as_mut() {
            if let Some(status) = worker.try_wait()?.filter(|status| !status.success()) {
                if *fresh_diagnostics {
                    if let Ok(reason) = std::fs::read_to_string(&error_path) {
                        bail!("{reason}");
                    }
                }
                bail!("接收服务启动失败（{status}）");
            }
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    bail!("组件启动失败或超时，请检查数据目录的 last-error.txt 与端口占用")
}
async fn request_budget(
    State(budget): State<Arc<tokio::sync::Semaphore>>,
    request: Request,
    next: Next,
) -> Response {
    let Ok(_permit) = budget.try_acquire() else {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    };
    let timeout = if request.method() == axum::http::Method::PUT {
        3600
    } else {
        15
    };
    match tokio::time::timeout(Duration::from_secs(timeout), next.run(request)).await {
        Ok(r) => r,
        Err(_) => StatusCode::REQUEST_TIMEOUT.into_response(),
    }
}
fn open_window(control: &Control) -> Result<()> {
    // The user-facing launcher passes its foreground permission to the existing receiver.
    // Otherwise Windows can leave an already-running window behind DtKit after --open.
    unsafe {
        let _ = windows::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(control.pid);
    }
    use std::io::{Read, Write};
    let mut stream = std::net::TcpStream::connect(("127.0.0.1", control.port))?;
    stream.set_read_timeout(Some(Duration::from_secs(30)))?;
    stream.set_write_timeout(Some(Duration::from_secs(5)))?;
    write!(stream, "POST /api/open HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", control.port, control.token)?;
    let mut response = String::new();
    stream.take(16384).read_to_string(&mut response)?;
    if !response.starts_with("HTTP/1.1 200 ") {
        bail!(
            "无法打开组件窗口。若旧版本仍在运行，请先退出旧组件再打开。详情：{}",
            response
                .split("\r\n\r\n")
                .nth(1)
                .unwrap_or("本地控制服务未响应")
        );
    }
    Ok(())
}
async fn serve(options: Options, ui: desktop::Proxy) -> Result<()> {
    let normal_data = Options::default_data()?;
    let canonical = |path: &PathBuf| std::fs::canonicalize(path).unwrap_or_else(|_| path.clone());
    // Explicitly isolated instances keep all default data inside --data-dir.
    // Normal launches (including autostart's --data-dir) use the installed component directory.
    let storage_root = if canonical(&options.data) == canonical(&normal_data) {
        Some(
            std::env::current_exe()?
                .parent()
                .context("找不到组件所在目录")?
                .join("sendinfo"),
        )
    } else {
        None
    };
    let store = store::Store::open(&options.data, storage_root.as_deref())?;
    let tls = axum_server::tls_rustls::RustlsConfig::from_pem(
        store.identity.cert.as_bytes().to_vec(),
        store.identity.key.as_bytes().to_vec(),
    )
    .await?;
    let listener = std::net::TcpListener::bind((options.bind.as_str(), options.port))
        .context("无法监听接收端口")?;
    listener.set_nonblocking(true)?;
    let port = listener.local_addr()?.port();
    std::fs::write(
        options.data.join("network.json"),
        serde_json::to_vec_pretty(
            &serde_json::json!({"bind":options.bind,"port":port,"maxFileBytes":options.max_file}),
        )?,
    )?;
    let admin_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let admin_port = admin_listener.local_addr()?.port();
    let control = Control {
        port: admin_port,
        token: platform::token(),
        pid: std::process::id(),
    };
    let app = Arc::new(api::App {
        ui: ui.clone(),
        store: Mutex::new(store),
        pairing: Mutex::new(Default::default()),
        uploads: Mutex::new(Default::default()),
        slots: Arc::new(tokio::sync::Semaphore::new(2)),
        admin_token: control.token.clone(),
        admin_port,
        port,
        max_file: options.max_file,
        stop: tokio::sync::Notify::new(),
    });
    let handle = axum_server::Handle::new();
    let network = api::router(app.clone()).layer(middleware::from_fn_with_state(
        Arc::new(tokio::sync::Semaphore::new(32)),
        request_budget,
    ));
    let mut server_builder = axum_server::from_tcp_rustls(listener, tls).handle(handle.clone());
    server_builder
        .http_builder()
        .http1()
        .timer(hyper_util::rt::TokioTimer::new())
        .header_read_timeout(Duration::from_secs(10))
        .max_buf_size(65536)
        .keep_alive(false);
    server_builder
        .http_builder()
        .http2()
        .max_concurrent_streams(16)
        .max_send_buf_size(65536);
    let server = tokio::spawn(server_builder.serve(network.into_make_service()));
    let admin_app = app.clone();
    let (admin_shutdown, admin_signal) = tokio::sync::oneshot::channel::<()>();
    let admin = tokio::spawn(async move {
        axum::serve(admin_listener, admin::router(admin_app))
            .with_graceful_shutdown(async {
                let _ = admin_signal.await;
            })
            .await
    });
    ui.send_event(desktop::UiEvent::Ready(app.clone(), control.clone()))
        .map_err(|_| anyhow::anyhow!("组件窗口事件循环已停止"))?;
    std::fs::write(
        control_path(&options),
        platform::protect(&serde_json::to_vec(&control)?, false)?,
    )?;
    let _ = std::fs::remove_file(options.data.join("last-error.txt"));
    let cleaner_app = app.clone();
    let cleaner = tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await;
            let _ = cleaner_app.store.lock().unwrap().cleanup();
        }
    });
    tokio::pin!(server);
    tokio::pin!(admin);
    let result = tokio::select! {
        _=app.stop.notified()=>Ok(()), _=tokio::signal::ctrl_c()=>Ok(()),
        r=&mut server=>Err(anyhow::anyhow!("HTTPS 服务停止: {r:?}")),
        r=&mut admin=>Err(anyhow::anyhow!("管理服务停止: {r:?}")),
    };
    std::fs::remove_file(control_path(&options)).ok();
    handle.graceful_shutdown(Some(Duration::from_secs(2)));
    let _ = admin_shutdown.send(());
    if !admin.is_finished() {
        let _ = tokio::time::timeout(Duration::from_secs(3), &mut admin).await;
    }
    if !server.is_finished() {
        let _ = tokio::time::timeout(Duration::from_secs(3), &mut server).await;
    }
    server.abort();
    admin.abort();
    cleaner.abort();
    result
}
