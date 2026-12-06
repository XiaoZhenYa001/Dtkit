use md5::Md5;
use sha1::Sha1;
use sha2::{Digest, Sha256, Sha512};
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::PathBuf;
use tauri::{AppHandle, Emitter};

const FILE_HASH_BUFFER_BYTES: usize = 256 * 1024;
const PROGRESS_EMIT_STEP_BYTES: u64 = 1024 * 1024;

/// 计算文本的哈希值（在阻塞线程池执行，避免超长文本阻塞 UI 线程）
#[tauri::command]
pub(crate) async fn calculate_text_hash(
    text: String,
    algorithms: Vec<String>,
    uppercase: bool,
) -> Result<HashMap<String, String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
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
    })
    .await
    .map_err(|error| format!("文本哈希计算任务异常结束: {error}"))?
}

/// 计算文件的哈希值（流式读取 + 独立阻塞线程池，避免占用 Tokio 工作线程）
#[tauri::command]
pub(crate) async fn calculate_file_hash(
    app: AppHandle,
    file_path: String,
    algorithms: Vec<String>,
    uppercase: bool,
    task_id: String,
) -> Result<HashMap<String, String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = PathBuf::from(&file_path);
        if !path.exists() {
            return Err("文件不存在".to_string());
        }

        let file = File::open(&path).map_err(|e| format!("无法打开文件: {e}"))?;
        let file_size = file.metadata().map_err(|e| e.to_string())?.len();
        let mut reader = BufReader::with_capacity(FILE_HASH_BUFFER_BYTES, file);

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

        let mut buffer = vec![0u8; FILE_HASH_BUFFER_BYTES];
        let mut total_read: u64 = 0;
        let mut last_progress: u64 = 0;

        loop {
            let bytes_read = reader
                .read(&mut buffer)
                .map_err(|e| format!("读取文件失败: {e}"))?;
            if bytes_read == 0 {
                break;
            }

            let chunk = &buffer[..bytes_read];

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

            if total_read.saturating_sub(last_progress) > PROGRESS_EMIT_STEP_BYTES
                || total_read == file_size
            {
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
    })
    .await
    .map_err(|error| format!("文件哈希计算任务异常结束: {error}"))?
}
