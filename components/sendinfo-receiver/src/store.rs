use crate::platform::{hash, now, protect};
use anyhow::{bail, Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Clone, Serialize, Deserialize)]
pub struct Identity {
    pub cert: String,
    pub key: String,
    pub id: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub version: u32,
    pub id: String,
    pub source_device_id: String,
    pub target_device_id: String,
    pub kind: String,
    pub created_at: i64,
    pub expires_at: i64,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub file_name: String,
    #[serde(default)]
    pub mime_type: String,
    #[serde(default)]
    pub size: i64,
}
impl Message {
    pub fn validate(&self, identity: &str) -> Result<()> {
        uuid::Uuid::parse_str(&self.id)?;
        if self.version != 1
            || self.target_device_id != identity
            || self.source_device_id.len() != 64
        {
            bail!("版本或设备不匹配")
        }
        if !["sms", "text", "clipboard", "file"].contains(&self.kind.as_str()) {
            bail!("不支持的消息类型")
        }
        if self.body.len() > 128 * 1024
            || self.title.len() > 1024
            || self.file_name.len() > 1024
            || self.mime_type.len() > 256
        {
            bail!("消息过长")
        }
        if self.created_at <= 0 || self.created_at > now() + 300_000 || self.expires_at < 0 {
            bail!("消息时间无效，请检查设备时钟")
        }
        if self.kind == "file" && (self.size < -1 || self.file_name.is_empty()) {
            bail!("文件元数据无效")
        }
        Ok(())
    }
    pub fn unexpired(&self) -> Result<()> {
        if self.expires_at > 0 && self.expires_at <= now() {
            bail!("消息已过期")
        }
        Ok(())
    }
}
pub struct Store {
    pub db: Connection,
    pub dir: PathBuf,
    pub files_dir: PathBuf,
    pub records_dir: PathBuf,
    pub identity: Identity,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Storage {
    files_directory: PathBuf,
    records_directory: PathBuf,
}
fn writable_directory(path: &Path) -> Result<PathBuf> {
    if !path.is_absolute() {
        bail!("请选择绝对目录路径")
    }
    std::fs::create_dir_all(path).context("无法创建目录")?;
    // Keep ordinary Windows paths for display, while resolving aliases for comparisons.
    let canonical = std::fs::canonicalize(path).context("目录不可用")?;
    let canonical = canonical.to_string_lossy();
    let path = if let Some(unc) = canonical.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{unc}"))
    } else {
        PathBuf::from(canonical.strip_prefix(r"\\?\").unwrap_or(&canonical))
    };
    let probe = path.join(format!(".sendinfo-write-test-{}", uuid::Uuid::new_v4()));
    let file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
        .context("目录不可写")?;
    drop(file);
    std::fs::remove_file(probe)?;
    Ok(path)
}
impl Store {
    pub fn open(dir: &Path, installation_storage: Option<&Path>) -> Result<Self> {
        let config_path = dir.join("storage.json");
        let configured = config_path.exists();
        let legacy = Storage {
            files_directory: dir.join("Received"),
            records_directory: dir.into(),
        };
        let defaults = installation_storage
            .map(|root| Storage {
                files_directory: root.join("Received"),
                records_directory: root.join("SendInfo"),
            })
            .unwrap_or_else(|| legacy.clone());
        let config: Storage = if configured {
            serde_json::from_slice(&std::fs::read(config_path)?)?
        } else if dir.join("receiver.sqlite3").is_file() {
            // Open the previous identity first, then migrate through the existing backup path.
            legacy.clone()
        } else {
            defaults.clone()
        };
        if !config.files_directory.is_absolute() || !config.records_directory.is_absolute() {
            bail!("存储配置必须使用绝对路径")
        }
        let records_dir = config.records_directory;
        // Never silently generate a new identity when a moved database is unavailable.
        if configured && !records_dir.join("receiver.sqlite3").is_file() {
            bail!("记录数据库不可用，请恢复记录目录后重新启动组件")
        }
        let files_dir = config.files_directory;
        std::fs::create_dir_all(&files_dir)?;
        std::fs::create_dir_all(&records_dir).context("无法创建短信／文字记录目录")?;
        std::fs::create_dir_all(dir.join("Incoming"))?;
        let db = Connection::open(records_dir.join("receiver.sqlite3"))?;
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA cache_size=-1024;
          CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value BLOB NOT NULL);
          CREATE TABLE IF NOT EXISTS peers(id TEXT PRIMARY KEY, name TEXT NOT NULL, token TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1);
          CREATE TABLE IF NOT EXISTS messages(source TEXT NOT NULL, id TEXT NOT NULL, digest TEXT NOT NULL, kind TEXT NOT NULL,
            payload BLOB NOT NULL, status TEXT NOT NULL, updated INTEGER NOT NULL, checksum TEXT, path TEXT, PRIMARY KEY(source,id));
          CREATE TABLE IF NOT EXISTS clipboard_clock(source TEXT PRIMARY KEY, stamp INTEGER NOT NULL);
          CREATE INDEX IF NOT EXISTS message_history ON messages(updated DESC);")?;
        let saved: Option<Vec<u8>> = db
            .query_row("SELECT value FROM settings WHERE key='identity'", [], |r| {
                r.get(0)
            })
            .optional()?;
        let identity = if let Some(bytes) = saved {
            serde_json::from_slice(&protect(&bytes, true)?)?
        } else {
            let rcgen::CertifiedKey { cert, key_pair } =
                rcgen::generate_simple_self_signed(vec!["localhost".into()])?;
            let id = Identity {
                id: hash(cert.der()),
                cert: cert.pem(),
                key: key_pair.serialize_pem(),
            };
            db.execute(
                "INSERT INTO settings VALUES('identity', ?1)",
                [protect(&serde_json::to_vec(&id)?, false)?],
            )?;
            id
        };
        let mut store = Self {
            db,
            dir: dir.to_path_buf(),
            files_dir,
            records_dir,
            identity,
        };
        crate::outbox::initialize(&store)?;
        // An interrupted upload must restart from byte zero, never append.
        let legacy_tasks = store.db.prepare("SELECT source,id FROM messages WHERE kind='file' AND status!='delivered' AND path IS NULL")?
            .query_map([], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?)))?.collect::<Result<Vec<_>,_>>()?;
        for (source, id) in legacy_tasks {
            let message = store.message(&source, &id)?;
            store.db.execute(
                "UPDATE messages SET path=?3 WHERE source=?1 AND id=?2",
                params![source, id, store.new_file_path(&message).to_string_lossy()],
            )?;
        }
        let interrupted = store
            .db
            .prepare("SELECT source,id FROM messages WHERE status!='delivered'")?
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        for (source, id) in interrupted {
            let _ = std::fs::remove_file(store.part(&source, &id)?);
        }
        store.db.execute("UPDATE messages SET status='ready',checksum=NULL WHERE status='uploading' OR status='uploaded'", [])?;
        for entry in std::fs::read_dir(dir.join("Incoming"))? {
            let entry = entry?;
            if entry.file_type()?.is_file() && entry.path().extension().is_some_and(|v| v == "part")
            {
                std::fs::remove_file(entry.path())?;
            }
        }
        let same_directory = |a: &Path, b: &Path| {
            a == b
                || std::fs::canonicalize(a)
                    .ok()
                    .zip(std::fs::canonicalize(b).ok())
                    .is_some_and(|(a, b)| a == b)
        };
        let update_files = installation_storage.is_some()
            && same_directory(&store.files_dir, &legacy.files_directory);
        let update_records = installation_storage.is_some()
            && same_directory(&store.records_dir, &legacy.records_directory);
        if !configured || update_files || update_records {
            let files =
                update_files.then(|| defaults.files_directory.to_string_lossy().into_owned());
            let records =
                update_records.then(|| defaults.records_directory.to_string_lossy().into_owned());
            store.set_storage(files.as_deref(), records.as_deref())?;
        }
        Ok(store)
    }
    pub fn auth(&self, device: &str, token: &str) -> Result<()> {
        let expected: Option<String> = self
            .db
            .query_row(
                "SELECT token FROM peers WHERE id=?1 AND enabled=1",
                [device],
                |r| r.get(0),
            )
            .optional()?;
        if expected.as_deref() != Some(hash(token).as_str()) {
            bail!("设备未授权")
        }
        Ok(())
    }
    pub fn row(&self, device: &str, id: &str) -> Result<Option<(String, String)>> {
        Ok(self
            .db
            .query_row(
                "SELECT digest,status FROM messages WHERE source=?1 AND id=?2",
                params![device, id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?)
    }
    pub fn message(&self, device: &str, id: &str) -> Result<Message> {
        let bytes: Vec<u8> = self.db.query_row(
            "SELECT payload FROM messages WHERE source=?1 AND id=?2",
            params![device, id],
            |r| r.get(0),
        )?;
        Ok(serde_json::from_slice(&protect(&bytes, true)?)?)
    }
    pub fn accept(&mut self, message: &Message, max_file: u64) -> Result<String> {
        message.validate(&self.identity.id)?;
        let bytes = serde_json::to_vec(message)?;
        let digest = hash(&bytes);
        if let Some((previous, status)) = self.row(&message.source_device_id, &message.id)? {
            if previous != digest {
                bail!("同一消息 ID 的内容发生变化")
            }
            if status == "delivered" {
                return Ok(status);
            }
            message.unexpired()?;
            if message.kind == "file" {
                return Ok("ready".into());
            }
        }
        message.unexpired()?;
        let count: i64 = self.db.query_row(
            "SELECT count(*) FROM messages WHERE source=?1 AND status!='delivered'",
            [&message.source_device_id],
            |r| r.get(0),
        )?;
        if count >= 128 {
            bail!("未完成任务已达上限")
        }
        let total: i64 = self
            .db
            .query_row("SELECT count(*) FROM messages", [], |r| r.get(0))?;
        if total >= 100_000 {
            bail!("回执记录已达容量上限")
        }
        if message.kind == "file" && message.size > max_file as i64 {
            bail!("文件超过接收大小上限")
        }
        let status = if message.kind == "file" {
            "ready"
        } else {
            "delivered"
        };
        if message.kind == "clipboard" {
            let stamp: i64 = self
                .db
                .query_row(
                    "SELECT stamp FROM clipboard_clock WHERE source=?1",
                    [&message.source_device_id],
                    |r| r.get(0),
                )
                .optional()?
                .unwrap_or(0);
            if message.created_at < stamp {
                bail!("剪贴板事件已过时")
            }
            crate::platform::clipboard(&message.body)?;
        }
        let path = if message.kind == "file" {
            Some(self.new_file_path(message).to_string_lossy().into_owned())
        } else {
            None
        };
        let tx = self.db.transaction()?;
        // Clipboard bodies are never retained; the digest and receipt still prevent replay.
        let payload = if message.kind == "clipboard" {
            vec![]
        } else {
            protect(&bytes, false)?
        };
        tx.execute("INSERT OR REPLACE INTO messages(source,id,digest,kind,payload,status,updated,path) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
            params![message.source_device_id,message.id,digest,message.kind,payload,status,now(),path])?;
        if message.kind == "clipboard" {
            tx.execute(
                "INSERT OR REPLACE INTO clipboard_clock VALUES(?1,?2)",
                params![message.source_device_id, message.created_at],
            )?;
        }
        tx.commit()?;
        self.db.execute("UPDATE messages SET payload=x'' WHERE status='delivered' AND rowid NOT IN (SELECT rowid FROM messages WHERE status='delivered' ORDER BY updated DESC LIMIT 200)", [])?;
        Ok(status.into())
    }
    fn saved_path(&self, source: &str, id: &str) -> Result<Option<PathBuf>> {
        Ok(self
            .db
            .query_row(
                "SELECT path FROM messages WHERE source=?1 AND id=?2",
                params![source, id],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten()
            .map(PathBuf::from))
    }
    pub fn part(&self, source: &str, id: &str) -> Result<PathBuf> {
        let directory = if let Some(path) = self.saved_path(source, id)? {
            path.parent()
                .context("文件目标路径无效")?
                .join(".sendinfo-incoming")
        } else {
            self.dir.join("Incoming")
        };
        Ok(directory.join(format!("{}-{id}.part", hash(source))))
    }
    pub fn final_path(&self, message: &Message) -> Result<PathBuf> {
        Ok(self
            .saved_path(&message.source_device_id, &message.id)?
            .unwrap_or_else(|| self.new_file_path(message)))
    }
    fn new_file_path(&self, message: &Message) -> PathBuf {
        let clean: String = message
            .file_name
            .chars()
            .filter(|c| c.is_alphanumeric() || ['.', '-', '_', ' '].contains(c))
            .take(90)
            .collect();
        self.files_dir.join(format!(
            "{}-{}-{}",
            &hash(&message.source_device_id)[..12],
            message.id,
            clean.trim_end_matches([' ', '.'])
        ))
    }
    pub fn cleanup(&self) -> Result<()> {
        crate::outbox::cleanup(self)?;
        let mut stmt = self.db.prepare("SELECT source,id FROM messages WHERE status!='delivered' AND status!='uploading' AND updated<?1")?;
        let rows = stmt
            .query_map([now() - 86_400_000], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        for (source, id) in rows {
            let _ = std::fs::remove_file(self.part(&source, &id)?);
            self.db.execute(
                "DELETE FROM messages WHERE source=?1 AND id=?2",
                params![source, id],
            )?;
        }
        Ok(())
    }
    pub fn set_storage(
        &mut self,
        files: Option<&str>,
        records: Option<&str>,
    ) -> Result<Option<PathBuf>> {
        let files_dir = files
            .map(|p| writable_directory(Path::new(p)))
            .transpose()?
            .unwrap_or_else(|| self.files_dir.clone());
        let records_dir = records
            .map(|p| writable_directory(Path::new(p)))
            .transpose()?
            .unwrap_or_else(|| self.records_dir.clone());
        let moving =
            std::fs::canonicalize(&records_dir)? != std::fs::canonicalize(&self.records_dir)?;
        let target = records_dir.join("receiver.sqlite3");
        let mut replacement = None;
        if moving {
            if target.exists()
                || records_dir.join("receiver.sqlite3-wal").exists()
                || records_dir.join("receiver.sqlite3-shm").exists()
            {
                bail!("目标目录已有 receiver.sqlite3，不能覆盖现有记录。请选择其他目录。")
            }
            self.db.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")?;
            // SQLite creates a consistent snapshot; failure leaves the current database active.
            self.db
                .execute("VACUUM INTO ?1", [target.to_string_lossy().as_ref()])?;
            let candidate = (|| -> Result<Connection> {
                let connection = Connection::open(&target)?;
                connection.execute_batch(
                    "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA cache_size=-1024;",
                )?;
                Ok(connection)
            })();
            match candidate {
                Ok(db) => replacement = Some(db),
                Err(error) => {
                    let _ = std::fs::remove_file(&target);
                    return Err(error);
                }
            }
        }
        let config = Storage {
            files_directory: files_dir.clone(),
            records_directory: records_dir.clone(),
        };
        let temporary = self
            .dir
            .join(format!("storage-{}.tmp", uuid::Uuid::new_v4()));
        let saved = (|| -> Result<()> {
            use std::io::Write;
            let mut file = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temporary)?;
            file.write_all(&serde_json::to_vec_pretty(&config)?)?;
            file.sync_all()?;
            drop(file);
            std::fs::rename(&temporary, self.dir.join("storage.json"))?;
            Ok(())
        })();
        if let Err(error) = saved {
            drop(replacement);
            if moving {
                let _ = std::fs::remove_file(&target);
            }
            let _ = std::fs::remove_file(temporary);
            return Err(error);
        }
        let backup = if let Some(db) = replacement {
            drop(std::mem::replace(&mut self.db, db));
            let old = self.records_dir.join("receiver.sqlite3");
            let backup = self.records_dir.join(format!(
                "receiver.sqlite3.backup-{}-{}",
                now(),
                uuid::Uuid::new_v4()
            ));
            // Config is already committed. If rename is unavailable, the old file itself is the backup.
            Some(if std::fs::rename(&old, &backup).is_ok() {
                backup
            } else {
                old
            })
        } else {
            None
        };
        self.files_dir = files_dir;
        self.records_dir = records_dir;
        Ok(backup)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    struct TestSpace(PathBuf);
    impl TestSpace {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("sendinfo-defaults-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
        fn data(&self) -> PathBuf {
            self.0.join("AppData").join("DtKit").join("SendInfo")
        }
        fn install(&self) -> PathBuf {
            self.0
                .join("Application")
                .join("components")
                .join("sendinfo")
        }
    }
    impl Drop for TestSpace {
        fn drop(&mut self) {
            if let (Ok(path), Ok(temp)) = (
                std::fs::canonicalize(&self.0),
                std::fs::canonicalize(std::env::temp_dir()),
            ) {
                if path.parent() == Some(temp.as_path())
                    && path
                        .file_name()
                        .unwrap()
                        .to_string_lossy()
                        .starts_with("sendinfo-defaults-")
                {
                    let _ = std::fs::remove_dir_all(path);
                }
            }
        }
    }
    #[test]
    fn fresh_install_uses_component_subfolders_and_persists_them() -> Result<()> {
        let space = TestSpace::new();
        let data = space.data();
        let install = space.install();
        let store = Store::open(&data, Some(&install))?;
        assert_eq!(store.files_dir, install.join("Received"));
        assert_eq!(store.records_dir, install.join("SendInfo"));
        assert!(store.records_dir.join("receiver.sqlite3").is_file());
        assert!(!data.join("receiver.sqlite3").exists());
        let identity = store.identity.id.clone();
        drop(store);
        let reopened = Store::open(&data, Some(&install))?;
        assert_eq!(reopened.identity.id, identity);
        Ok(())
    }
    #[test]
    fn legacy_defaults_migrate_without_losing_identity_history_or_file_paths() -> Result<()> {
        for configured in [false, true] {
            let space = TestSpace::new();
            let data = space.data();
            let install = space.install();
            let mut store = Store::open(&data, None)?;
            let identity = store.identity.id.clone();
            let source = "a".repeat(64);
            store.db.execute(
                "INSERT INTO peers VALUES(?1,'phone',?2,1)",
                params![source, hash("access")],
            )?;
            let mut message = Message {
                version: 1,
                id: uuid::Uuid::new_v4().to_string(),
                source_device_id: source.clone(),
                target_device_id: identity.clone(),
                kind: "text".into(),
                created_at: now(),
                expires_at: 0,
                title: "old record".into(),
                body: "preserved".into(),
                file_name: String::new(),
                mime_type: String::new(),
                size: 0,
            };
            store.accept(&message, 1024)?;
            let text_id = message.id.clone();
            message.id = uuid::Uuid::new_v4().to_string();
            message.kind = "file".into();
            message.body.clear();
            message.file_name = "existing.txt".into();
            message.size = 3;
            store.accept(&message, 1024)?;
            let original = store.final_path(&message)?;
            std::fs::write(&original, b"old")?;
            drop(store);
            if !configured {
                std::fs::remove_file(data.join("storage.json"))?;
            }
            let migrated = Store::open(&data, Some(&install))?;
            assert_eq!(migrated.identity.id, identity);
            migrated.auth(&source, "access")?;
            assert_eq!(migrated.message(&source, &text_id)?.body, "preserved");
            assert_eq!(migrated.files_dir, install.join("Received"));
            assert_eq!(migrated.records_dir, install.join("SendInfo"));
            assert_eq!(migrated.final_path(&message)?, original);
            assert_eq!(std::fs::read(original)?, b"old");
            assert!(std::fs::read_dir(&data)?.any(|p| p
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with("receiver.sqlite3.backup-")));
            drop(migrated);
            let reopened = Store::open(&data, Some(&install))?;
            assert_eq!(reopened.identity.id, identity);
        }
        Ok(())
    }
    #[test]
    fn custom_directories_remain_selected_and_migration_never_overwrites() -> Result<()> {
        for custom_files in [false, true] {
            let space = TestSpace::new();
            let data = space.data();
            let install = space.install();
            let custom = space.0.join("My choice");
            let mut store = Store::open(&data, None)?;
            let custom_str = custom.to_string_lossy();
            store.set_storage(
                custom_files.then_some(custom_str.as_ref()),
                (!custom_files).then_some(custom_str.as_ref()),
            )?;
            let identity = store.identity.id.clone();
            drop(store);
            let reopened = Store::open(&data, Some(&install))?;
            assert_eq!(reopened.identity.id, identity);
            if custom_files {
                assert_eq!(reopened.files_dir, custom);
                assert_eq!(reopened.records_dir, install.join("SendInfo"));
            } else {
                assert_eq!(reopened.records_dir, custom);
                assert_eq!(reopened.files_dir, install.join("Received"));
            }
        }
        let space = TestSpace::new();
        let data = space.data();
        let install = space.install();
        let store = Store::open(&data, None)?;
        let identity = store.identity.id.clone();
        drop(store);
        std::fs::create_dir_all(install.join("SendInfo"))?;
        let occupied = install.join("SendInfo/receiver.sqlite3");
        std::fs::write(&occupied, b"existing database")?;
        assert!(Store::open(&data, Some(&install)).is_err());
        assert_eq!(std::fs::read(occupied)?, b"existing database");
        assert_eq!(Store::open(&data, None)?.identity.id, identity);
        Ok(())
    }
}
