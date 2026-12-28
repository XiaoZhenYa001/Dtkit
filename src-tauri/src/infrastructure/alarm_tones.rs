//! Built-in sounds are materialized as ordinary managed audio files, so both
//! the WebView and the native background player use the same selected asset.
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::Path,
    sync::Mutex,
};

static INSTALL_LOCK: Mutex<()> = Mutex::new(());
const TONES: &[(&str, &[u8])] = &[
    (
        "dtkit-林间微风.wav",
        include_bytes!("../../assets/alarm-tones/dtkit-林间微风.wav"),
    ),
    (
        "dtkit-星河八音盒.wav",
        include_bytes!("../../assets/alarm-tones/dtkit-星河八音盒.wav"),
    ),
    (
        "dtkit-晴空钢琴.wav",
        include_bytes!("../../assets/alarm-tones/dtkit-晴空钢琴.wav"),
    ),
    (
        "dtkit-云端竖琴.wav",
        include_bytes!("../../assets/alarm-tones/dtkit-云端竖琴.wav"),
    ),
    (
        "dtkit-活力晨醒.wav",
        include_bytes!("../../assets/alarm-tones/dtkit-活力晨醒.wav"),
    ),
    (
        "dtkit-晨光.wav",
        include_bytes!("../../assets/alarm-tones/dtkit-晨光.wav"),
    ),
    (
        "dtkit-水滴.wav",
        include_bytes!("../../assets/alarm-tones/dtkit-水滴.wav"),
    ),
    (
        "dtkit-轻钟.wav",
        include_bytes!("../../assets/alarm-tones/dtkit-轻钟.wav"),
    ),
];

pub(crate) fn ensure_builtin_tones(directory: &Path) -> Result<(), String> {
    let _guard = INSTALL_LOCK.lock().map_err(|_| "提示音目录不可用")?;
    fs::create_dir_all(directory).map_err(|e| format!("创建音频目录失败: {e}"))?;
    for (name, bytes) in TONES {
        let path = directory.join(name);
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                if let Err(error) = file.write_all(bytes).and_then(|_| file.sync_all()) {
                    drop(file);
                    let _ = fs::remove_file(&path);
                    return Err(format!("保存内置提示音失败: {error}"));
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => (),
            Err(error) => return Err(format!("创建内置提示音失败: {error}")),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn installs_valid_wavs_without_overwriting_existing_audio() {
        let root = std::env::temp_dir().join(format!("dtkit-tone-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join(TONES[0].0), b"user audio").unwrap();
        ensure_builtin_tones(&root).unwrap();
        ensure_builtin_tones(&root).unwrap();
        assert_eq!(fs::read(root.join(TONES[0].0)).unwrap(), b"user audio");
        for (name, _) in &TONES[1..] {
            let data = fs::read(root.join(name)).unwrap();
            assert_eq!(&data[..4], b"RIFF");
            assert_eq!(&data[8..12], b"WAVE");
            assert!(data.len() > 1000);
        }
        fs::remove_dir_all(root).unwrap();
    }
}
