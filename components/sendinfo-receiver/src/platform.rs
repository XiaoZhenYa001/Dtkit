use anyhow::{bail, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rand::RngCore;
use sha2::{Digest, Sha256};
use std::path::Path;

pub fn token() -> String {
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}
pub fn hash(bytes: impl AsRef<[u8]>) -> String {
    hex::encode(Sha256::digest(bytes.as_ref()))
}
pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

/// Publish within the destination volume without replacing an existing file.
/// A rename also works on file systems that do not support hard links.
pub fn publish_file(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{
        core::PCWSTR,
        Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH},
    };
    let from: Vec<u16> = from.as_os_str().encode_wide().chain(Some(0)).collect();
    let to: Vec<u16> = to.as_os_str().encode_wide().chain(Some(0)).collect();
    unsafe {
        MoveFileExW(
            PCWSTR(from.as_ptr()),
            PCWSTR(to.as_ptr()),
            MOVEFILE_WRITE_THROUGH,
        )
    }
    .map_err(|error| std::io::Error::from_raw_os_error(error.code().0 & 0xffff))
}

#[cfg(windows)]
pub fn protect(bytes: &[u8], decrypt: bool) -> Result<Vec<u8>> {
    use windows::Win32::{
        Foundation::{LocalFree, HLOCAL},
        Security::Cryptography::*,
    };
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into()?,
        pbData: bytes.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        if decrypt {
            CryptUnprotectData(
                &input,
                None,
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )?;
        } else {
            CryptProtectData(
                &input,
                None,
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )?;
        }
        let result = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        std::ptr::write_bytes(output.pbData, 0, output.cbData as usize);
        let _ = LocalFree(HLOCAL(output.pbData.cast()));
        Ok(result)
    }
}
#[cfg(not(windows))]
pub fn protect(_: &[u8], _: bool) -> Result<Vec<u8>> {
    bail!("目前仅支持 Windows")
}

pub fn clipboard(text: &str) -> Result<()> {
    if text.contains('\0') {
        bail!("剪贴板文本不能包含空字符")
    }
    #[cfg(windows)]
    {
        clipboard_win::set_clipboard_string(text)
            .map_err(|e| anyhow::anyhow!("写入剪贴板失败: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        bail!("目前仅支持 Windows")
    }
}

#[cfg(windows)]
pub fn autostart(data: &Path, change: Option<bool>) -> Result<bool> {
    startup_registration(
        data,
        change,
        r"Software\Microsoft\Windows\CurrentVersion\Run",
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run",
    )
}
#[cfg(windows)]
fn startup_registration(
    data: &Path,
    change: Option<bool>,
    run_path: &str,
    approval_path: &str,
) -> Result<bool> {
    use winreg::{enums::*, RegKey};
    let current = std::env::current_exe()?;
    let name = format!(
        "DtKit.SendInfo.{}",
        &hash(data.to_string_lossy().as_bytes())[..16]
    );
    let command = format!(
        "\"{}\" --serve --data-dir \"{}\"",
        current.display(),
        data.display()
    );
    if command.encode_utf16().count() > 260
        || data
            .to_string_lossy()
            .chars()
            .any(|c| c == '"' || c.is_control())
        || data.to_string_lossy().ends_with('\\')
    {
        bail!("自启动路径过长或包含无效字符")
    }
    let root = RegKey::predef(HKEY_CURRENT_USER);
    let key = if change.is_some() {
        root.create_subkey_with_flags(run_path, KEY_QUERY_VALUE | KEY_SET_VALUE)?
            .0
    } else {
        match root.open_subkey_with_flags(run_path, KEY_READ) {
            Ok(key) => key,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(error) => return Err(error.into()),
        }
    };
    let existing = key.get_value::<String, _>(&name).ok();
    if let Some(enabled) = change {
        if existing.as_ref().is_some_and(|value| value != &command) {
            bail!("启动项指向其他位置，请先在 Windows 启动应用中处理")
        }
        if enabled {
            key.set_value(&name, &command)?;
        } else if existing.is_some() {
            key.delete_value(&name)?;
        }
    }
    // Do not override a Windows StartupApproved disable decision.
    let registered = key.get_value::<String, _>(&name).ok().as_deref() == Some(&command);
    let approval = root
        .open_subkey(approval_path)
        .ok()
        .and_then(|key| key.get_raw_value(&name).ok());
    let allowed = approval
        .map(|value| {
            value
                .bytes
                .get(..4)
                .map(|v| u32::from_le_bytes(v.try_into().unwrap()))
                .is_some_and(|v| v == 2 || v == 6)
        })
        .unwrap_or(true);
    if change == Some(true) && !allowed {
        bail!("已登记，但 Windows 禁用了此启动项，请在系统启动应用中启用")
    }
    Ok(registered && allowed)
}
#[cfg(not(windows))]
pub fn autostart(_: &Path, _: Option<bool>) -> Result<bool> {
    bail!("目前仅支持 Windows")
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use winreg::{enums::*, RegKey, RegValue};
    #[test]
    fn startup_round_trip_preserves_windows_disable_and_foreign_entries() -> Result<()> {
        let root = RegKey::predef(HKEY_CURRENT_USER);
        let branch = format!(r"Software\DtKitTests\SendInfo-{}", uuid::Uuid::new_v4());
        struct Cleanup(String);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = RegKey::predef(HKEY_CURRENT_USER).delete_subkey_all(&self.0);
            }
        }
        let _cleanup = Cleanup(branch.clone());
        let run = format!(r"{branch}\Run");
        let approval = format!(r"{branch}\Approval");
        let data = Path::new(r"D:\SendInfo Test");
        let name = format!(
            "DtKit.SendInfo.{}",
            &hash(data.to_string_lossy().as_bytes())[..16]
        );
        assert!(!startup_registration(data, None, &run, &approval)?);
        assert!(
            root.open_subkey(&run).is_err(),
            "reading status must not create a key"
        );
        assert!(startup_registration(data, Some(true), &run, &approval)?);
        let key = root.open_subkey_with_flags(&run, KEY_ALL_ACCESS)?;
        let command: String = key.get_value(&name)?;
        assert!(command.ends_with("--serve --data-dir \"D:\\SendInfo Test\""));
        let approval_key = root.create_subkey(&approval)?.0;
        let disabled = RegValue {
            vtype: REG_BINARY,
            bytes: 3u32.to_le_bytes().into_iter().chain([0u8; 8]).collect(),
        };
        approval_key.set_raw_value(&name, &disabled)?;
        assert!(!startup_registration(data, None, &run, &approval)?);
        assert!(startup_registration(data, Some(true), &run, &approval).is_err());
        assert_eq!(approval_key.get_raw_value(&name)?.bytes, disabled.bytes);
        assert!(!startup_registration(data, Some(false), &run, &approval)?);
        assert!(key.get_value::<String, _>(&name).is_err());
        key.set_value(&name, &"foreign command")?;
        assert!(startup_registration(data, Some(true), &run, &approval).is_err());
        assert!(startup_registration(data, Some(false), &run, &approval).is_err());
        assert_eq!(key.get_value::<String, _>(&name)?, "foreign command");
        Ok(())
    }
    #[test]
    fn protected_state_round_trips_without_plaintext() -> Result<()> {
        let plain = b"sendinfo-private-test";
        let encoded = protect(plain, false)?;
        assert!(!encoded.windows(plain.len()).any(|part| part == plain));
        assert_eq!(protect(&encoded, true)?, plain);
        Ok(())
    }
}
