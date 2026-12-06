//! Crash-safe atomic file persistence shared by infrastructure modules.
//!
//! Writes to a unique sibling temporary file, flushes OS buffers via `sync_all`,
//! and commits with a rollback-safe backup swap on Windows/POSIX filesystems.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(1);

pub(crate) fn atomic_write_synced(path: &Path, bytes: &[u8], label: &str) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("{label}缺少有效的父目录"))?;
    fs::create_dir_all(parent).map_err(|error| format!("创建{label}目录失败: {error}"))?;

    let stem = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("data");
    let seq = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let temporary = parent.join(format!(".{stem}.{pid}.{seq}.tmp"));
    let backup = parent.join(format!(".{stem}.{pid}.{seq}.bak"));

    let write_result = (|| -> std::io::Result<()> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(error) = write_result {
        let _ = fs::remove_file(&temporary);
        return Err(format!("写入{label}失败: {error}"));
    }

    if !path.exists() {
        if let Err(error) = fs::rename(&temporary, path) {
            let _ = fs::remove_file(&temporary);
            return Err(format!("提交{label}失败: {error}"));
        }
        return Ok(());
    }

    // Attempt direct replace first (atomic on POSIX and supported Windows builds),
    // falling back to backup-swap when the destination exists on Windows.
    if fs::rename(&temporary, path).is_ok() {
        return Ok(());
    }

    let _ = fs::remove_file(&backup);
    if let Err(error) = fs::rename(path, &backup) {
        let _ = fs::remove_file(&temporary);
        return Err(format!("备份旧{label}失败: {error}"));
    }

    if let Err(error) = fs::rename(&temporary, path) {
        let _ = fs::rename(&backup, path);
        let _ = fs::remove_file(&temporary);
        return Err(format!("提交{label}失败: {error}"));
    }

    let _ = fs::remove_file(&backup);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_dir(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("dtkit-fs-atomic-{name}-{}", uuid::Uuid::new_v4()))
    }

    #[test]
    fn creates_overwrites_and_leaves_no_temp_artifacts() {
        let root = temp_dir("roundtrip");
        let target = root.join("nested").join("config.json");

        atomic_write_synced(&target, br#"{"v":1}"#, "测试配置").unwrap();
        assert_eq!(fs::read(&target).unwrap(), br#"{"v":1}"#);

        atomic_write_synced(&target, br#"{"v":2,"ok":true}"#, "测试配置").unwrap();
        assert_eq!(fs::read(&target).unwrap(), br#"{"v":2,"ok":true}"#);

        let entries: Vec<_> = fs::read_dir(target.parent().unwrap())
            .unwrap()
            .flatten()
            .collect();
        assert_eq!(entries.len(), 1);
        let _ = fs::remove_dir_all(&root);
    }
}
