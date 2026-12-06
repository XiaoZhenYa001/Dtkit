use crate::{
    api::{fail, new_invite, revoke_peer, Error, Pairing, Result, Shared},
    platform::{autostart, hash, now, protect, token},
    store::Message,
};
use axum::{
    extract::{DefaultBodyLimit, Request, State},
    http::{header, HeaderMap, StatusCode},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use rusqlite::params;
use serde_json::{json, Value};

// The native window shares the validated management operations without HTTP/JSON copies.
pub async fn invoke(app: Shared, action: &str, body: Value) -> Result<Value> {
    let state = State(app);
    let result = match action {
        "status" => status(state).await,
        "send" => crate::outbox::send(state, Json(serde_json::from_value(body)?)).await,
        "outbox-change" => crate::outbox::change(state, Json(body)).await,
        "invite" => invite(state, Json(body)).await,
        "approve" => approve(state, Json(body)).await,
        "revoke" => revoke(state, Json(body)).await,
        "autostart" => startup(state, Json(body)).await,
        "storage" => storage(state, Json(serde_json::from_value(body)?)).await,
        "stop" => stop(state).await,
        _ => return Err(fail("未知窗口操作")),
    }?;
    Ok(result.0)
}

pub fn router(app: Shared) -> Router {
    let api = Router::new()
        .route("/api/status", get(status))
        .route("/api/send", post(crate::outbox::send))
        .route("/api/outbox-change", post(crate::outbox::change))
        .route("/api/invite", post(invite))
        .route("/api/approve", post(approve))
        .route("/api/revoke", post(revoke))
        .route("/api/autostart", post(startup))
        .route("/api/stop", post(stop))
        .route("/api/open", post(open))
        .route("/api/pick-folder", post(pick_folder))
        .route("/api/storage", post(storage))
        .route_layer(middleware::from_fn_with_state(app.clone(), authorize));
    Router::new()
        .route("/", get(|| async { Html(include_str!("ui.html")) }))
        .route(
            "/app.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("ui.js"),
                )
            }),
        )
        .merge(api)
        .layer(DefaultBodyLimit::max(256 * 1024))
        .layer(middleware::from_fn_with_state(
            app.clone(),
            browser_boundary,
        ))
        .with_state(app)
}
async fn browser_boundary(State(app): State<Shared>, request: Request, next: Next) -> Response {
    let host = format!("127.0.0.1:{}", app.admin_port);
    if request
        .headers()
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        != Some(&host)
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    if let Some(origin) = request.headers().get(header::ORIGIN) {
        if origin.to_str().ok() != Some(&format!("http://{host}")) {
            return StatusCode::FORBIDDEN.into_response();
        }
    }
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    headers.insert("x-content-type-options", "nosniff".parse().unwrap());
    headers.insert("referrer-policy", "no-referrer".parse().unwrap());
    headers.insert("content-security-policy","default-src 'self'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'".parse().unwrap());
    response
}
async fn authorize(
    State(app): State<Shared>,
    headers: HeaderMap,
    request: Request,
    next: Next,
) -> Response {
    let auth = headers
        .get(header::AUTHORIZATION)
        .and_then(|h| h.to_str().ok())
        .and_then(|h| h.strip_prefix("Bearer "));
    if auth.map(hash) != Some(hash(&app.admin_token)) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    next.run(request).await
}
async fn status(State(app): State<Shared>) -> Result<Json<Value>> {
    let pairing = app.pairing.lock().unwrap();
    let store = app.store.lock().unwrap();
    let observed_at = now();
    let pending=pairing.pending.as_ref().filter(|p| p.deadline>observed_at && !p.rejected && p.access.is_none())
        .map(|p|json!({"requestId":p.request.request_id,"name":p.request.name,"deviceId":p.request.device_id}));
    let mut stmt = store
        .db
        .prepare("SELECT p.id,p.name,COALESCE(a.seen,0),COALESCE(a.error,''),COALESCE(a.inbox,0) FROM peers p LEFT JOIN peer_activity a ON a.id=p.id WHERE p.enabled=1 ORDER BY p.name,p.id")?;
    let peers = stmt
        .query_map([], |r| {
            let last_seen: i64 = r.get(2)?;
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "name": r.get::<_, String>(1)?,
                "lastSeen": last_seen,
                "online": last_seen > 0 && observed_at.saturating_sub(last_seen) < 45_000,
                "error": r.get::<_, String>(3)?,
                "inbox": r.get::<_, bool>(4)?,
            }))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mut stmt = store.db.prepare(
        "SELECT m.id,m.kind,m.status,m.payload,m.path,m.updated,COALESCE(p.name,m.source),m.source FROM messages m LEFT JOIN peers p ON p.id=m.source ORDER BY m.updated DESC LIMIT 50",
    )?;
    let records = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Vec<u8>>(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, i64>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
            ))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let records=records.into_iter().map(|(id,kind,status,payload,path,updated,sender,source)|{
        let msg=if payload.is_empty(){None}else{protect(&payload,true).ok().and_then(|b|serde_json::from_slice::<Message>(&b).ok())};
        json!({"id":id,"sender":sender,"source":source,"kind":kind,"status":status,"title":msg.as_ref().map(|m|&m.title),"body":msg.as_ref().map(|m|&m.body),"path":path,"updated":updated})
    }).collect::<Vec<_>>();
    let startup = autostart(&store.dir, None);
    Ok(Json(
        json!({"deviceId":store.identity.id,"port":app.port,"directory":store.files_dir,"recordsDirectory":store.records_dir,"windowOpen":crate::desktop::WINDOW_OPEN.load(std::sync::atomic::Ordering::Acquire),"maxFileBytes":app.max_file,
        "pending":pending,"peers":peers,"outbox":crate::outbox::history(&store)?,"records":records,"autostart":startup.as_ref().copied().unwrap_or(false),"startupWarning":startup.err().map(|e|e.to_string()),"activeUploads":app.uploads.lock().unwrap().len()}),
    ))
}
async fn invite(State(app): State<Shared>, Json(req): Json<Value>) -> Result<Json<Value>> {
    let endpoint = req["endpoint"]
        .as_str()
        .ok_or_else(|| fail("请输入连接地址"))?
        .trim_end_matches('/');
    let url = url::Url::parse(endpoint)?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
        || url.port_or_known_default() != Some(app.port)
    {
        return Err(fail("请输入本电脑的 HTTPS 地址及接收端口"));
    }
    let mut pairing = app.pairing.lock().unwrap();
    let invite = new_invite(&app.store.lock().unwrap().identity.id, endpoint.into());
    let text = serde_json::to_string(&invite)?;
    let svg = qrcode::QrCode::new(text.as_bytes())?
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(260, 260)
        .build();
    *pairing = Pairing {
        invite: Some(invite),
        pending: None,
    };
    Ok(Json(
        json!({"invitation":text,"svg":svg,"expiresAt":now()+120_000}),
    ))
}
async fn approve(State(app): State<Shared>, Json(req): Json<Value>) -> Result<Json<Value>> {
    let accept = req["accept"]
        .as_bool()
        .ok_or_else(|| fail("配对决定无效"))?;
    let mut pairing = app.pairing.lock().unwrap();
    let pending = pairing
        .pending
        .as_mut()
        .ok_or_else(|| fail("没有待处理配对"))?;
    if pending.deadline < now() || req["requestId"] != pending.request.request_id {
        return Err(fail("配对已过期或变更"));
    }
    if !accept {
        if pending.access.is_some() {
            return Err(Error(
                StatusCode::CONFLICT,
                "配对已同意，如需取消请解除配对".into(),
            ));
        }
        pending.rejected = true;
        return Ok(Json(json!({"ok":true})));
    }
    if pending.rejected {
        return Err(fail("此邀请已拒绝，请重新创建"));
    }
    if pending.access.is_none() {
        let access = token();
        let store = app.store.lock().unwrap();
        let count: i64 = store
            .db
            .query_row("SELECT count(*) FROM peers", [], |r| r.get(0))?;
        let exists: bool = store.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM peers WHERE id=?1)",
            [&pending.request.device_id],
            |r| r.get(0),
        )?;
        if count >= 16 && !exists {
            return Err(fail("最多配对 16 台设备，请先移除旧设备"));
        }
        store.db.execute(
            "INSERT OR REPLACE INTO peers(id,name,token,enabled) VALUES(?1,?2,?3,1)",
            params![
                pending.request.device_id,
                pending.request.name,
                hash(&access)
            ],
        )?;
        pending.access = Some(access);
    }
    Ok(Json(json!({"ok":true})))
}
async fn revoke(State(app): State<Shared>, Json(req): Json<Value>) -> Result<Json<Value>> {
    let mut pairing = app.pairing.lock().unwrap();
    let id = req["deviceId"].as_str().ok_or_else(|| fail("设备无效"))?;
    revoke_peer(&mut app.store.lock().unwrap(), &mut pairing, id)?;
    Ok(Json(json!({"ok":true})))
}
async fn startup(State(app): State<Shared>, Json(req): Json<Value>) -> Result<Json<Value>> {
    let enabled = req["enabled"].as_bool().ok_or_else(|| fail("设置无效"))?;
    let store = app.store.lock().unwrap();
    Ok(Json(
        json!({"enabled":autostart(&store.dir,Some(enabled))?}),
    ))
}
async fn stop(State(app): State<Shared>) -> Result<Json<Value>> {
    if !app.uploads.lock().unwrap().is_empty() {
        return Err(Error(
            StatusCode::CONFLICT,
            "文件正在传输，请完成或在手机取消后停止".into(),
        ));
    }
    app.stop.notify_one();
    Ok(Json(json!({"ok":true})))
}
async fn open(State(app): State<Shared>) -> Result<Json<Value>> {
    let (reply, result) = tokio::sync::oneshot::channel();
    app.ui
        .send_event(crate::desktop::UiEvent::Open(reply))
        .map_err(|_| fail("窗口服务不可用"))?;
    tokio::time::timeout(std::time::Duration::from_secs(25), result)
        .await??
        .map_err(|e| fail(&e))?;
    Ok(Json(json!({"ok":true})))
}
async fn pick_folder(State(app): State<Shared>) -> Result<Json<Value>> {
    let (reply, result) = tokio::sync::oneshot::channel();
    app.ui
        .send_event(crate::desktop::UiEvent::PickFolder(reply))
        .map_err(|_| fail("窗口服务不可用"))?;
    let path = result.await?.map_err(|e| fail(&e))?;
    Ok(Json(json!({"path":path})))
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StorageRequest {
    files_directory: Option<String>,
    records_directory: Option<String>,
}
async fn storage(
    State(app): State<Shared>,
    Json(req): Json<StorageRequest>,
) -> Result<Json<Value>> {
    // Same lock order as upload reservation: no new upload can start during migration.
    let mut store = app.store.lock().unwrap();
    if !app.uploads.lock().unwrap().is_empty() {
        return Err(Error(
            StatusCode::CONFLICT,
            "文件正在接收，请完成或取消传输后更改目录".into(),
        ));
    }
    let backup = store.set_storage(
        req.files_directory.as_deref(),
        req.records_directory.as_deref(),
    )?;
    Ok(Json(
        json!({"ok":true,"directory":store.files_dir,"recordsDirectory":store.records_dir,"backup":backup}),
    ))
}
