//! Durable recipient-scoped delivery; files are snapshotted once and streamed in bounded chunks.
use crate::{
    api::{authorize, fail, Error, Result, Shared},
    platform::{now, protect},
    store::Store,
};
use axum::{
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    io::{Read, Write},
    path::PathBuf,
};
use tokio::io::AsyncReadExt;

pub fn initialize(store: &Store) -> anyhow::Result<()> {
    store.db.execute_batch("CREATE TABLE IF NOT EXISTS peer_activity(id TEXT PRIMARY KEY, seen INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '', inbox INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS outbox(target TEXT NOT NULL,id TEXT NOT NULL,payload BLOB NOT NULL,path TEXT,checksum TEXT NOT NULL,status TEXT NOT NULL,detail TEXT NOT NULL DEFAULT '',updated INTEGER NOT NULL,PRIMARY KEY(target,id));
      CREATE INDEX IF NOT EXISTS outbox_pending ON outbox(target,status,updated);")?;
    let columns = store
        .db
        .prepare("PRAGMA table_info(outbox)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    if !columns.iter().any(|c| c == "title") {
        store.db.execute_batch("BEGIN; ALTER TABLE outbox ADD COLUMN title BLOB NOT NULL DEFAULT X''; ALTER TABLE outbox ADD COLUMN kind TEXT NOT NULL DEFAULT ''; COMMIT;")?;
    }
    let legacy = store
        .db
        .prepare("SELECT target,id FROM outbox WHERE kind=''")?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    for (target, id) in legacy {
        let bytes: Vec<u8> = store.db.query_row(
            "SELECT payload FROM outbox WHERE target=?1 AND id=?2",
            params![target, id],
            |r| r.get(0),
        )?;
        let message: Value = serde_json::from_slice(&protect(&bytes, true)?)?;
        store.db.execute(
            "UPDATE outbox SET title=?3,kind=?4 WHERE target=?1 AND id=?2",
            params![
                target,
                id,
                protect(message["title"].as_str().unwrap_or("").as_bytes(), false)?,
                message["kind"].as_str().unwrap_or("text")
            ],
        )?;
    }
    cleanup(store)?;
    // Remove only this component's unreferenced snapshots after a preparation crash.
    let spool = store.records_dir.join("Outgoing");
    if spool.is_dir() {
        for entry in std::fs::read_dir(spool)? {
            let entry = entry?;
            let path = entry.path();
            if !entry.file_type()?.is_file()
                || path.extension().is_none_or(|e| e != "bin")
                || path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .is_none_or(|s| uuid::Uuid::parse_str(s).is_err())
            {
                continue;
            }
            let used: bool = store.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM outbox WHERE path=?1)",
                [path.to_string_lossy().as_ref()],
                |r| r.get(0),
            )?;
            if !used {
                let _ = std::fs::remove_file(path);
            }
        }
    }
    Ok(())
}
pub fn cleanup(store: &Store) -> anyhow::Result<()> {
    store.db.execute("UPDATE outbox SET status='cancelled',detail='设备已解除配对' WHERE status IN ('queued','failed') AND target NOT IN (SELECT id FROM peers WHERE enabled=1)", [])?;
    let paths = store.db.prepare("SELECT DISTINCT path FROM outbox WHERE path IS NOT NULL AND path NOT IN (SELECT path FROM outbox WHERE status IN ('queued','failed') AND path IS NOT NULL)")?
        .query_map([], |r| r.get::<_,String>(0))?.collect::<std::result::Result<Vec<_>,_>>()?;
    for path in paths {
        match std::fs::remove_file(&path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => continue,
        }
        store
            .db
            .execute("UPDATE outbox SET path=NULL WHERE path=?1", [path])?;
    }
    store.db.execute("DELETE FROM outbox WHERE status IN ('delivered','cancelled') AND path IS NULL AND rowid NOT IN (SELECT rowid FROM outbox ORDER BY updated DESC LIMIT 200)", [])?;
    Ok(())
}
pub fn activity(store: &Store, id: &str, success: bool, error: &str, inbox: bool) {
    let _ = store.db.execute("INSERT INTO peer_activity(id,seen,error,inbox) VALUES(?1,?2,?3,?4) ON CONFLICT(id) DO UPDATE SET seen=CASE WHEN ?2>0 THEN ?2 ELSE seen END,error=CASE WHEN ?3<>'' THEN ?3 ELSE error END,inbox=MAX(inbox,?4)", params![id,if success {now()} else {0},error,inbox]);
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SendRequest {
    targets: Vec<String>,
    #[serde(default)]
    body: String,
    #[serde(default)]
    file_path: String,
}
struct TransferGuard {
    app: Shared,
    key: String,
    _permit: tokio::sync::OwnedSemaphorePermit,
}
impl Drop for TransferGuard {
    fn drop(&mut self) {
        self.app.uploads.lock().unwrap().remove(&self.key);
    }
}
async fn reserve(app: Shared) -> Result<TransferGuard> {
    let permit = app.slots.clone().try_acquire_owned().map_err(|_| {
        Error(
            StatusCode::TOO_MANY_REQUESTS,
            "文件传输繁忙，请稍后重试".into(),
        )
    })?;
    let key = format!("outgoing/{}", uuid::Uuid::new_v4());
    app.uploads.lock().unwrap().insert(key.clone());
    Ok(TransferGuard {
        app,
        key,
        _permit: permit,
    })
}
fn check_targets(store: &Store, targets: &BTreeSet<String>) -> anyhow::Result<()> {
    anyhow::ensure!(
        !targets.is_empty() && targets.len() <= 16,
        "请选择一台或多台手机"
    );
    for target in targets {
        anyhow::ensure!(target != &store.identity.id, "不能向本机发送");
        let paired: bool = store.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM peers WHERE id=?1 AND enabled=1)",
            [target],
            |r| r.get(0),
        )?;
        anyhow::ensure!(paired, "目标设备未配对或已解除配对");
        let pending: i64 = store.db.query_row(
            "SELECT count(*) FROM outbox WHERE target=?1 AND status IN ('queued','failed')",
            [target],
            |r| r.get(0),
        )?;
        anyhow::ensure!(pending < 64, "某台设备待发送任务已达 64 条，请先处理或取消");
    }
    Ok(())
}
pub async fn send(State(app): State<Shared>, Json(req): Json<SendRequest>) -> Result<Json<Value>> {
    if req.body.len() > 128 * 1024
        || req.body.encode_utf16().count() > 32_000
        || (req.file_path.is_empty() && req.body.trim().is_empty())
        || (!req.file_path.is_empty() && !req.body.is_empty())
    {
        return Err(fail("请输入文字（最多 128 KiB）或选择一个文件"));
    }
    let guard = reserve(app.clone()).await?;
    Ok(Json(tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        let _guard=guard;
        let targets:BTreeSet<_>=req.targets.into_iter().collect();
        let id=uuid::Uuid::new_v4().to_string();
        let (source,spool)={let store=app.store.lock().unwrap();check_targets(&store,&targets)?;(store.identity.id.clone(),store.records_dir.join("Outgoing"))};
        let mut path=None;
        let mut size=0u64;
        let mut checksum=String::new();
        let mut name=String::new();
        if !req.file_path.is_empty() {
            let original=PathBuf::from(&req.file_path);
            anyhow::ensure!(original.is_absolute(),"请选择文件的绝对路径");
            let mut input=std::fs::File::open(&original)?;
            let metadata=input.metadata()?;
            anyhow::ensure!(metadata.is_file() && metadata.len()<=app.max_file.min(256*1024*1024),"文件无效或超过大小限制");
            std::fs::create_dir_all(&spool)?;
            anyhow::ensure!(fs2::available_space(&spool)?>metadata.len().saturating_add(16*1024*1024),"发送暂存空间不足");
            name=original.file_name().unwrap().to_string_lossy().into_owned();
            let destination=spool.join(format!("{id}.bin"));
            let copied=(|| -> anyhow::Result<()> {
                let mut output=std::fs::OpenOptions::new().write(true).create_new(true).open(&destination)?;
                let mut digest=Sha256::new();let mut buffer=[0u8;65536];
                loop {let n=input.read(&mut buffer)?;if n==0 {break;} size+=n as u64;anyhow::ensure!(size<=app.max_file.min(256*1024*1024),"文件超过大小限制");output.write_all(&buffer[..n])?;digest.update(&buffer[..n]);}
                anyhow::ensure!(size==metadata.len(),"文件在读取过程中发生变化，请重试");
                output.sync_all()?;checksum=hex::encode(digest.finalize());Ok(())
            })();
            if let Err(e)=copied {let _=std::fs::remove_file(&destination);return Err(e);}
            path=Some(destination);
        }
        let result=(|| -> anyhow::Result<Value> {
            let mut store=app.store.lock().unwrap();check_targets(&store,&targets)?;
            let tx=store.db.transaction()?;
            for target in &targets {
                let msg=json!({"version":1,"id":id,"sourceDeviceId":source,"targetDeviceId":target,"kind":if path.is_some(){"file"}else{"text"},"createdAt":now(),"expiresAt":0,"title":if path.is_some(){&name}else{"电脑文字"},"body":req.body,"fileName":name,"mimeType":"application/octet-stream","size":size,"sha256":checksum});
                tx.execute("INSERT INTO outbox(target,id,payload,path,checksum,status,updated,title,kind) VALUES(?1,?2,?3,?4,?5,'queued',?6,?7,?8)",params![target,id,protect(&serde_json::to_vec(&msg)?,false)?,path.as_ref().map(|p|p.to_string_lossy().into_owned()),checksum,now(),protect(msg["title"].as_str().unwrap_or("").as_bytes(),false)?,msg["kind"].as_str()])?;
            }
            tx.commit()?;Ok(json!({"id":id,"count":targets.len(),"status":"queued"}))
        })();
        if result.is_err() {if let Some(path)=path {let _=std::fs::remove_file(path);}}
        result
    }).await??))
}
pub async fn inbox(
    State(app): State<Shared>,
    headers: HeaderMap,
    Json(_req): Json<Value>,
) -> Result<Json<Value>> {
    let store = app.store.lock().unwrap();
    let (device, _) = authorize(&store, &headers)?;
    activity(&store, &device, true, "", true);
    let blobs=store.db.prepare("SELECT payload FROM outbox WHERE target=?1 AND status='queued' ORDER BY updated LIMIT 8")?.query_map([device],|r|r.get::<_,Vec<u8>>(0))?.collect::<std::result::Result<Vec<_>,_>>()?;
    let messages = blobs
        .into_iter()
        .map(|b| Ok(serde_json::from_slice::<Value>(&protect(&b, true)?)?))
        .collect::<anyhow::Result<Vec<_>>>()?;
    Ok(Json(json!({"version":1,"messages":messages})))
}
pub async fn download(
    State(app): State<Shared>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response> {
    let guard = reserve(app.clone()).await?;
    let (device, token, path) = {
        let store = app.store.lock().unwrap();
        let (device, token) = authorize(&store, &headers)?;
        let path: Option<String> = store
            .db
            .query_row(
                "SELECT path FROM outbox WHERE target=?1 AND id=?2 AND status='queued'",
                params![device, id],
                |r| r.get(0),
            )
            .optional()?
            .flatten();
        (
            device,
            token,
            path.ok_or_else(|| Error(StatusCode::NOT_FOUND, "发送任务不可用".into()))?,
        )
    };
    let file = tokio::fs::File::open(path).await?;
    let size = file.metadata().await?.len();
    let stream = futures_util::stream::try_unfold((file, guard), move |(mut file, guard)| {
        let app = app.clone();
        let device = device.clone();
        let token = token.clone();
        let id = id.clone();
        async move {
            {
                let store = app.store.lock().unwrap();
                store.auth(&device, &token).map_err(std::io::Error::other)?;
                let active:bool=store.db.query_row("SELECT EXISTS(SELECT 1 FROM outbox WHERE target=?1 AND id=?2 AND status='queued')",params![device,id],|r|r.get(0)).map_err(std::io::Error::other)?;
                if !active {
                    return Err(std::io::Error::other("发送已取消"));
                }
            }
            let mut buffer = vec![0; 65536];
            let n = file.read(&mut buffer).await?;
            if n == 0 {
                Ok(None)
            } else {
                buffer.truncate(n);
                Ok(Some((buffer, (file, guard))))
            }
        }
    });
    Ok((
        [
            ("content-type", "application/octet-stream".to_owned()),
            ("content-length", size.to_string()),
        ],
        Body::from_stream(stream),
    )
        .into_response())
}
pub async fn ack(
    State(app): State<Shared>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(req): Json<Value>,
) -> Result<Json<Value>> {
    let store = app.store.lock().unwrap();
    let (device, _) = authorize(&store, &headers)?;
    let row: Option<(String, String)> = store
        .db
        .query_row(
            "SELECT status,checksum FROM outbox WHERE target=?1 AND id=?2",
            params![device, id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let (status, checksum) =
        row.ok_or_else(|| Error(StatusCode::NOT_FOUND, "发送任务不存在".into()))?;
    if status == "delivered" {
        return Ok(Json(json!({"id":id,"status":"delivered"})));
    }
    if status != "queued" {
        return Err(fail("发送任务已停止"));
    }
    let next = req["status"].as_str().unwrap_or("");
    if !["delivered", "failed"].contains(&next) {
        return Err(fail("回执状态无效"));
    }
    if next == "delivered" && !checksum.is_empty() && req["sha256"] != checksum {
        return Err(fail("文件校验回执不匹配"));
    }
    let detail = req["error"]
        .as_str()
        .unwrap_or("")
        .chars()
        .take(240)
        .collect::<String>();
    store.db.execute(
        "UPDATE outbox SET status=?3,detail=?4,updated=?5 WHERE target=?1 AND id=?2",
        params![device, id, next, detail, now()],
    )?;
    cleanup(&store)?;
    Ok(Json(json!({"id":id,"status":next})))
}
pub async fn change(State(app): State<Shared>, Json(req): Json<Value>) -> Result<Json<Value>> {
    let store = app.store.lock().unwrap();
    let target = req["target"].as_str().ok_or_else(|| fail("目标无效"))?;
    let id = req["id"].as_str().ok_or_else(|| fail("任务无效"))?;
    let next = match req["action"].as_str() {
        Some("retry") => {
            let paired: bool = store.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM peers WHERE id=?1 AND enabled=1)",
                [target],
                |r| r.get(0),
            )?;
            if !paired {
                return Err(fail("设备已解除配对"));
            }
            "queued"
        }
        Some("cancel") => "cancelled",
        _ => return Err(fail("操作无效")),
    };
    let changed = store.db.execute(
        "UPDATE outbox SET status=?3,detail='',updated=?4 WHERE target=?1 AND id=?2
         AND (status='failed' OR (?3='cancelled' AND status='queued'))",
        params![target, id, next, now()],
    )?;
    if changed == 0 {
        let exists: bool = store.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM outbox WHERE target=?1 AND id=?2)",
            params![target, id],
            |r| r.get(0),
        )?;
        return Err(if exists {
            Error(
                StatusCode::CONFLICT,
                "任务状态已变化，无法执行此操作".into(),
            )
        } else {
            Error(StatusCode::NOT_FOUND, "发送任务不存在".into())
        });
    }
    // The status is already saved, even when periodic cleanup needs to retry deleting a snapshot.
    let _ = cleanup(&store);
    Ok(Json(json!({"ok":true,"status":next})))
}
pub fn history(store: &Store) -> anyhow::Result<Vec<Value>> {
    let mut statement=store.db.prepare("SELECT o.target,o.id,o.title,o.kind,o.status,o.detail,o.updated,COALESCE(p.name,o.target) FROM outbox o LEFT JOIN peers p ON p.id=o.target WHERE o.status IN ('queued','failed') OR o.rowid IN (SELECT rowid FROM outbox WHERE status NOT IN ('queued','failed') ORDER BY updated DESC,rowid DESC LIMIT 50) ORDER BY CASE WHEN o.status IN ('queued','failed') THEN 0 ELSE 1 END,o.updated DESC,o.rowid DESC")?;
    let rows = statement.query_map([], |r| Ok((r.get::<_,Vec<u8>>(2)?, json!({"target":r.get::<_,String>(0)?,"id":r.get::<_,String>(1)?,"kind":r.get::<_,String>(3)?,"status":r.get::<_,String>(4)?,"detail":r.get::<_,String>(5)?,"updated":r.get::<_,i64>(6)?,"name":r.get::<_,String>(7)?}))))?;
    rows.map(|row| {
        let (title, mut message) = row?;
        message["title"] = String::from_utf8(protect(&title, true)?)?.into();
        Ok(message)
    })
    .collect()
}
