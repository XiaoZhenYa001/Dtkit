//! Small, owned Win32 controls. No browser engine, renderer process or disk profile.
use crate::{
    api::Shared,
    desktop::{Proxy, UiEvent},
};
use anyhow::Result;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};
use tao::{
    dpi::LogicalSize,
    event_loop::EventLoopWindowTarget,
    platform::windows::WindowExtWindows,
    window::{Window, WindowBuilder},
};
use windows::{
    core::{w, PCWSTR},
    Win32::{
        Foundation::*,
        Graphics::Gdi::*,
        UI::{
            Controls::*,
            Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
            WindowsAndMessaging::*,
        },
    },
};

use windows::Win32::{
    System::SystemServices::{SS_BITMAP, SS_CENTERIMAGE},
    UI::Input::KeyboardAndMouse::*,
};

static GENERATION: AtomicU64 = AtomicU64::new(1);
type Callback = (Proxy, u64, crate::native_theme::Theme);
const TITLE: &str = "SendInfo · 手机连接";
const ICON: &[u8] = include_bytes!("../assets/icon.rgba");
fn wide(text: &str) -> Vec<u16> {
    text.replace('\0', "�")
        .encode_utf16()
        .chain(Some(0))
        .collect()
}
unsafe extern "system" fn messages(
    hwnd: HWND,
    msg: u32,
    wp: WPARAM,
    lp: LPARAM,
    _: usize,
    data: usize,
) -> LRESULT {
    if msg == WM_COMMAND {
        let (proxy, generation, _) = &*(data as *const Callback);
        let _ = proxy.send_event(UiEvent::Command(
            *generation,
            (wp.0 & 0xffff) as u16,
            (wp.0 >> 16) as u16,
        ));
    }
    let theme = &(*(data as *const Callback)).2;
    if matches!(
        msg,
        WM_CTLCOLORSTATIC | WM_CTLCOLOREDIT | WM_CTLCOLORLISTBOX | WM_CTLCOLORBTN
    ) {
        return theme.control_color(HDC(wp.0 as _), HWND(lp.0 as _));
    }
    if msg == WM_DRAWITEM && lp.0 != 0 {
        theme.button(&*(lp.0 as *const DRAWITEMSTRUCT));
        return LRESULT(1);
    }
    if msg == WM_SETTINGCHANGE || msg == WM_SYSCOLORCHANGE {
        theme.refresh_accessibility();
        let _ = InvalidateRect(hwnd, None, true);
    }
    if msg == WM_ERASEBKGND {
        theme.background(hwnd, HDC(wp.0 as _));
        return LRESULT(1);
    }
    DefSubclassProc(hwnd, msg, wp, lp)
}
struct Control {
    hwnd: HWND,
    page: u8,
}
unsafe extern "system" fn control_keys(
    hwnd: HWND,
    msg: u32,
    wp: WPARAM,
    lp: LPARAM,
    _: usize,
    _: usize,
) -> LRESULT {
    if msg == WM_KEYDOWN && wp.0 == VK_TAB.0 as usize {
        if let Ok(parent) = GetParent(hwnd) {
            if let Ok(next) = GetNextDlgTabItem(parent, hwnd, GetKeyState(VK_SHIFT.0 as i32) < 0) {
                let _ = SetFocus(next);
            }
        }
        return LRESULT(0);
    }
    if msg == WM_CHAR && wp.0 == 9 {
        return LRESULT(0);
    }
    if msg == WM_KEYDOWN && wp.0 == b'A' as usize && GetKeyState(VK_CONTROL.0 as i32) < 0 {
        SendMessageW(hwnd, EM_SETSEL, WPARAM(0), LPARAM(-1));
        return LRESULT(0);
    }
    DefSubclassProc(hwnd, msg, wp, lp)
}
pub struct View {
    controls: BTreeMap<u16, Control>,
    fonts: Vec<HFONT>,
    bitmap: Option<HBITMAP>,
    callback: Box<Callback>,
    pub window: Window,
    pub generation: u64,
    app: Shared,
    runtime: tokio::runtime::Handle,
    page: u8,
    snapshot: Value,
    invite: String,
    invite_expiry: i64,
    pending: bool,
    approving: bool,
    record_selected_by_user: bool,
    sending: Option<(u16, String)>,
    changing_outbox: bool,
    pub next_refresh: Instant,
    picker: Option<std::process::Child>,
    picker_reply: Option<tokio::sync::oneshot::Sender<std::result::Result<Option<String>, String>>>,
}
impl View {
    pub fn new(
        target: &EventLoopWindowTarget<UiEvent>,
        app: Shared,
        proxy: Proxy,
        runtime: tokio::runtime::Handle,
    ) -> Result<Self> {
        let icon = tao::window::Icon::from_rgba(ICON.to_vec(), 32, 32)?;
        let window = WindowBuilder::new()
            .with_title(TITLE)
            .with_inner_size(LogicalSize::new(1020., 760.))
            .with_min_inner_size(LogicalSize::new(820., 720.))
            .with_window_icon(Some(icon.clone()))
            .with_visible(false)
            .build(target)?;
        window.set_taskbar_icon(Some(icon));
        let generation = GENERATION.fetch_add(1, Ordering::Relaxed);
        let mut view = Self {
            controls: BTreeMap::new(),
            fonts: vec![],
            bitmap: None,
            callback: Box::new((
                proxy,
                generation,
                crate::native_theme::Theme::new(window.scale_factor()),
            )),
            window,
            generation,
            app,
            runtime,
            page: 1,
            snapshot: Value::Null,
            invite: String::new(),
            invite_expiry: 0,
            pending: false,
            approving: false,
            record_selected_by_user: false,
            sending: None,
            changing_outbox: false,
            next_refresh: Instant::now(),
            picker: None,
            picker_reply: None,
        };
        unsafe {
            SetWindowSubclass(
                view.hwnd(),
                Some(messages),
                1,
                &*view.callback as *const _ as usize,
            )
            .ok()?;
        }
        view.add(1, 0, "STATIC", "SendInfo", 0)?;
        view.add(5, 0, "STATIC", "手机连接 · 局域网与 Tailscale", 0)?;
        view.add(2, 0, "STATIC", "正在连接接收服务…", 0)?;
        for (id, label) in [
            (10, "连接与配对"),
            (11, "接收记录"),
            (12, "存储与启动"),
            (13, "发送到手机"),
        ] {
            view.add(id, 0, "BUTTON", label, 0)?;
        }
        view.add(
            3,
            0,
            "STATIC",
            "关闭窗口后继续接收；点击青绿色托盘图标可重新打开。",
            0,
        )?;
        view.add(4, 0, "STATIC", "", 0)?;
        view.add(
            100,
            1,
            "STATIC",
            "电脑接收地址（Wi-Fi IP 或 Tailscale 地址）",
            0,
        )?;
        view.add(101, 1, "EDIT", "", ES_AUTOHSCROLL as u32)?;
        view.add(102, 1, "BUTTON", "生成配对邀请", 0)?;
        view.add(
            103,
            1,
            "STATIC",
            "同一 Wi-Fi 或已接入 Tailscale 后，扫码或粘贴邀请。",
            0,
        )?;
        view.add(
            104,
            1,
            "EDIT",
            "",
            (ES_MULTILINE | ES_READONLY | ES_AUTOVSCROLL) as u32 | WS_VSCROLL.0,
        )?;
        view.add(105, 1, "BUTTON", "复制邀请", 0)?;
        view.add(106, 1, "STATIC", "", SS_BITMAP.0 | SS_CENTERIMAGE.0)?;
        view.add(
            113,
            1,
            "STATIC",
            "配对二维码\r\n\r\n生成邀请后，使用手机扫码",
            1,
        )?;
        view.add(114, 1, "STATIC", "邀请有效 2 分钟 · 配对需电脑确认", 1)?;
        view.add(107, 1, "STATIC", "尚无待确认的手机", 0)?;
        view.add(108, 1, "BUTTON", "同意配对", 0)?;
        view.add(109, 1, "BUTTON", "拒绝", 0)?;
        view.add(110, 1, "STATIC", "已配对设备（选中后可解除配对）", 0)?;
        view.add(111, 1, "LISTBOX", "", LBS_NOTIFY as u32 | WS_VSCROLL.0)?;
        view.add(112, 1, "BUTTON", "解除配对", 0)?;
        view.add(
            200,
            2,
            "STATIC",
            "最近 50 条记录 · 选中查看详情 · 剪贴板正文不留存",
            0,
        )?;
        view.add(201, 2, "LISTBOX", "", LBS_NOTIFY as u32 | WS_VSCROLL.0)?;
        view.add(
            202,
            2,
            "EDIT",
            "",
            (ES_MULTILINE | ES_READONLY | ES_AUTOVSCROLL) as u32 | WS_VSCROLL.0,
        )?;
        view.add(300, 3, "STATIC", "文件保存目录", 0)?;
        view.add(301, 3, "EDIT", "", ES_AUTOHSCROLL as u32)?;
        view.add(302, 3, "BUTTON", "选择文件夹", 0)?;
        view.add(303, 3, "BUTTON", "保存文件目录", 0)?;
        view.add(
            304,
            3,
            "STATIC",
            "新任务使用新目录，已有文件和任务保留原位置。",
            0,
        )?;
        view.add(310, 3, "STATIC", "短信／文字记录目录", 0)?;
        view.add(311, 3, "EDIT", "", ES_AUTOHSCROLL as u32)?;
        view.add(312, 3, "BUTTON", "选择文件夹", 0)?;
        view.add(313, 3, "BUTTON", "迁移并保存记录目录", 0)?;
        view.add(314,3,"STATIC","迁移现有记录、配对信息和回执，原目录保留数据库备份。\r\n短信／文字正文加密保存；文件不会自动移动。",0)?;
        view.add(
            320,
            3,
            "BUTTON",
            "登录 Windows 后启动接收组件",
            BS_AUTOCHECKBOX as u32,
        )?;
        view.add(321, 3, "STATIC", "自启动时只保留托盘，不打开窗口。", 0)?;
        view.add(322, 3, "BUTTON", "停止接收并退出组件", 0)?;
        view.add(323, 3, "STATIC", "", 0)?;
        view.add(400, 4, "STATIC", "选择接收设备（可多选）", 0)?;
        view.add(
            401,
            4,
            "LISTBOX",
            "",
            (LBS_MULTIPLESEL | LBS_NOTIFY) as u32 | WS_VSCROLL.0,
        )?;
        view.add(409, 4, "STATIC", "点选设备可多选，每台设备分别送达。", 0)?;
        view.add(402, 4, "STATIC", "文字", 0)?;
        view.add(
            403,
            4,
            "EDIT",
            "",
            (ES_MULTILINE | ES_AUTOVSCROLL | ES_WANTRETURN) as u32 | WS_VSCROLL.0,
        )?;
        view.add(404, 4, "STATIC", "文件（最多 256 MiB）", 0)?;
        view.add(405, 4, "EDIT", "", ES_AUTOHSCROLL as u32)?;
        view.add(406, 4, "BUTTON", "选择文件", 0)?;
        view.add(407, 4, "BUTTON", "发送文字", 0)?;
        view.add(408, 4, "BUTTON", "发送文件", 0)?;
        view.add(410, 4, "STATIC", "全部待处理任务 + 最近 50 条已结束记录", 0)?;
        view.add(411, 4, "LISTBOX", "", LBS_NOTIFY as u32 | WS_VSCROLL.0)?;
        view.add(
            412,
            4,
            "EDIT",
            "",
            (ES_MULTILINE | ES_READONLY | ES_AUTOVSCROLL) as u32 | WS_VSCROLL.0,
        )?;
        view.add(413, 4, "BUTTON", "重试选中任务", 0)?;
        view.add(414, 4, "BUTTON", "取消选中任务", 0)?;
        for id in [105, 108, 109, 112, 413, 414] {
            view.enable(id, false);
        }
        view.fonts();
        view.layout();
        view.show_page(1);
        view.window.set_visible(true);
        view.window.set_focus();
        view.refresh();
        Ok(view)
    }
    fn hwnd(&self) -> HWND {
        HWND(self.window.hwnd() as _)
    }
    fn add(&mut self, id: u16, page: u8, class: &str, text: &str, style: u32) -> Result<()> {
        let class_w = wide(class);
        let text = wide(text);
        let interactive = class != "STATIC";
        let style = if class == "LISTBOX" {
            style | WS_HSCROLL.0
        } else {
            style
        };
        let style = if class == "BUTTON" && id != 320 {
            style | BS_OWNERDRAW as u32
        } else {
            style
        };
        let border = if class == "EDIT" || class == "LISTBOX" {
            WS_BORDER.0
        } else {
            0
        };
        let hwnd = unsafe {
            CreateWindowExW(
                WINDOW_EX_STYLE::default(),
                PCWSTR(class_w.as_ptr()),
                PCWSTR(text.as_ptr()),
                WINDOW_STYLE(
                    WS_CHILD.0
                        | WS_VISIBLE.0
                        | border
                        | style
                        | if interactive { WS_TABSTOP.0 } else { 0 },
                ),
                0,
                0,
                1,
                1,
                self.hwnd(),
                HMENU(id as usize as _),
                None,
                None,
            )?
        };
        self.controls.insert(id, Control { hwnd, page });
        if interactive {
            unsafe {
                SetWindowSubclass(hwnd, Some(control_keys), 2, 0).ok()?;
            }
        }
        Ok(())
    }
    fn control(&self, id: u16) -> HWND {
        self.controls[&id].hwnd
    }
    fn set(&self, id: u16, text: &str) {
        if self.get(id) == text {
            return;
        }
        unsafe {
            let _ = SetWindowTextW(self.control(id), PCWSTR(wide(text).as_ptr()));
        }
    }
    fn get(&self, id: u16) -> String {
        unsafe {
            let mut text = vec![0; GetWindowTextLengthW(self.control(id)) as usize + 1];
            let len = GetWindowTextW(self.control(id), &mut text);
            String::from_utf16_lossy(&text[..len as usize])
        }
    }
    fn send(&self, id: u16, msg: u32, wp: usize, lp: isize) -> isize {
        unsafe { SendMessageW(self.control(id), msg, WPARAM(wp), LPARAM(lp)).0 }
    }
    fn enable(&self, id: u16, enabled: bool) {
        unsafe {
            let _ = EnableWindow(self.control(id), enabled);
        }
    }
    pub fn fonts(&mut self) {
        let old = std::mem::take(&mut self.fonts);
        let scale = self.window.scale_factor();
        self.callback.2.scale.set(scale);
        for (size, weight) in [(14., 400), (26., 600), (13., 400), (15., 600)] {
            self.fonts.push(unsafe {
                CreateFontW(
                    -(size * scale) as i32,
                    0,
                    0,
                    0,
                    weight,
                    0,
                    0,
                    0,
                    DEFAULT_CHARSET.0 as u32,
                    0,
                    0,
                    CLEARTYPE_QUALITY.0 as u32,
                    0,
                    w!("Microsoft YaHei UI"),
                )
            });
        }
        for (id, control) in &self.controls {
            unsafe {
                SendMessageW(
                    control.hwnd,
                    WM_SETFONT,
                    WPARAM(
                        self.fonts[match *id {
                            1 => 1,
                            3 | 5 | 103 | 113 | 114 | 304 | 314 | 321 | 323 | 409 => 2,
                            10..=13 | 100 | 110 | 200 | 300 | 310 | 400 | 402 | 404 | 410 => 3,
                            _ => 0,
                        }]
                        .0 as usize,
                    ),
                    LPARAM(1),
                );
            }
        }
        for font in old {
            unsafe {
                let _ = DeleteObject(font);
            }
        }
        if !self.invite.is_empty() {
            let _ = self.qr();
        }
    }
    fn place(&self, id: u16, x: i32, y: i32, w: i32, h: i32) {
        let s = self.window.scale_factor();
        unsafe {
            let _ = MoveWindow(
                self.control(id),
                (x as f64 * s) as i32,
                (y as f64 * s) as i32,
                (w as f64 * s) as i32,
                (h as f64 * s) as i32,
                true,
            );
        }
    }
    pub fn layout(&self) {
        let size = self
            .window
            .inner_size()
            .to_logical::<i32>(self.window.scale_factor());
        let (w, h) = (size.width, size.height);
        self.place(1, 28, 16, 280, 38);
        self.place(5, 30, 58, 360, 22);
        self.place(2, w - 450, 36, 420, 24);
        for (id, x) in [(10, 28), (13, 188), (11, 348), (12, 508)] {
            self.place(id, x, 90, 148, 36);
        }
        self.place(4, 32, h - 86, w - 64, 44);
        self.place(3, 32, h - 30, w - 64, 20);
        let left = w - 416;
        for (id, x, y, ww, hh) in [
            (100, 44, 162, left, 24),
            (101, 44, 194, left, 32),
            (102, 44, 238, 154, 36),
            (105, 210, 238, 128, 36),
            (103, 44, 288, left, 32),
            (104, 44, 330, left, 66),
            (106, w - 328, 164, 272, 272),
            (113, w - 328, 250, 272, 90),
            (114, w - 338, 438, 292, 24),
            (107, 44, 416, left, 44),
            (108, 44, 468, 130, 34),
            (109, 186, 468, 100, 34),
            (110, 44, 520, w - 88, 24),
            (111, 44, 552, w - 416, (h - 680).max(32)),
            (112, w - 328, 552, 236, 34),
            (200, 44, 162, w - 88, 24),
            (201, 44, 200, 280, h - 326),
            (202, 344, 200, w - 388, h - 326),
            (300, 44, 162, w - 88, 24),
            (301, 44, 198, w - 88, 32),
            (302, 44, 246, 140, 34),
            (303, 196, 246, 174, 34),
            (304, 44, 290, w - 88, 26),
            (310, 44, 344, w - 88, 24),
            (311, 44, 380, w - 88, 32),
            (312, 44, 428, 140, 34),
            (313, 196, 428, 220, 34),
            (314, 44, 474, w - 88, 46),
            (320, 44, 542, 440, 30),
            (321, 44, 582, 440, 26),
            (322, w - 300, 542, 256, 34),
            (323, w - 300, 582, 256, 24),
            (400, 44, 162, 260, 24),
            (401, 44, 194, 260, 232),
            (409, 44, 436, 260, 40),
            (402, 328, 162, w - 372, 24),
            (403, 328, 194, w - 372, 110),
            (407, 328, 316, 140, 34),
            (404, 328, 364, w - 372, 24),
            (405, 328, 396, w - 528, 32),
            (406, w - 184, 396, 140, 32),
            (408, 328, 440, 140, 34),
            (410, 44, 490, w - 88, 24),
            (411, 44, 524, 340, (h - 674).max(32)),
            (412, 400, 524, w - 444, (h - 674).max(32)),
            (413, 44, h - 138, 164, 34),
            (414, 220, h - 138, 164, 34),
        ] {
            self.place(id, x, y, ww, hh);
        }
        unsafe {
            let _ = InvalidateRect(self.hwnd(), None, true);
        }
    }
    fn show_page(&mut self, page: u8) {
        self.page = page;
        self.callback.2.page.set(page);
        for control in self.controls.values() {
            unsafe {
                let _ = ShowWindow(
                    control.hwnd,
                    if (control.page == 0 || control.page == page)
                        && (control.hwnd != self.control(113) || self.bitmap.is_none())
                    {
                        SW_SHOW
                    } else {
                        SW_HIDE
                    },
                );
            }
        }
        for id in 10..=13 {
            unsafe {
                let _ = InvalidateRect(self.control(id), None, true);
            }
        }
    }
    pub fn refresh(&mut self) {
        self.next_refresh = Instant::now() + Duration::from_secs(3);
        if self.pending || self.window.is_minimized() {
            return;
        }
        self.pending = true;
        self.request("status", Value::Null);
    }
    fn request(&self, action: &'static str, body: Value) {
        let app = self.app.clone();
        let proxy = self.callback.0.clone();
        let generation = self.generation;
        self.runtime.spawn(async move {
            let result = crate::admin::invoke(app, action, body)
                .await
                .map_err(|e| e.1);
            let _ = proxy.send_event(UiEvent::Reply(generation, action, result));
        });
    }
    pub fn command(&mut self, id: u16, code: u16) {
        if id == 111 && code == LBN_SELCHANGE as u16 {
            let peer = self.selected(111, "peers");
            self.enable(112, peer.is_some());
            if let Some(p) = peer {
                self.set(
                    4,
                    &format!(
                        "{} · 最近连接：{}\r\n{}",
                        string(p, "name"),
                        timestamp(p["lastSeen"].as_i64().unwrap_or(0)),
                        string(p, "error")
                    ),
                );
            }
            return;
        }
        if id == 401 && code == LBN_SELCHANGE as u16 {
            self.show_target_count();
            return;
        }
        if id == 411 && code == LBN_SELCHANGE as u16 {
            self.outgoing_detail();
            return;
        }
        if id == 201 && code == LBN_SELCHANGE as u16 {
            self.record_selected_by_user = self.selected(201, "records").is_some();
            self.detail();
            return;
        }
        if code != BN_CLICKED as u16 {
            return;
        }
        match id {
            10..=13 => self.show_page((id - 9) as u8),
            102 => self.request("invite", json!({"endpoint":self.get(101).trim()})),
            105 => {
                let result = crate::platform::clipboard(&self.invite);
                self.set(
                    4,
                    &result
                        .map(|_| "邀请已复制。".into())
                        .unwrap_or_else(|e| e.to_string()),
                );
            }
            108 | 109 => {
                let request_id = &self.snapshot["pending"]["requestId"];
                if self.approving || request_id.is_null() {
                    return;
                }
                let body = json!({"requestId":request_id,"accept":id==108});
                self.approving = true;
                self.enable(108, false);
                self.enable(109, false);
                self.request("approve", body);
            }
            112 => {
                if let Some(peer) = self.selected(111, "peers") {
                    self.request("revoke", json!({"deviceId":peer["id"]}));
                }
            }
            302 | 312 => self.pick_folder(if id == 302 { 301 } else { 311 }, None),
            303 => self.request("storage", json!({"filesDirectory":self.get(301).trim()})),
            313 => self.request("storage", json!({"recordsDirectory":self.get(311).trim()})),
            320 => self.request(
                "autostart",
                json!({"enabled":self.send(320,BM_GETCHECK,0,0)==BST_CHECKED.0 as isize}),
            ),
            322 => self.request("stop", json!({})),
            406 => self.pick_folder(405, None),
            407 | 408 => {
                if self.sending.is_some() {
                    return;
                }
                let targets: Vec<_> = self.snapshot["peers"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .enumerate()
                    .filter(|(i, _)| self.send(401, LB_GETSEL, *i, 0) > 0)
                    .map(|(_, p)| p["id"].clone())
                    .collect();
                if targets.is_empty() {
                    self.set(4, "请先选择接收设备。");
                    return;
                }
                let field = if id == 407 { 403 } else { 405 };
                let draft = self.get(field);
                if draft.trim().is_empty() {
                    self.set(
                        4,
                        if field == 403 {
                            "请输入要发送的文字。"
                        } else {
                            "请选择要发送的文件。"
                        },
                    );
                    return;
                }
                let body = if field == 403 {
                    json!({"targets":targets,"body":draft})
                } else {
                    json!({"targets":targets,"filePath":draft.trim()})
                };
                self.sending = Some((field, draft));
                self.enable(407, false);
                self.enable(408, false);
                self.set(4, "正在准备发送任务…");
                self.request("send", body);
            }
            413 | 414 => {
                let Some(item) = self.selected(411, "outbox") else {
                    return;
                };
                let status = string(item, "status");
                if self.changing_outbox || !(status == "failed" || id == 414 && status == "queued")
                {
                    return;
                }
                let body = json!({"id":item["id"],"target":item["target"],"action":if id==413 {"retry"}else{"cancel"}});
                self.changing_outbox = true;
                self.outgoing_detail();
                self.request("outbox-change", body);
            }
            _ => {}
        }
    }
    fn selected(&self, id: u16, collection: &str) -> Option<&Value> {
        let index = usize::try_from(self.send(id, LB_GETCURSEL, 0, 0)).ok()?;
        self.snapshot[collection].get(index)
    }
    fn show_target_count(&self) {
        let count = self.send(401, LB_GETSELCOUNT, 0, 0).max(0);
        self.set(409, &format!("已选择 {count} 台设备 · 分别确认送达"));
    }
    fn list(&self, id: u16, items: impl Iterator<Item = String>, selected: Option<usize>) {
        self.send(id, WM_SETREDRAW, 0, 0);
        self.send(id, LB_RESETCONTENT, 0, 0);
        for item in items {
            self.send(id, LB_ADDSTRING, 0, wide(&item).as_ptr() as isize);
        }
        if let Some(index) = selected {
            self.send(id, LB_SETCURSEL, index, 0);
        }
        self.fit_list(id);
        self.send(id, WM_SETREDRAW, 1, 0);
        unsafe {
            let _ = InvalidateRect(self.control(id), None, true);
        }
    }
    fn fit_list(&self, id: u16) {
        unsafe {
            let dc = GetDC(self.control(id));
            if dc.is_invalid() {
                return;
            }
            let previous = SelectObject(dc, HGDIOBJ(self.send(id, WM_GETFONT, 0, 0) as _));
            let mut widest = 0;
            for index in 0..self.send(id, LB_GETCOUNT, 0, 0).max(0) {
                let len = self.send(id, LB_GETTEXTLEN, index as usize, 0);
                if !(0..=16384).contains(&len) {
                    continue;
                }
                let mut text = vec![0u16; len as usize + 1];
                self.send(id, LB_GETTEXT, index as usize, text.as_mut_ptr() as isize);
                let mut size = SIZE::default();
                if GetTextExtentPoint32W(dc, &text[..len as usize], &mut size).as_bool() {
                    widest = widest.max(size.cx);
                }
            }
            SelectObject(dc, previous);
            ReleaseDC(self.control(id), dc);
            self.send(id, LB_SETHORIZONTALEXTENT, (widest + 16) as usize, 0);
        }
    }
    pub fn pick_folder(
        &mut self,
        field: u16,
        reply: Option<tokio::sync::oneshot::Sender<std::result::Result<Option<String>, String>>>,
    ) {
        if self.picker.is_some() {
            if let Some(reply) = reply {
                let _ = reply.send(Err("文件夹选择器已打开".into()));
            }
            return;
        }
        match crate::desktop::picker_command(self.window.hwnd(), field == 405)
            .and_then(|mut command| Ok(command.spawn()?))
        {
            Ok(mut child) => {
                use std::io::Read;
                let stdout = child.stdout.take().unwrap();
                let stderr = child.stderr.take().unwrap();
                let proxy = self.callback.0.clone();
                let generation = self.generation;
                self.picker = Some(child);
                self.picker_reply = reply;
                self.enable(302, false);
                self.enable(312, false);
                self.enable(406, false);
                std::thread::spawn(move || {
                    let result = (|| -> Result<Option<String>> {
                        let mut output = String::new();
                        stdout.take(65536).read_to_string(&mut output)?;
                        if output.trim().is_empty() {
                            let mut error = String::new();
                            stderr.take(8192).read_to_string(&mut error)?;
                            anyhow::bail!("无法选择目录：{error}")
                        }
                        Ok(serde_json::from_str(&output)?)
                    })()
                    .map_err(|e| e.to_string());
                    let _ = proxy.send_event(UiEvent::FolderPicked(generation, field, result));
                });
            }
            Err(error) => {
                if let Some(reply) = reply {
                    let _ = reply.send(Err(error.to_string()));
                }
                self.set(4, &error.to_string());
            }
        }
    }
    pub fn folder_picked(
        &mut self,
        field: u16,
        result: std::result::Result<Option<String>, String>,
    ) {
        if let Some(mut child) = self.picker.take() {
            let _ = child.wait();
        }
        self.enable(302, true);
        self.enable(312, true);
        self.enable(406, true);
        if let Some(reply) = self.picker_reply.take() {
            let _ = reply.send(result);
            return;
        }
        match result {
            Ok(Some(path)) => self.set(field, &path),
            Ok(None) => {}
            Err(error) => self.set(4, &error),
        }
    }
    fn outgoing_detail(&self) {
        let item = self.selected(411, "outbox");
        let status = item.map_or("", |item| string(item, "status"));
        self.enable(413, !self.changing_outbox && status == "failed");
        self.enable(
            414,
            !self.changing_outbox && matches!(status, "queued" | "failed"),
        );
        let Some(item) = item else {
            self.set(
                412,
                if self.snapshot["outbox"]
                    .as_array()
                    .is_some_and(|items| !items.is_empty())
                {
                    "请选择发送任务查看详情"
                } else {
                    "尚无发送任务"
                },
            );
            return;
        };
        self.set(
            412,
            &format!(
                "{} → {}\r\n{}\r\n{}\r\n{}",
                string(item, "title"),
                string(item, "name"),
                outgoing_state(string(item, "status")),
                timestamp(item["updated"].as_i64().unwrap_or(0)),
                string(item, "detail")
            ),
        );
    }
    fn detail(&self) {
        let Some(item) = self.selected(201, "records") else {
            self.set(202, "尚无接收记录");
            return;
        };
        let detail = format!(
            "{}  ·  {}\r\n来自：{}\r\n{}\r\n\r\n{}\r\n\r\n{}",
            string(item, "title"),
            state(string(item, "status")),
            string(item, "sender"),
            timestamp(item["updated"].as_i64().unwrap_or(0)),
            string(item, "body"),
            string(item, "path")
        );
        self.set(202, &detail.replace('\n', "\r\n").replace("\r\r\n", "\r\n"));
    }
    pub fn reply(&mut self, action: &str, result: std::result::Result<Value, String>) {
        if action == "approve" {
            self.approving = false;
        }
        if action == "send" {
            self.enable(407, true);
            self.enable(408, true);
            if let Some((field, draft)) = self.sending.take() {
                if result.is_ok() && self.get(field) == draft {
                    self.set(field, "");
                }
            }
        }
        if action == "outbox-change" {
            self.changing_outbox = false;
            if result.is_err() {
                self.outgoing_detail();
            }
        }
        if action == "status" {
            self.pending = false;
        }
        let value = match result {
            Ok(value) => value,
            Err(e) => {
                self.set(4, &e);
                if action != "status" {
                    self.next_refresh = Instant::now();
                }
                return;
            }
        };
        match action {
            "status" => {
                self.set(
                    2,
                    &format!(
                        "接收已启动 · 端口 {} · 传输 {}",
                        value["port"], value["activeUploads"]
                    ),
                );
                if self.snapshot.is_null() {
                    self.set(101, &format!("https://电脑 IP:{}", value["port"]));
                    self.set(301, string(&value, "directory"));
                    self.set(311, string(&value, "recordsDirectory"));
                }
                self.send(320, BM_SETCHECK, usize::from(value["autostart"] == true), 0);
                self.set(
                    321,
                    value["startupWarning"]
                        .as_str()
                        .unwrap_or("自启动时只保留托盘，不打开窗口。"),
                );
                self.set(
                    323,
                    &format!(
                        "接收单文件上限 {:.1} GiB",
                        value["maxFileBytes"].as_f64().unwrap_or(0.) / 1024f64.powi(3)
                    ),
                );
                let pending = !value["pending"].is_null();
                self.enable(108, pending && !self.approving);
                self.enable(109, pending && !self.approving);
                self.set(
                    107,
                    &if pending {
                        format!(
                            "等待确认：{}\r\n设备指纹：{}",
                            string(&value["pending"], "name"),
                            string(&value["pending"], "deviceId")
                        )
                    } else {
                        "尚无待确认的手机".into()
                    },
                );
                if value["peers"] != self.snapshot["peers"] {
                    let paired_selection =
                        matching_row(&value["peers"], self.selected(111, "peers"), &["id"]);
                    let selected: Vec<_> = self.snapshot["peers"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .enumerate()
                        .filter(|(i, _)| self.send(401, LB_GETSEL, *i, 0) > 0)
                        .map(|(_, p)| p["id"].clone())
                        .collect();
                    self.send(401, WM_SETREDRAW, 0, 0);
                    self.send(401, LB_RESETCONTENT, 0, 0);
                    for (i, p) in value["peers"].as_array().into_iter().flatten().enumerate() {
                        let label = format!(
                            "{} · {} · {}",
                            string(p, "name"),
                            &string(p, "id")[..8],
                            if p["inbox"] == true {
                                "可接收"
                            } else {
                                "待手机开启接收"
                            }
                        );
                        self.send(401, LB_ADDSTRING, 0, wide(&label).as_ptr() as isize);
                        if selected.contains(&p["id"]) {
                            self.send(401, LB_SETSEL, 1, i as isize);
                        }
                    }
                    self.send(401, WM_SETREDRAW, 1, 0);
                    self.fit_list(401);
                    self.list(
                        111,
                        value["peers"].as_array().into_iter().flatten().map(|p| {
                            format!(
                                "{} · {} · {} {}",
                                string(p, "name"),
                                &string(p, "id")[..8],
                                if p["online"] == true {
                                    "最近在线"
                                } else {
                                    "未连接"
                                },
                                string(p, "error")
                            )
                        }),
                        paired_selection,
                    );
                    self.enable(112, paired_selection.is_some());
                    self.show_target_count();
                }
                let changed = value["records"] != self.snapshot["records"];
                if changed {
                    let record_selection = if self.record_selected_by_user {
                        matching_row(
                            &value["records"],
                            self.selected(201, "records"),
                            &["source", "id"],
                        )
                    } else {
                        None
                    };
                    self.record_selected_by_user = record_selection.is_some();
                    self.list(
                        201,
                        value["records"].as_array().into_iter().flatten().map(|r| {
                            format!(
                                "[{}] {}",
                                state(string(r, "status")),
                                r["title"]
                                    .as_str()
                                    .filter(|s| !s.is_empty())
                                    .unwrap_or(string(r, "kind"))
                            )
                        }),
                        record_selection.or(Some(0)),
                    );
                }
                if value["outbox"] != self.snapshot["outbox"] {
                    self.list(
                        411,
                        value["outbox"].as_array().into_iter().flatten().map(|r| {
                            format!(
                                "[{}] {} → {}",
                                outgoing_state(string(r, "status")),
                                string(r, "title"),
                                string(r, "name")
                            )
                        }),
                        matching_row(
                            &value["outbox"],
                            self.selected(411, "outbox"),
                            &["target", "id"],
                        ),
                    );
                }
                self.snapshot = value;
                self.outgoing_detail();
                if changed {
                    self.detail();
                }
                if self.invite_expiry > 0 && crate::platform::now() > self.invite_expiry {
                    self.clear_invite("邀请已过期，请重新生成。");
                }
            }
            "invite" => {
                self.invite = string(&value, "invitation").into();
                self.invite_expiry = value["expiresAt"].as_i64().unwrap_or(0);
                self.enable(105, true);
                self.set(104, &self.invite);
                if let Err(e) = self.qr() {
                    self.set(4, &e.to_string());
                    return;
                }
                self.set(
                    4,
                    "一次性邀请已生成，两分钟内有效。请在手机扫码或粘贴，然后在这里确认。",
                );
            }
            "storage" => {
                self.set(301, string(&value, "directory"));
                self.set(311, string(&value, "recordsDirectory"));
                self.set(
                    4,
                    &if let Some(backup) = value["backup"].as_str() {
                        format!("记录已迁移。原记录备份：{backup}")
                    } else {
                        "存储目录已保存。".into()
                    },
                );
            }
            "approve" => {
                self.clear_invite("");
                self.snapshot["pending"] = Value::Null;
                self.enable(108, false);
                self.enable(109, false);
                self.set(4, "配对请求已处理。");
            }
            "send" => self.set(
                4,
                &format!("已为 {} 台设备加入队列，等待手机确认接收。", value["count"]),
            ),
            "outbox-change" => self.set(4, "发送任务已更新。取消不能撤回手机已保存的内容。"),
            "revoke" => self.set(4, "已解除设备配对。"),
            "autostart" => self.set(4, "独立自启动设置已保存。"),
            _ => {}
        }
        if action != "status" {
            self.next_refresh = Instant::now();
        }
    }
    fn clear_invite(&mut self, message: &str) {
        self.invite.clear();
        self.invite_expiry = 0;
        self.enable(105, false);
        self.set(104, message);
        self.clear_qr();
        if self.page == 1 {
            unsafe {
                let _ = ShowWindow(self.control(113), SW_SHOW);
            }
        }
    }
    fn clear_qr(&mut self) {
        self.send(106, STM_SETIMAGE, IMAGE_BITMAP.0 as usize, 0);
        if let Some(bitmap) = self.bitmap.take() {
            unsafe {
                let _ = DeleteObject(bitmap);
            }
        }
    }
    fn qr(&mut self) -> Result<()> {
        self.clear_qr();
        let qr = qrcode::QrCode::new(self.invite.as_bytes())?;
        let size = qr.width();
        let scale = ((260. * self.window.scale_factor()) as usize / (size + 8)).max(1);
        let width = (size + 8) * scale;
        let mut pixels = vec![0xffffffffu32; width * width];
        for y in 0..size {
            for x in 0..size {
                if qr[(x, y)] == qrcode::Color::Dark {
                    for yy in 0..scale {
                        for xx in 0..scale {
                            pixels[((y + 4) * scale + yy) * width + (x + 4) * scale + xx] =
                                0xff000000;
                        }
                    }
                }
            }
        }
        let bitmap = unsafe {
            CreateBitmap(
                width as i32,
                width as i32,
                1,
                32,
                Some(pixels.as_ptr().cast()),
            )
        };
        anyhow::ensure!(!bitmap.is_invalid(), "无法生成二维码图像");
        self.send(
            106,
            STM_SETIMAGE,
            IMAGE_BITMAP.0 as usize,
            bitmap.0 as isize,
        );
        self.bitmap = Some(bitmap);
        unsafe {
            let _ = ShowWindow(self.control(113), SW_HIDE);
        }
        Ok(())
    }
}
fn matching_row(rows: &Value, selected: Option<&Value>, keys: &[&str]) -> Option<usize> {
    let selected = selected?;
    rows.as_array()?
        .iter()
        .position(|row| keys.iter().all(|key| row[key] == selected[key]))
}
fn string<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or("")
}
fn state(status: &str) -> &str {
    match status {
        "delivered" => "已送达",
        "ready" => "等待上传",
        "uploading" => "接收中",
        "uploaded" => "等待校验",
        _ => status,
    }
}
fn timestamp(milliseconds: i64) -> String {
    use windows::Win32::System::Time::{FileTimeToSystemTime, SystemTimeToTzSpecificLocalTime};
    let ticks = ((milliseconds as i128 + 11644473600000) * 10000) as u64;
    let file = FILETIME {
        dwLowDateTime: ticks as u32,
        dwHighDateTime: (ticks >> 32) as u32,
    };
    let mut utc = SYSTEMTIME::default();
    let mut local = SYSTEMTIME::default();
    unsafe {
        if FileTimeToSystemTime(&file, &mut utc).is_err()
            || SystemTimeToTzSpecificLocalTime(None, &utc, &mut local).is_err()
        {
            return String::new();
        }
    }
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}",
        local.wYear, local.wMonth, local.wDay, local.wHour, local.wMinute, local.wSecond
    )
}
impl Drop for View {
    fn drop(&mut self) {
        if let Some(mut child) = self.picker.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        self.clear_qr();
        unsafe {
            let _ = RemoveWindowSubclass(self.hwnd(), Some(messages), 1);
            for control in self.controls.values() {
                let _ = RemoveWindowSubclass(control.hwnd, Some(control_keys), 2);
                let _ = DestroyWindow(control.hwnd);
            }
            for font in &self.fonts {
                let _ = DeleteObject(*font);
            }
        }
    }
}

fn outgoing_state(status: &str) -> &str {
    match status {
        "queued" => "等待接收",
        "delivered" => "已送达",
        "failed" => "失败",
        "cancelled" => "已取消",
        _ => status,
    }
}
