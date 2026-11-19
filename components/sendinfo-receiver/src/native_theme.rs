//! Event-driven GDI styling: two owned brushes, no bitmap cache or animation timer.
use std::cell::Cell;
use windows::Win32::{
    Foundation::*,
    Graphics::Gdi::*,
    UI::{Accessibility::*, Controls::*, WindowsAndMessaging::*},
};

const fn rgb(r: u32, g: u32, b: u32) -> COLORREF {
    COLORREF(r | (g << 8) | (b << 16))
}
pub struct Theme {
    pub page: Cell<u8>,
    pub scale: Cell<f64>,
    high_contrast: Cell<bool>,
    background: HBRUSH,
    surface: HBRUSH,
}
impl Theme {
    pub fn new(scale: f64) -> Self {
        let theme = Self {
            page: Cell::new(1),
            scale: Cell::new(scale),
            high_contrast: Cell::new(false),
            background: unsafe { CreateSolidBrush(rgb(241, 246, 245)) },
            surface: unsafe { CreateSolidBrush(rgb(255, 255, 255)) },
        };
        theme.refresh_accessibility();
        theme
    }
    pub fn refresh_accessibility(&self) {
        let mut contrast = HIGHCONTRASTW {
            cbSize: std::mem::size_of::<HIGHCONTRASTW>() as u32,
            ..Default::default()
        };
        if unsafe {
            SystemParametersInfoW(
                SPI_GETHIGHCONTRAST,
                contrast.cbSize,
                Some((&mut contrast as *mut HIGHCONTRASTW).cast()),
                SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
            )
        }
        .is_ok()
        {
            self.high_contrast
                .set(contrast.dwFlags.contains(HCF_HIGHCONTRASTON));
        }
    }
    fn color(&self, normal: COLORREF, system: SYS_COLOR_INDEX) -> COLORREF {
        if self.high_contrast.get() {
            unsafe { COLORREF(GetSysColor(system)) }
        } else {
            normal
        }
    }
    fn bg(&self) -> COLORREF {
        self.color(rgb(241, 246, 245), COLOR_WINDOW)
    }
    fn paper(&self) -> COLORREF {
        self.color(rgb(255, 255, 255), COLOR_WINDOW)
    }
    fn ink(&self) -> COLORREF {
        self.color(rgb(30, 55, 51), COLOR_WINDOWTEXT)
    }
    fn muted(&self) -> COLORREF {
        self.color(rgb(83, 105, 100), COLOR_WINDOWTEXT)
    }
    fn accent(&self) -> COLORREF {
        self.color(rgb(15, 118, 110), COLOR_HIGHLIGHT)
    }
    fn border(&self) -> COLORREF {
        self.color(rgb(204, 220, 215), COLOR_WINDOWTEXT)
    }
    fn brush(&self, outside: bool) -> HBRUSH {
        if self.high_contrast.get() {
            unsafe { GetSysColorBrush(COLOR_WINDOW) }
        } else if outside {
            self.background
        } else {
            self.surface
        }
    }
    pub unsafe fn control_color(&self, dc: HDC, hwnd: HWND) -> LRESULT {
        let id = GetDlgCtrlID(hwnd);
        let outside = (1..=5).contains(&id);
        let muted = matches!(
            id,
            3 | 4 | 5 | 103 | 113 | 114 | 304 | 314 | 321 | 323 | 409
        );
        SetBkColor(dc, if outside { self.bg() } else { self.paper() });
        SetTextColor(dc, if muted { self.muted() } else { self.ink() });
        LRESULT(self.brush(outside).0 as isize)
    }
    unsafe fn rounded(&self, dc: HDC, rect: RECT, fill: COLORREF, border: COLORREF, radius: i32) {
        let saved = SaveDC(dc);
        SelectObject(dc, GetStockObject(DC_BRUSH));
        SetDCBrushColor(dc, fill);
        SelectObject(dc, GetStockObject(DC_PEN));
        SetDCPenColor(dc, border);
        let _ = RoundRect(
            dc,
            rect.left,
            rect.top,
            rect.right,
            rect.bottom,
            radius,
            radius,
        );
        let _ = RestoreDC(dc, saved);
    }
    pub unsafe fn background(&self, hwnd: HWND, dc: HDC) {
        let mut rect = RECT::default();
        let _ = GetClientRect(hwnd, &mut rect);
        FillRect(dc, &rect, self.brush(true));
        let scale = self.scale.get();
        let px = |value: i32| (f64::from(value) * scale) as i32;
        let card = RECT {
            left: px(24),
            top: px(138),
            right: rect.right - px(24),
            bottom: rect.bottom - px(102),
        };
        self.rounded(dc, card, self.paper(), self.border(), px(18));
    }
    pub unsafe fn button(&self, draw: &DRAWITEMSTRUCT) {
        let id = draw.CtlID;
        let nav = (10..=13).contains(&id);
        let selected = nav && id == u32::from(self.page.get()) + 9;
        let primary = matches!(id, 102 | 108 | 303 | 313 | 407 | 408);
        let danger = matches!(id, 112 | 322);
        let disabled = draw.itemState.0 & ODS_DISABLED.0 != 0;
        let pressed = draw.itemState.0 & ODS_SELECTED.0 != 0;
        let active = selected || primary;
        let (fill, text, border) = if disabled {
            (
                self.color(rgb(241, 245, 243), COLOR_BTNFACE),
                self.color(rgb(125, 141, 136), COLOR_GRAYTEXT),
                self.border(),
            )
        } else if active {
            (
                self.accent(),
                self.color(rgb(255, 255, 255), COLOR_HIGHLIGHTTEXT),
                self.accent(),
            )
        } else if pressed {
            (
                self.color(rgb(219, 237, 231), COLOR_BTNFACE),
                self.ink(),
                self.accent(),
            )
        } else if nav {
            (self.bg(), self.muted(), self.bg())
        } else {
            (
                self.paper(),
                if danger {
                    self.color(rgb(169, 50, 60), COLOR_WINDOWTEXT)
                } else {
                    self.ink()
                },
                self.border(),
            )
        };
        let dc = draw.hDC;
        let saved = SaveDC(dc);
        FillRect(dc, &draw.rcItem, self.brush(nav));
        let scale = self.scale.get();
        let px = |v: i32| (f64::from(v) * scale) as i32;
        self.rounded(dc, draw.rcItem, fill, border, px(12));
        let font = SendMessageW(draw.hwndItem, WM_GETFONT, WPARAM(0), LPARAM(0));
        SelectObject(dc, HGDIOBJ(font.0 as _));
        SetBkMode(dc, TRANSPARENT);
        SetTextColor(dc, text);
        let mut label = [0u16; 256];
        let len = GetWindowTextW(draw.hwndItem, &mut label) as usize;
        let mut rect = draw.rcItem;
        rect.left += px(10);
        rect.right -= px(10);
        if pressed {
            rect.top += px(1);
        }
        DrawTextW(
            dc,
            &mut label[..len],
            &mut rect,
            DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS,
        );
        if draw.itemState.0 & ODS_FOCUS.0 != 0 && draw.itemState.0 & ODS_NOFOCUSRECT.0 == 0 {
            let mut focus = draw.rcItem;
            focus.left += px(4);
            focus.top += px(4);
            focus.right -= px(4);
            focus.bottom -= px(4);
            let _ = DrawFocusRect(dc, &focus);
        }
        let _ = RestoreDC(dc, saved);
    }
}
impl Drop for Theme {
    fn drop(&mut self) {
        unsafe {
            let _ = DeleteObject(self.background);
            let _ = DeleteObject(self.surface);
        }
    }
}
