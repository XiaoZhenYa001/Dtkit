use crate::{
    platform::{hash, now, token},
    store::{Message, Store},
};
use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post, put},
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use futures_util::StreamExt;
use p256::{
    ecdsa::{signature::Verifier, Signature, VerifyingKey},
    pkcs8::DecodePublicKey,
};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::io::AsyncWriteExt;

pub struct Error(pub StatusCode, pub String);
impl<E: Into<anyhow::Error>> From<E> for Error {
    fn from(value: E) -> Self {
        Self(StatusCode::BAD_REQUEST, value.into().to_string())
    }
}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error":self.1}))).into_response()
    }
}
pub type Result<T> = std::result::Result<T, Error>;
pub fn fail(message: &str) -> Error {
    Error(StatusCode::BAD_REQUEST, message.into())
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Invite {
    pub version: u32,
    pub device_id: String,
    pub name: String,
    pub endpoint: String,
    pub fingerprint: String,
    pub token: String,
    pub expires_at: i64,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairRequest {
    version: u32,
    pub request_id: String,
    pub device_id: String,
    pub name: String,
    public_key: String,
    token: String,
    signature: String,
}
pub struct Pending {
    pub request: PairRequest,
    pub access: Option<String>,
    pub rejected: bool,
    pub deadline: i64,
}
#[derive(Default)]
pub struct Pairing {
    pub invite: Option<Invite>,
    pub pending: Option<Pending>,
}
pub struct App {
    pub ui: crate::desktop::Proxy,
    pub store: Mutex<Store>,
    pub pairing: Mutex<Pairing>,
    pub uploads: Mutex<HashSet<String>>,
    pub slots: Arc<tokio::sync::Semaphore>,
    pub admin_token: String,
    pub admin_port: u16,
    pub port: u16,
    pub max_file: u64,
    pub stop: tokio::sync::Notify,
}
pub type Shared = Arc<App>;
pub fn router(state: Shared) -> Router {
    Router::new()
        .route("/v1/pair", post(pair))
        .route("/v1/pair/status", post(pair_status))
        .route("/v1/status", post(status))
        .route("/v1/inbox", post(crate::outbox::inbox))
        .route("/v1/inbox/{id}/file", get(crate::outbox::download))
        .route("/v1/inbox/{id}/ack", post(crate::outbox::ack))
        .route("/v1/messages", post(message))
        .route("/v1/unpair", post(unpair))
        .layer(DefaultBodyLimit::max(256 * 1024))
        .route(
            "/v1/files/{id}",
            put(upload).layer(DefaultBodyLimit::disable()),
        )
        .route(
            "/v1/files/{id}/complete",
            post(complete).layer(DefaultBodyLimit::max(4096)),
        )
        .with_state(state)
}
pub fn credentials(headers: &HeaderMap) -> Result<(String, String)> {
    let device = headers
        .get("X-SendInfo-Device")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| Error(StatusCode::UNAUTHORIZED, "缺少设备身份".into()))?;
    let token = headers
        .get("Authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .ok_or_else(|| Error(StatusCode::UNAUTHORIZED, "缺少授权".into()))?;
    if device.len() != 64
        || !device.bytes().all(|v| v.is_ascii_hexdigit())
        || !(32..=512).contains(&token.len())
    {
        return Err(Error(StatusCode::UNAUTHORIZED, "授权格式无效".into()));
    }
    Ok((device.into(), token.into()))
}
pub fn authorize(store: &Store, headers: &HeaderMap) -> Result<(String, String)> {
    let (device, token) = credentials(headers)?;
    if store.auth(&device, &token).is_err() {
        let known: bool = store.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM peers WHERE id=?1)",
            [&device],
            |r| r.get(0),
        )?;
        if known {
            crate::outbox::activity(
                store,
                &device,
                false,
                "该设备授权校验失败，请在手机重新配对",
                false,
            );
        }
        return Err(Error(StatusCode::UNAUTHORIZED, "设备未授权或已撤销".into()));
    }
    Ok((device, token))
}
fn pair_response(pending: &Pending, computer: &str) -> Result<Json<Value>> {
    if now() > pending.deadline || pending.rejected {
        return Err(Error(StatusCode::FORBIDDEN, "配对已拒绝或过期".into()));
    }
    Ok(Json(if let Some(access) = &pending.access {
        json!({"status":"paired","deviceId":computer,"accessToken":access})
    } else {
        json!({"status":"pending"})
    }))
}
async fn pair(State(app): State<Shared>, Json(req): Json<PairRequest>) -> Result<Json<Value>> {
    let mut pairing = app.pairing.lock().unwrap();
    let invite = pairing
        .invite
        .as_ref()
        .ok_or_else(|| fail("电脑未进入配对模式"))?
        .clone();
    if req.version != 1
        || req.token != invite.token
        || now() > invite.expires_at
        || req.name.len() > 240
        || req.public_key.len() > 1024
        || req.signature.len() > 256
    {
        return Err(fail("邀请无效或已过期"));
    }
    uuid::Uuid::parse_str(&req.request_id)?;
    let key = STANDARD.decode(&req.public_key)?;
    if hash(&key) != req.device_id {
        return Err(fail("手机身份不匹配"));
    }
    let key = VerifyingKey::from_public_key_der(&key)?;
    let signed = format!(
        "sendinfo-pair-v1\n{}\n{}\n{}",
        req.request_id, invite.device_id, invite.token
    );
    key.verify(
        signed.as_bytes(),
        &Signature::from_der(&STANDARD.decode(&req.signature)?)?,
    )?;
    if let Some(previous) = &pairing.pending {
        if previous.request.request_id != req.request_id
            || previous.request.device_id != req.device_id
            || previous.request.public_key != req.public_key
        {
            return Err(fail("邀请已绑定其他请求"));
        }
    } else {
        pairing.pending = Some(Pending {
            request: req,
            access: None,
            rejected: false,
            deadline: invite.expires_at,
        });
    }
    pair_response(pairing.pending.as_ref().unwrap(), &invite.device_id)
}
async fn pair_status(State(app): State<Shared>, Json(req): Json<Value>) -> Result<Json<Value>> {
    let pairing = app.pairing.lock().unwrap();
    let pending = pairing
        .pending
        .as_ref()
        .ok_or_else(|| fail("没有此配对请求"))?;
    if req["requestId"] != pending.request.request_id
        || req["deviceId"] != pending.request.device_id
        || req["token"] != pending.request.token
    {
        return Err(Error(StatusCode::FORBIDDEN, "配对请求不匹配".into()));
    }
    pair_response(pending, &app.store.lock().unwrap().identity.id)
}
async fn status(
    State(app): State<Shared>,
    headers: HeaderMap,
    Json(req): Json<Value>,
) -> Result<Json<Value>> {
    let store = app.store.lock().unwrap();
    let (device, _) = authorize(&store, &headers)?;
    if req["deviceId"] != device {
        return Err(fail("设备身份不匹配"));
    }
    store.db.execute(
        "INSERT INTO peer_activity(id,seen) VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET seen=?2",
        params![device, now()],
    )?;
    Ok(Json(
        json!({"version":1,"deviceId":store.identity.id,"paired":true,"capabilities":["desktop-inbox-v1"],"serverTime":now()}),
    ))
}
async fn message(
    State(app): State<Shared>,
    headers: HeaderMap,
    Json(msg): Json<Message>,
) -> Result<Json<Value>> {
    let mut store = app.store.lock().unwrap();
    let (device, _) = authorize(&store, &headers)?;
    if device != msg.source_device_id {
        return Err(fail("来源身份不匹配"));
    }
    store.cleanup()?;
    let status = match store.accept(&msg, app.max_file) {
        Ok(status) => {
            store
                .db
                .execute("UPDATE peer_activity SET error='' WHERE id=?1", [&device])?;
            crate::outbox::activity(&store, &device, true, "", false);
            status
        }
        Err(error) => {
            crate::outbox::activity(&store, &device, true, &error.to_string(), false);
            return Err(error.into());
        }
    };
    Ok(Json(json!({"id":msg.id,"status":status})))
}
async fn unpair(
    State(app): State<Shared>,
    headers: HeaderMap,
    Json(req): Json<Value>,
) -> Result<Json<Value>> {
    let mut pairing = app.pairing.lock().unwrap();
    let mut store = app.store.lock().unwrap();
    let (device, _) = authorize(&store, &headers)?;
    if req["deviceId"] != device {
        return Err(fail("设备身份不匹配"));
    }
    revoke_peer(&mut store, &mut pairing, &device)?;
    Ok(Json(json!({"status":"revoked"})))
}
pub fn revoke_peer(store: &mut Store, pairing: &mut Pairing, device: &str) -> Result<()> {
    let tx = store.db.transaction()?;
    tx.execute("DELETE FROM peers WHERE id=?1", [device])?;
    tx.execute("DELETE FROM peer_activity WHERE id=?1", [device])?;
    tx.execute(
        "UPDATE outbox SET status='cancelled',detail='设备已解除配对',updated=?2 WHERE target=?1 AND status IN ('queued','failed')",
        params![device, now()],
    )?;
    tx.commit()?;
    if pairing
        .pending
        .as_ref()
        .is_some_and(|pending| pending.request.device_id == device)
    {
        *pairing = Pairing::default();
    }
    // Revocation is committed; periodic cleanup can retry any remaining spool cleanup.
    let _ = crate::outbox::cleanup(store);
    Ok(())
}
struct UploadGuard {
    app: Shared,
    key: String,
    part: std::path::PathBuf,
    source: String,
    id: String,
    keep: bool,
}
impl Drop for UploadGuard {
    fn drop(&mut self) {
        if !self.keep {
            let _ = std::fs::remove_file(&self.part);
            if let Ok(store) = self.app.store.lock() {
                let _=store.db.execute("UPDATE messages SET status='ready',checksum=NULL WHERE source=?1 AND id=?2 AND status='uploading'",params![self.source,self.id]);
            }
        }
        self.app.uploads.lock().unwrap().remove(&self.key);
    }
}
async fn upload(
    State(app): State<Shared>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Body,
) -> Result<Json<Value>> {
    uuid::Uuid::parse_str(&id)?;
    let permit = app
        .slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| Error(StatusCode::TOO_MANY_REQUESTS, "同时最多接收两个文件".into()))?;
    let (device, access, msg, part, mut guard) = {
        let store = app.store.lock().unwrap();
        let (device, access) = authorize(&store, &headers)?;
        let (_, status) = store
            .row(&device, &id)?
            .ok_or_else(|| fail("请先提交文件元数据"))?;
        if status == "delivered" {
            return Ok(Json(json!({"id":id,"status":"delivered"})));
        }
        let msg = store.message(&device, &id)?;
        msg.unexpired()?;
        if msg.kind != "file" {
            return Err(fail("任务不是文件"));
        }
        let part = store.part(&device, &id)?;
        let staging = part.parent().ok_or_else(|| fail("暂存路径无效"))?;
        std::fs::create_dir_all(staging)?;
        if msg.size > 0
            && fs2::available_space(staging)? < (msg.size as u64).saturating_add(16 * 1024 * 1024)
        {
            return Err(fail("磁盘可用空间不足"));
        }
        let key = format!("{device}/{id}");
        if !app.uploads.lock().unwrap().insert(key.clone()) {
            return Err(Error(StatusCode::CONFLICT, "此文件正在上传".into()));
        }
        if let Err(error)=store.db.execute("UPDATE messages SET status='uploading',checksum=NULL,updated=?3 WHERE source=?1 AND id=?2",params![device,id,now()]) {
            app.uploads.lock().unwrap().remove(&key); return Err(error.into())
        }
        let guard = UploadGuard {
            app: app.clone(),
            key,
            part: part.clone(),
            source: device.clone(),
            id: id.clone(),
            keep: false,
        };
        (device, access, msg, part, guard)
    };
    let result = tokio::time::timeout(Duration::from_secs(3600), async {
        let mut file = tokio::fs::File::create(&part).await?;
        let mut stream = body.into_data_stream();
        let mut size = 0u64;
        let mut digest = Sha256::new();
        loop {
            let chunk = tokio::time::timeout(Duration::from_secs(30), stream.next()).await?;
            let Some(chunk) = chunk else { break };
            let chunk = chunk?;
            size = size
                .checked_add(chunk.len() as u64)
                .ok_or_else(|| anyhow::anyhow!("文件过大"))?;
            if size > app.max_file || (msg.size >= 0 && size > msg.size as u64) {
                anyhow::bail!("文件超过接收限制")
            }
            app.store.lock().unwrap().auth(&device, &access)?;
            msg.unexpired()?;
            file.write_all(&chunk).await?;
            digest.update(&chunk);
        }
        if msg.size >= 0 && size != msg.size as u64 {
            anyhow::bail!("文件长度不匹配")
        }
        file.sync_all().await?;
        Ok::<_, anyhow::Error>(hex::encode(digest.finalize()))
    })
    .await??;
    {
        let store = app.store.lock().unwrap();
        store.auth(&device, &access)?;
        store.db.execute("UPDATE messages SET status='uploaded',checksum=?3,updated=?4 WHERE source=?1 AND id=?2",params![device,id,result,now()])?;
    }
    guard.keep = true;
    drop(permit);
    Ok(Json(json!({"id":id,"status":"uploaded"})))
}
async fn complete(
    State(app): State<Shared>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(req): Json<Value>,
) -> Result<Json<Value>> {
    uuid::Uuid::parse_str(&id)?;
    let store = app.store.lock().unwrap();
    let (device, _) = authorize(&store, &headers)?;
    let (_, status) = store.row(&device, &id)?.ok_or_else(|| fail("任务不存在"))?;
    if status == "delivered" {
        return Ok(Json(json!({"id":id,"status":"delivered"})));
    }
    if status != "uploaded" {
        return Err(fail("文件上传尚未完成"));
    }
    let msg = store.message(&device, &id)?;
    msg.unexpired()?;
    let checksum: String = store.db.query_row(
        "SELECT checksum FROM messages WHERE source=?1 AND id=?2",
        params![device, id],
        |r| r.get(0),
    )?;
    if req["sha256"] != checksum {
        return Err(fail("文件 SHA-256 校验失败，请重新上传"));
    }
    let part = store.part(&device, &id)?;
    let final_path = store.final_path(&msg)?;
    // Same-volume rename publishes atomically and refuses to overwrite any existing file.
    // An existing destination is accepted only after verifying it for crash recovery.
    match crate::platform::publish_file(&part, &final_path) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            use std::io::Read;
            let mut file = std::fs::File::open(&final_path)?;
            let mut digest = Sha256::new();
            let mut buf = [0u8; 65536];
            loop {
                let n = file.read(&mut buf)?;
                if n == 0 {
                    break;
                }
                digest.update(&buf[..n]);
            }
            if hex::encode(digest.finalize()) != checksum {
                return Err(fail("目标文件已存在且内容不同"));
            }
        }
        Err(e) => return Err(e.into()),
    }
    store.db.execute(
        "UPDATE messages SET status='delivered',path=?3,updated=?4 WHERE source=?1 AND id=?2",
        params![device, id, final_path.to_string_lossy(), now()],
    )?;
    let _ = std::fs::remove_file(part);
    store.db.execute("UPDATE messages SET payload=x'' WHERE status='delivered' AND rowid NOT IN (SELECT rowid FROM messages WHERE status='delivered' ORDER BY updated DESC LIMIT 200)", [])?;
    Ok(Json(json!({"id":id,"status":"delivered"})))
}
pub fn new_invite(identity: &str, endpoint: String) -> Invite {
    Invite {
        version: 1,
        device_id: identity.into(),
        name: std::env::var("COMPUTERNAME").unwrap_or_else(|_| "我的电脑".into()),
        endpoint,
        fingerprint: identity.into(),
        token: token(),
        expires_at: now() + 120_000,
    }
}
