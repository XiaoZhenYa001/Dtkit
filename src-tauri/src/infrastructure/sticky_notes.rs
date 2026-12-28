//! On-demand sticky-note storage and windows. No polling or startup WebViews.
use super::storage::StorageManager;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use uuid::Uuid;

const MAX_NOTES: usize = 700;
const MAX_WINDOWS: usize = 8;
const MAX_TITLE: usize = 160;
const MAX_CATEGORY: usize = 24;
const MAX_CONTENT: usize = 100_000;
const MAX_FILE_BYTES: u64 = 72 * 1024 * 1024;
const MAX_REVISION: u64 = 9_007_199_254_740_990;
const LABEL_PREFIX: &str = "sticky-note-";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NoteData {
    id: String,
    title: String,
    content: String,
    color: String,
    pinned: bool, // Always-on-top for the desktop window only.
    #[serde(default)]
    library_pinned: bool,
    #[serde(default)]
    archived: bool,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    category: String,
    created_at: i64,
    updated_at: i64,
    revision: u64,
    #[serde(default)]
    completed: bool,
    trashed_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StickyNote {
    #[serde(flatten)]
    note: NoteData,
    opened: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StickyNoteDraft {
    id: String,
    title: String,
    content: String,
    color: String,
    pinned: bool,
    tags: Option<Vec<String>>,
    #[serde(default)]
    category: Option<String>,
    revision: u64,
}

#[derive(Debug, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct StickyNoteSeed {
    title: String,
    content: String,
    color: String,
    pinned: bool,
    tags: Vec<String>,
    category: String,
    library_pinned: bool,
}

impl Default for StickyNoteSeed {
    fn default() -> Self {
        Self {
            title: String::new(),
            content: String::new(),
            color: "yellow".into(),
            pinned: true,
            tags: vec![],
            category: String::new(),
            library_pinned: false,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StickyNoteImport {
    #[serde(flatten)]
    seed: StickyNoteSeed,
    created_at: Option<i64>,
    updated_at: Option<i64>,
    #[serde(default)]
    archived: bool,
    #[serde(default)]
    completed: bool,
    #[serde(default)]
    trashed_at: Option<i64>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
struct Geometry {
    // Position and size are physical pixels; the current monitor supplies DPI.
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredNote {
    #[serde(flatten)]
    note: NoteData,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    geometry: Option<Geometry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Store {
    version: u32,
    notes: Vec<StoredNote>,
}

impl Default for Store {
    fn default() -> Self {
        Self {
            version: 2,
            notes: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Session {
    Opening,
    Open,
    Closing,
}

#[derive(Default)]
struct Inner {
    cache: Option<(PathBuf, Store)>,
    sessions: HashMap<String, Session>,
    // Collapsing is a window presentation state, not a change to note contents.
    // Keep the full physical size so closing a rolled-up note never saves 54px.
    collapsed_sizes: HashMap<String, (u32, u32)>,
    window_transitions: HashSet<String>,
}

#[derive(Default, Clone)]
pub(crate) struct StickyNoteManager(Arc<Mutex<Inner>>, Arc<Mutex<()>>);

impl StickyNoteManager {
    // Protect the path lookup as well as the entire transaction during root changes.
    pub(crate) fn migration_guard(&self) -> Result<std::sync::MutexGuard<'_, ()>, String> {
        self.1.lock().map_err(|_| "随记存储状态不可用".into())
    }

    pub(crate) fn has_open_notes(&self) -> bool {
        self.0
            .lock()
            .map(|inner| !inner.sessions.is_empty())
            .unwrap_or(true)
    }

    pub(crate) fn invalidate(&self) {
        if let Ok(mut inner) = self.0.lock() {
            inner.cache = None;
        }
    }

    fn read<T>(
        &self,
        path: &Path,
        operation: impl FnOnce(&Store, &Inner) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut inner = self.0.lock().map_err(|_| "便签状态不可用")?;
        ensure_loaded(&mut inner, path)?;
        operation(&inner.cache.as_ref().expect("loaded").1, &inner)
    }

    fn mutate<T>(
        &self,
        path: &Path,
        operation: impl FnOnce(&mut Store, &Inner) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut inner = self.0.lock().map_err(|_| "便签状态不可用")?;
        ensure_loaded(&mut inner, path)?;
        let mut store = inner.cache.as_ref().expect("loaded").1.clone();
        let result = operation(&mut store, &inner)?;
        write_store(path, &store)?;
        inner.cache = Some((path.to_path_buf(), store));
        Ok(result)
    }

    fn remove_session(&self, id: &str) {
        if let Ok(mut inner) = self.0.lock() {
            inner.sessions.remove(id);
            inner.collapsed_sizes.remove(id);
            inner.window_transitions.remove(id);
        }
    }
}

fn validate_id(id: &str) -> Result<(), String> {
    if Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id) {
        Ok(())
    } else {
        Err("便签标识无效".into())
    }
}

fn validate_fields(title: &str, content: &str, color: &str, revision: u64) -> Result<(), String> {
    if title.encode_utf16().count() > MAX_TITLE || content.encode_utf16().count() > MAX_CONTENT {
        return Err("随记标题最多 160 字，正文最多 100000 字".into());
    }
    if title.contains('\0') || content.contains('\0') {
        return Err("便签不能包含空字符".into());
    }
    if !matches!(
        color,
        "yellow" | "green" | "blue" | "pink" | "purple" | "gray"
    ) {
        return Err("便签颜色无效".into());
    }
    if revision == 0 || revision > MAX_REVISION {
        return Err("便签版本无效".into());
    }
    Ok(())
}

fn validate_category(category: &str) -> Result<(), String> {
    if category.trim() != category
        || category.contains('\0')
        || category.encode_utf16().count() > MAX_CATEGORY
    {
        return Err("随记分类最多 24 字，且不能含首尾空格或空字符".into());
    }
    Ok(())
}

fn validate_store(store: &Store) -> Result<(), String> {
    if store.version != 2 || store.notes.len() > MAX_NOTES {
        return Err("便签文件版本或数量无效".into());
    }
    let mut ids = HashSet::new();
    for record in &store.notes {
        let note = &record.note;
        validate_id(&note.id)?;
        validate_fields(&note.title, &note.content, &note.color, note.revision)?;
        validate_category(&note.category)?;
        let mut tags = HashSet::new();
        if note.tags.len() > 8
            || note.tags.iter().any(|tag| {
                tag.is_empty()
                    || tag.trim() != tag
                    || tag.contains('\0')
                    || tag.encode_utf16().count() > 32
                    || !tags.insert(tag)
            })
        {
            return Err("最多 8 个独立标签，每项最多 32 字且不能重复".into());
        }
        if !ids.insert(&note.id) || note.created_at < 0 || note.updated_at < note.created_at {
            return Err("便签文件包含重复标识或无效时间".into());
        }
        if record.geometry.is_some_and(|g| {
            g.width == 0 || g.height == 0 || g.width > 100_000 || g.height > 100_000
        }) {
            return Err("便签窗口尺寸无效".into());
        }
    }
    Ok(())
}

fn read_store(path: &Path) -> Result<Store, String> {
    decode_store(path, false)
}

fn decode_store(path: &Path, legacy: bool) -> Result<Store, String> {
    let file = File::open(path).map_err(|e| format!("无法读取便签文件: {e}"))?;
    if file.metadata().map_err(|e| e.to_string())?.len() > MAX_FILE_BYTES {
        return Err("便签文件过大，未修改原文件".into());
    }
    let mut store: Store =
        serde_json::from_reader(file).map_err(|e| format!("便签文件损坏，未修改原文件: {e}"))?;
    if legacy {
        if store.version != 1 || store.notes.len() > 200 {
            return Err("旧便签版本或数量无效，原文件已保留".into());
        }
        store.version = 2;
        for record in &mut store.notes {
            // The old pin controlled both library order and window presentation.
            record.note.library_pinned = record.note.pinned;
        }
    }
    validate_store(&store).map_err(|e| format!("便签文件损坏，未修改原文件: {e}"))?;
    Ok(store)
}

// A committed records.json (including an empty one) is the migration marker.
// Never merge the legacy files again after a user permanently deletes a record.
fn existing_source(path: &Path) -> Result<Option<PathBuf>, String> {
    for candidate in [path.to_owned(), path.with_extension("json.bak")] {
        if candidate
            .try_exists()
            .map_err(|e| format!("检查随记文件失败: {e}"))?
        {
            return Ok(Some(candidate));
        }
    }
    Ok(None)
}

fn merge_legacy(path: &Path) -> Result<Store, String> {
    let folder = path.parent().ok_or("随记目录无效")?;
    let kits = folder.parent().ok_or("工具目录无效")?;
    let sticky = existing_source(&folder.join("notes.json"))?;
    let memos = existing_source(&kits.join("Memos").join("memos.json"))?;
    let mut store = match sticky {
        Some(source) => decode_store(&source, true)?,
        None => Store::default(),
    };
    if let Some(source) = memos {
        let mut ids: HashSet<_> = store.notes.iter().map(|r| r.note.id.clone()).collect();
        for memo in super::memos::read_legacy(&source)? {
            let mut id = memo.id;
            while !ids.insert(id.clone()) {
                id = Uuid::new_v4().to_string();
            }
            let note = NoteData {
                id,
                title: memo.title,
                content: memo.body,
                tags: memo.tags,
                category: String::new(),
                pinned: false,
                library_pinned: memo.pinned,
                archived: memo.archived,
                completed: false,
                color: "green".into(),
                created_at: memo.created_at,
                updated_at: memo.updated_at,
                trashed_at: memo.trashed_at,
                revision: memo.revision,
            };
            store.notes.push(StoredNote {
                note,
                geometry: None,
            });
        }
    }
    if !store.notes.is_empty() {
        write_store(path, &store)?;
    }
    Ok(store)
}

fn ensure_loaded(inner: &mut Inner, path: &Path) -> Result<(), String> {
    if inner
        .cache
        .as_ref()
        .is_some_and(|(cached, _)| cached == path)
    {
        return Ok(());
    }
    let store = if let Some(source) = existing_source(path)? {
        let committed = read_store(&source)?;
        if source != path {
            write_store(path, &committed)?;
        }
        committed
    } else {
        merge_legacy(path)?
    };
    inner.cache = Some((path.to_path_buf(), store));
    Ok(())
}

fn synced_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(path)
        .map_err(|e| format!("无法写入便签文件: {e}"))?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|e| format!("保存便签失败: {e}"))
}

fn write_store(path: &Path, store: &Store) -> Result<(), String> {
    validate_store(store)?;
    let parent = path.parent().ok_or("便签目录无效")?;
    fs::create_dir_all(parent).map_err(|e| format!("无法创建便签目录: {e}"))?;
    let temporary = path.with_extension("json.tmp");
    let backup = path.with_extension("json.bak");
    let backup_temporary = path.with_extension("json.bak.tmp");
    let bytes = serde_json::to_vec(store).map_err(|e| format!("便签序列化失败: {e}"))?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err("随记总大小超过 72 MiB，原记录已保留".into());
    }
    synced_write(&temporary, &bytes)?;
    if path.exists() {
        // Keep the previous committed version. Never move the primary away first:
        // rename replaces it atomically on Windows and Unix.
        let old = fs::read(path).map_err(|e| format!("无法备份便签: {e}"))?;
        synced_write(&backup_temporary, &old)?;
        fs::rename(&backup_temporary, &backup).map_err(|e| format!("无法提交便签备份: {e}"))?;
    }
    fs::rename(&temporary, path).map_err(|e| format!("无法提交便签，原数据已保留: {e}"))?;
    Ok(())
}

fn storage_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .state::<StorageManager>()
        .layout()?
        .kits
        .join("StickyNotes")
        .join("records.json"))
}

fn is_manager(label: &str) -> bool {
    label == "main" || label.starts_with("quick-host-")
}

fn authorize_manager(window: &WebviewWindow) -> Result<(), String> {
    if is_manager(window.label()) {
        Ok(())
    } else {
        Err("当前窗口不能管理便签".into())
    }
}

fn authorize_note(window: &WebviewWindow, id: &str, allow_manager: bool) -> Result<(), String> {
    authorize_note_label(window.label(), id, allow_manager)
}

fn authorize_note_label(label: &str, id: &str, allow_manager: bool) -> Result<(), String> {
    validate_id(id)?;
    if label == format!("{LABEL_PREFIX}{id}") || (allow_manager && is_manager(label)) {
        Ok(())
    } else {
        Err("只能访问当前窗口所属的便签".into())
    }
}

fn require_enabled(app: &AppHandle) -> Result<(), String> {
    if app
        .state::<super::tool_modules::ToolModuleManager>()
        .is_enabled("sticky-notes")
    {
        Ok(())
    } else {
        Err("便签工具已停用".into())
    }
}

fn emit_changed(app: &AppHandle, id: &str) {
    let _ = app.emit("sticky-notes-changed", serde_json::json!({ "id": id }));
}

async fn io<T: Send + 'static>(
    app: &AppHandle,
    operation: impl FnOnce(StickyNoteManager, PathBuf) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let _work = super::launch::keep_native_work(app);
    let manager = app.state::<StickyNoteManager>().inner().clone();
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = manager.migration_guard()?;
        operation(manager.clone(), storage_path(&app)?)
    })
    .await
    .map_err(|e| format!("便签任务失败: {e}"))?
}

fn view(note: &NoteData, inner: &Inner) -> StickyNote {
    StickyNote {
        note: note.clone(),
        opened: inner.sessions.contains_key(&note.id),
    }
}

#[tauri::command]
pub(crate) async fn list_sticky_notes(window: WebviewWindow) -> Result<Vec<StickyNote>, String> {
    authorize_manager(&window)?;
    io(window.app_handle(), |manager, path| {
        manager.read(&path, |store, inner| {
            Ok(store
                .notes
                .iter()
                .map(|record| view(&record.note, inner))
                .collect())
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn get_sticky_note(
    window: WebviewWindow,
    id: String,
) -> Result<StickyNote, String> {
    authorize_note(&window, &id, true)?;
    io(window.app_handle(), move |manager, path| {
        manager.read(&path, |store, inner| {
            let record = store
                .notes
                .iter()
                .find(|record| record.note.id == id)
                .ok_or("便签不存在")?;
            Ok(view(&record.note, inner))
        })
    })
    .await
}

fn seeded_note(seed: StickyNoteSeed, now: i64, trashed: bool) -> NoteData {
    NoteData {
        id: Uuid::new_v4().to_string(),
        title: seed.title,
        content: seed.content,
        color: seed.color,
        pinned: seed.pinned,
        tags: seed.tags,
        category: seed.category,
        library_pinned: seed.library_pinned,
        archived: false,
        created_at: now,
        updated_at: now,
        revision: 1,
        completed: false,
        trashed_at: trashed.then_some(now),
    }
}

fn create_seeded_note(
    manager: &StickyNoteManager,
    path: &Path,
    seed: StickyNoteSeed,
) -> Result<StickyNote, String> {
    validate_fields(&seed.title, &seed.content, &seed.color, 1)?;
    validate_category(&seed.category)?;
    manager.mutate(path, |store, inner| {
        if store.notes.len() >= MAX_NOTES {
            return Err("最多保存 700 条随记，请先从回收站永久删除不需要的便签".into());
        }
        let now = Utc::now().timestamp_millis();
        let note = seeded_note(seed, now, false);
        let result = view(&note, inner);
        store.notes.push(StoredNote {
            note,
            geometry: None,
        });
        Ok(result)
    })
}

#[cfg(test)]
fn create_note(manager: &StickyNoteManager, path: &Path) -> Result<StickyNote, String> {
    create_seeded_note(manager, path, StickyNoteSeed::default())
}

#[tauri::command]
pub(crate) async fn create_sticky_note(
    window: WebviewWindow,
    seed: Option<StickyNoteSeed>,
) -> Result<StickyNote, String> {
    authorize_manager(&window)?;
    require_enabled(window.app_handle())?;
    let note = io(window.app_handle(), move |manager, path| {
        create_seeded_note(&manager, &path, seed.unwrap_or_default())
    })
    .await?;
    emit_changed(window.app_handle(), &note.note.id);
    Ok(note)
}

fn import_notes(
    manager: &StickyNoteManager,
    path: &Path,
    notes: Vec<StickyNoteImport>,
) -> Result<Vec<StickyNote>, String> {
    if notes.is_empty() || notes.len() > MAX_NOTES {
        return Err("一次可导入 1 至 700 条随记".into());
    }
    // Validate the entire batch before entering the write transaction.
    for note in &notes {
        validate_fields(&note.seed.title, &note.seed.content, &note.seed.color, 1)?;
        validate_category(&note.seed.category)?;
        if note.trashed_at.is_some_and(|timestamp| timestamp < 0) {
            return Err("导入文件包含无效的回收站时间".into());
        }
    }
    manager.mutate(path, |store, inner| {
        if store.notes.len() + notes.len() > MAX_NOTES {
            return Err(format!(
                "最多保存 700 条随记，当前还可导入 {} 张",
                MAX_NOTES.saturating_sub(store.notes.len())
            ));
        }
        let now = Utc::now().timestamp_millis();
        let mut imported = Vec::with_capacity(notes.len());
        for entry in notes {
            let mut note = seeded_note(entry.seed, now, entry.trashed_at.is_some());
            note.completed = entry.completed;
            note.archived = entry.archived;
            note.created_at = entry.created_at.unwrap_or(now);
            note.updated_at = entry.updated_at.unwrap_or(now.max(note.created_at));
            note.trashed_at = entry.trashed_at;
            imported.push(view(&note, inner));
            store.notes.push(StoredNote {
                note,
                geometry: None,
            });
        }
        Ok(imported)
    })
}

#[tauri::command]
pub(crate) async fn import_sticky_notes(
    window: WebviewWindow,
    notes: Vec<StickyNoteImport>,
) -> Result<Vec<StickyNote>, String> {
    authorize_manager(&window)?;
    require_enabled(window.app_handle())?;
    let imported = io(window.app_handle(), move |manager, path| {
        import_notes(&manager, &path, notes)
    })
    .await?;
    // A single invalidation is enough; observers always read the committed list.
    emit_changed(window.app_handle(), "");
    Ok(imported)
}

fn save_note(
    manager: &StickyNoteManager,
    path: &Path,
    draft: StickyNoteDraft,
) -> Result<StickyNote, String> {
    persist_draft(manager, path, draft, false)
}

fn persist_draft(
    manager: &StickyNoteManager,
    path: &Path,
    draft: StickyNoteDraft,
    from_library: bool,
) -> Result<StickyNote, String> {
    validate_id(&draft.id)?;
    validate_fields(&draft.title, &draft.content, &draft.color, draft.revision)?;
    if let Some(category) = draft.category.as_deref() {
        validate_category(category)?;
    }
    manager.mutate(path, |store, inner| {
        // reserve_open takes the same lock. Never race an editor's unsaved text.
        if from_library && inner.sessions.contains_key(&draft.id) {
            return Err("便签已在桌面打开，请先关闭小窗再保存".into());
        }
        if inner.sessions.get(&draft.id) == Some(&Session::Closing) {
            return Err("便签正在关闭，请稍后重试".into());
        }
        let record = store
            .notes
            .iter_mut()
            .find(|record| record.note.id == draft.id)
            .ok_or("便签不存在")?;
        if record.note.trashed_at.is_some() {
            return Err("请先恢复已删除的便签".into());
        }
        if record.note.revision != draft.revision {
            return Err("便签已在其他位置更新，请重新载入后再保存".into());
        }
        if record.note.revision >= MAX_REVISION {
            return Err("便签版本已达上限".into());
        }
        record.note.title = draft.title;
        record.note.content = draft.content;
        record.note.color = draft.color;
        record.note.pinned = draft.pinned;
        if let Some(tags) = draft.tags {
            record.note.tags = tags;
        }
        if let Some(category) = draft.category {
            record.note.category = category;
        }
        record.note.updated_at = Utc::now().timestamp_millis().max(record.note.updated_at);
        record.note.revision += 1;
        Ok(view(&record.note, inner))
    })
}

#[tauri::command]
pub(crate) async fn set_sticky_note_completed(
    window: WebviewWindow,
    id: String,
    completed: bool,
) -> Result<(), String> {
    authorize_note(&window, &id, true)?;
    let note_id = id.clone();
    io(window.app_handle(), move |manager, path| {
        mark_completed(&manager, &path, &note_id, completed)
    })
    .await?;
    let _ = window.app_handle().emit(
        "sticky-notes-changed",
        serde_json::json!({ "id": id, "completed": completed }),
    );
    Ok(())
}

fn mark_completed(
    manager: &StickyNoteManager,
    path: &Path,
    id: &str,
    completed: bool,
) -> Result<(), String> {
    // Completion is independent of the text revision. An open editor's
    // pending autosave can neither undo this change nor conflict with it.
    manager.mutate(path, |store, _| {
        let record = store
            .notes
            .iter_mut()
            .find(|record| record.note.id == id)
            .ok_or("便签不存在")?;
        if record.note.trashed_at.is_some() {
            return Err("请先恢复已删除的便签".into());
        }
        record.note.completed = completed;
        record.note.updated_at = Utc::now().timestamp_millis().max(record.note.updated_at);
        Ok(())
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Organization {
    Pin,
    Unpin,
    Archive,
    Unarchive,
}

fn organize_note(
    manager: &StickyNoteManager,
    path: &Path,
    id: &str,
    action: Organization,
) -> Result<(), String> {
    // Like completion, these flags are independent of the text revision.
    manager.mutate(path, |store, _| {
        let record = store
            .notes
            .iter_mut()
            .find(|record| record.note.id == id)
            .ok_or("随记不存在")?;
        let note = &mut record.note;
        if note.trashed_at.is_some() {
            return Err("请先恢复回收站中的随记".into());
        }
        match action {
            Organization::Pin => note.library_pinned = true,
            Organization::Unpin => note.library_pinned = false,
            Organization::Archive => note.archived = true,
            Organization::Unarchive => note.archived = false,
        }
        note.updated_at = Utc::now().timestamp_millis().max(note.updated_at);
        Ok(())
    })
}

#[tauri::command]
pub(crate) async fn set_sticky_note_organization(
    window: WebviewWindow,
    id: String,
    action: Organization,
) -> Result<(), String> {
    authorize_manager(&window)?;
    require_enabled(window.app_handle())?;
    validate_id(&id)?;
    let note_id = id.clone();
    io(window.app_handle(), move |manager, path| {
        organize_note(&manager, &path, &note_id, action)
    })
    .await?;
    emit_changed(window.app_handle(), &id);
    Ok(())
}

fn update_note_category(
    manager: &StickyNoteManager,
    path: &Path,
    id: &str,
    category: String,
) -> Result<(), String> {
    validate_category(&category)?;
    manager.mutate(path, |store, _| {
        let record = store
            .notes
            .iter_mut()
            .find(|record| record.note.id == id)
            .ok_or("随记不存在")?;
        if record.note.trashed_at.is_some() {
            return Err("请先恢复回收站中的随记".into());
        }
        record.note.category = category;
        record.note.updated_at = Utc::now().timestamp_millis().max(record.note.updated_at);
        Ok(())
    })
}

#[tauri::command]
pub(crate) async fn set_sticky_note_category(
    window: WebviewWindow,
    id: String,
    category: String,
) -> Result<(), String> {
    authorize_note(&window, &id, true)?;
    require_enabled(window.app_handle())?;
    validate_category(&category)?;
    let note_id = id.clone();
    let next_category = category.clone();
    io(window.app_handle(), move |manager, path| {
        update_note_category(&manager, &path, &note_id, next_category)
    })
    .await?;
    let _ = window.app_handle().emit(
        "sticky-notes-changed",
        serde_json::json!({ "id": id, "category": category }),
    );
    Ok(())
}

#[tauri::command]
pub(crate) async fn update_library_sticky_note(
    window: WebviewWindow,
    draft: StickyNoteDraft,
) -> Result<StickyNote, String> {
    authorize_manager(&window)?;
    require_enabled(window.app_handle())?;
    let note = io(window.app_handle(), move |manager, path| {
        persist_draft(&manager, &path, draft, true)
    })
    .await?;
    emit_changed(window.app_handle(), &note.note.id);
    Ok(note)
}

#[tauri::command]
pub(crate) async fn save_sticky_note(
    window: WebviewWindow,
    draft: StickyNoteDraft,
) -> Result<StickyNote, String> {
    authorize_note(&window, &draft.id, false)?;
    let note = io(window.app_handle(), move |manager, path| {
        save_note(&manager, &path, draft)
    })
    .await?;
    // Persist first. If a platform rejects the visual update, stored text remains safe.
    let _ = window.set_always_on_top(note.note.pinned);
    let _ = window.set_title(if note.note.title.trim().is_empty() {
        "DtKit 便签"
    } else {
        &note.note.title
    });
    emit_changed(window.app_handle(), &note.note.id);
    Ok(note)
}

fn reserve_open(manager: &StickyNoteManager, path: &Path, id: &str) -> Result<StoredNote, String> {
    let mut inner = manager.0.lock().map_err(|_| "便签状态不可用")?;
    ensure_loaded(&mut inner, path)?;
    if inner.sessions.contains_key(id) {
        return Err("便签窗口正在打开或关闭，请稍后重试".into());
    }
    if inner.sessions.len() >= MAX_WINDOWS {
        return Err("最多同时打开 8 张便签，请先关闭不需要的便签".into());
    }
    let record = inner
        .cache
        .as_ref()
        .expect("loaded")
        .1
        .notes
        .iter()
        .find(|record| record.note.id == id)
        .cloned()
        .ok_or("便签不存在")?;
    if record.note.trashed_at.is_some() {
        return Err("请先从回收站恢复便签".into());
    }
    inner.sessions.insert(id.to_string(), Session::Opening);
    Ok(record)
}

// Clamp to the monitor with the most overlap, or the nearest one after a monitor
// is disconnected. Keep the whole note reachable, including its drag/close bar.
fn clamp_geometry(saved: Geometry, areas: &[(Geometry, f64)]) -> Option<Geometry> {
    let (area, scale) = areas.iter().max_by_key(|(area, _)| {
        let overlap_x = (i64::from(saved.x) + i64::from(saved.width))
            .min(i64::from(area.x) + i64::from(area.width))
            - i64::from(saved.x).max(i64::from(area.x));
        let overlap_y = (i64::from(saved.y) + i64::from(saved.height))
            .min(i64::from(area.y) + i64::from(area.height))
            - i64::from(saved.y).max(i64::from(area.y));
        let overlap = overlap_x.max(0) * overlap_y.max(0);
        let dx = (i64::from(saved.x) - i64::from(area.x)).abs();
        let dy = (i64::from(saved.y) - i64::from(area.y)).abs();
        (overlap, -(dx + dy))
    })?;
    let width = saved.width.max((250.0 * scale) as u32).min(area.width);
    let height = saved.height.max((240.0 * scale) as u32).min(area.height);
    Some(Geometry {
        x: i64::from(saved.x).clamp(
            i64::from(area.x),
            i64::from(area.x) + i64::from(area.width - width),
        ) as i32,
        y: i64::from(saved.y).clamp(
            i64::from(area.y),
            i64::from(area.y) + i64::from(area.height - height),
        ) as i32,
        width,
        height,
    })
}

fn build_note_window(app: &AppHandle, record: &StoredNote) -> Result<WebviewWindow, String> {
    let id = &record.note.id;
    let window = WebviewWindowBuilder::new(
        app,
        format!("{LABEL_PREFIX}{id}"),
        WebviewUrl::App(format!("sticky-note.html?id={id}").into()),
    )
    .title(if record.note.title.trim().is_empty() {
        "DtKit 便签"
    } else {
        &record.note.title
    })
    .inner_size(330.0, 380.0)
    .min_inner_size(250.0, 240.0)
    .decorations(false)
    .resizable(true)
    .always_on_top(record.note.pinned)
    .visible(false)
    .shadow(true)
    .center()
    .build()
    .map_err(|e| format!("无法打开便签窗口: {e}"))?;
    let setup = (|| {
        if let Some(saved) = record.geometry {
            let areas: Vec<_> = window
                .available_monitors()
                .map_err(|e| e.to_string())?
                .iter()
                .map(|monitor| {
                    let area = monitor.work_area();
                    (
                        Geometry {
                            x: area.position.x,
                            y: area.position.y,
                            width: area.size.width,
                            height: area.size.height,
                        },
                        monitor.scale_factor(),
                    )
                })
                .collect();
            if let Some(geometry) = clamp_geometry(saved, &areas) {
                window
                    .set_position(tauri::PhysicalPosition::new(geometry.x, geometry.y))
                    .map_err(|e| e.to_string())?;
                window
                    .set_size(tauri::PhysicalSize::new(geometry.width, geometry.height))
                    .map_err(|e| e.to_string())?;
            }
        }
        Ok::<_, String>(())
    })();
    if let Err(error) = setup {
        let _ = window.destroy();
        return Err(error);
    }
    Ok(window)
}

async fn open_reserved_note_window(app: &AppHandle, id: String) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window(&format!("{LABEL_PREFIX}{id}")) {
        let manager = app.state::<StickyNoteManager>();
        let ready = manager
            .0
            .lock()
            .map_err(|_| "便签状态不可用")?
            .sessions
            .get(&id)
            == Some(&Session::Open);
        if !ready {
            return Err("便签窗口正在打开或关闭，请稍后重试".into());
        }
        existing.unminimize().map_err(|e| e.to_string())?;
        existing.show().map_err(|e| e.to_string())?;
        return existing.set_focus().map_err(|e| e.to_string());
    }
    let note_id = id.clone();
    let record = io(app, move |manager, path| {
        reserve_open(&manager, &path, &note_id)
    })
    .await?;
    let manager = app.state::<StickyNoteManager>().inner().clone();
    // Async Tauri commands do not run on the UI thread; WebView creation must
    // never occur while that thread or the storage mutex is blocked.
    let note_window = match build_note_window(app, &record) {
        Ok(window) => window,
        Err(error) => {
            manager.remove_session(&id);
            return Err(error);
        }
    };
    let event_app = app.clone();
    let event_id = id.clone();
    let label = note_window.label().to_string();
    let event_manager = manager.clone();
    note_window.on_window_event(move |event| match event {
        tauri::WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            if let Some(window) = event_app.get_webview_window(&label) {
                let _ = window.emit("sticky-note-close-request", ());
            }
        }
        tauri::WindowEvent::Destroyed => {
            event_manager.remove_session(&event_id);
            emit_changed(&event_app, &event_id);
        }
        _ => {}
    });
    if let Ok(mut inner) = manager.0.lock() {
        inner.sessions.insert(id.clone(), Session::Open);
    }
    if let Err(error) = note_window.show().and_then(|_| note_window.set_focus()) {
        let _ = note_window.destroy();
        manager.remove_session(&id);
        return Err(format!("无法显示便签: {error}"));
    }
    emit_changed(app, &id);
    Ok(())
}

#[tauri::command]
pub(crate) async fn open_sticky_note(window: WebviewWindow, id: String) -> Result<(), String> {
    let _work = super::launch::keep_native_work(window.app_handle());
    authorize_manager(&window)?;
    validate_id(&id)?;
    let app = window.app_handle();
    require_enabled(app)?;
    open_reserved_note_window(app, id).await
}

fn is_note_window_label(label: &str) -> bool {
    label
        .strip_prefix(LABEL_PREFIX)
        .is_some_and(|suffix| validate_id(suffix).is_ok())
}

#[tauri::command]
pub(crate) async fn create_sibling_sticky_note(
    window: WebviewWindow,
    seed: Option<StickyNoteSeed>,
) -> Result<StickyNote, String> {
    let _work = super::launch::keep_native_work(window.app_handle());
    if !is_manager(window.label()) && !is_note_window_label(window.label()) {
        return Err("当前窗口不能新建便签".into());
    }
    let app = window.app_handle();
    require_enabled(app)?;
    {
        let manager = app.state::<StickyNoteManager>();
        let inner = manager.0.lock().map_err(|_| "便签状态不可用")?;
        if inner.sessions.len() >= MAX_WINDOWS {
            return Err("最多同时打开 8 张便签，请先关闭不需要的便签".into());
        }
    }
    let note = io(app, move |manager, path| {
        create_seeded_note(&manager, &path, seed.unwrap_or_default())
    })
    .await?;
    emit_changed(app, &note.note.id);
    open_reserved_note_window(app, note.note.id.clone()).await?;
    Ok(note)
}

async fn animate_window_size(
    window: &WebviewWindow,
    from: tauri::PhysicalSize<u32>,
    to: tauri::PhysicalSize<u32>,
    animate: bool,
) -> Result<(), String> {
    if !animate || from == to {
        return window.set_size(to).map_err(|e| e.to_string());
    }
    let start = std::time::Instant::now();
    let duration = std::time::Duration::from_millis(180);
    loop {
        let progress = (start.elapsed().as_secs_f64() / duration.as_secs_f64()).min(1.0);
        let eased = 1.0 - (1.0 - progress).powi(3);
        let interpolate = |first: u32, last: u32| {
            (f64::from(first) + (f64::from(last) - f64::from(first)) * eased).round() as u32
        };
        window
            .set_size(tauri::PhysicalSize::new(
                interpolate(from.width, to.width),
                interpolate(from.height, to.height),
            ))
            .map_err(|e| e.to_string())?;
        if progress >= 1.0 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(15)).await;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn set_sticky_note_collapsed(
    window: WebviewWindow,
    id: String,
    collapsed: bool,
    animate: Option<bool>,
) -> Result<bool, String> {
    let _work = super::launch::keep_native_work(window.app_handle());
    authorize_note(&window, &id, false)?;
    let size = window.inner_size().map_err(|e| e.to_string())?;
    let position = window.outer_position().map_err(|e| e.to_string())?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let manager = window.app_handle().state::<StickyNoteManager>();
    let previous = {
        let mut inner = manager.0.lock().map_err(|_| "便签状态不可用")?;
        if inner.sessions.get(&id) != Some(&Session::Open) {
            return Err("便签窗口正在打开或关闭，请稍后重试".into());
        }
        if inner.window_transitions.contains(&id) {
            return Err("便签窗口正在调整，请稍后重试".into());
        }
        let previous = inner.collapsed_sizes.get(&id).copied();
        if previous.is_some() == collapsed {
            return Ok(collapsed);
        }
        inner.window_transitions.insert(id.clone());
        previous
    };
    // Never hold the storage mutex while dispatching native window operations.
    let result = async {
        window
            .set_min_size(Some(tauri::LogicalSize::new(250.0, 54.0)))
            .map_err(|e| e.to_string())?;
        window.set_resizable(false).map_err(|e| e.to_string())?;
        if collapsed {
            animate_window_size(
                &window,
                size,
                tauri::PhysicalSize::new(size.width, (54.0 * scale).round().max(1.0) as u32),
                animate.unwrap_or(true),
            )
            .await?;
        } else if let Some((width, height)) = previous {
            let saved = Geometry {
                x: position.x,
                y: position.y,
                width,
                height,
            };
            let areas: Vec<_> = window
                .available_monitors()
                .map_err(|e| e.to_string())?
                .iter()
                .map(|monitor| {
                    let area = monitor.work_area();
                    (
                        Geometry {
                            x: area.position.x,
                            y: area.position.y,
                            width: area.size.width,
                            height: area.size.height,
                        },
                        monitor.scale_factor(),
                    )
                })
                .collect();
            let geometry = clamp_geometry(saved, &areas).unwrap_or(saved);
            window
                .set_position(tauri::PhysicalPosition::new(geometry.x, geometry.y))
                .map_err(|e| e.to_string())?;
            animate_window_size(
                &window,
                size,
                tauri::PhysicalSize::new(geometry.width, geometry.height),
                animate.unwrap_or(true),
            )
            .await?;
            window
                .set_min_size(Some(tauri::LogicalSize::new(250.0, 240.0)))
                .map_err(|e| e.to_string())?;
            window.set_resizable(true).map_err(|e| e.to_string())?;
        }
        Ok::<_, String>(())
    }
    .await;
    if result.is_err() {
        // Roll back both geometry and limits when a platform operation fails.
        let _ = window.set_min_size(Some(tauri::LogicalSize::new(
            250.0,
            if previous.is_some() { 54.0 } else { 240.0 },
        )));
        let _ = window.set_size(size);
        let _ = window.set_position(position);
        let _ = window.set_resizable(previous.is_none());
    }
    {
        let mut inner = manager.0.lock().map_err(|_| "便签状态不可用")?;
        inner.window_transitions.remove(&id);
        if result.is_ok() && inner.sessions.get(&id) == Some(&Session::Open) {
            if collapsed {
                inner.collapsed_sizes.insert(id, (size.width, size.height));
            } else {
                inner.collapsed_sizes.remove(&id);
            }
        }
    }
    result.map(|_| collapsed)
}

#[tauri::command]
pub(crate) async fn set_sticky_notes_visible(
    window: WebviewWindow,
    visible: bool,
) -> Result<usize, String> {
    let _work = super::launch::keep_native_work(window.app_handle());
    authorize_manager(&window)?;
    let app = window.app_handle();
    let ids: Vec<_> = app
        .state::<StickyNoteManager>()
        .0
        .lock()
        .map_err(|_| "便签状态不可用")?
        .sessions
        .iter()
        .filter(|(_, session)| **session == Session::Open)
        .map(|(id, _)| id.clone())
        .collect();
    let mut changed = 0;
    for id in ids {
        if let Some(note_window) = app.get_webview_window(&format!("{LABEL_PREFIX}{id}")) {
            if visible {
                note_window.unminimize().map_err(|e| e.to_string())?;
                note_window.show().map_err(|e| e.to_string())?;
            } else {
                note_window.hide().map_err(|e| e.to_string())?;
            }
            changed += 1;
        }
    }
    Ok(changed)
}

fn close_geometry(
    position: tauri::PhysicalPosition<i32>,
    size: tauri::PhysicalSize<u32>,
    expanded_size: Option<(u32, u32)>,
) -> Geometry {
    let (width, height) = expanded_size.unwrap_or((size.width, size.height));
    Geometry {
        x: position.x,
        y: position.y,
        width,
        height,
    }
}

#[tauri::command]
pub(crate) async fn close_sticky_note(window: WebviewWindow, id: String) -> Result<(), String> {
    let _work = super::launch::keep_native_work(window.app_handle());
    authorize_note(&window, &id, true)?;
    let app = window.app_handle();
    if is_manager(window.label()) {
        if let Some(note_window) = app.get_webview_window(&format!("{LABEL_PREFIX}{id}")) {
            note_window
                .emit("sticky-note-close-request", ())
                .map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    let expanded_size = {
        let manager = app.state::<StickyNoteManager>();
        let mut inner = manager.0.lock().map_err(|_| "便签状态不可用")?;
        if inner.window_transitions.contains(&id) {
            return Err("便签窗口正在调整，请稍后重试".into());
        }
        if inner.sessions.get(&id) != Some(&Session::Open) {
            return Err("便签窗口正在打开或关闭，请稍后重试".into());
        }
        inner.window_transitions.insert(id.clone());
        inner.collapsed_sizes.get(&id).copied()
    };
    let geometry = (|| {
        let position = window.outer_position().map_err(|e| e.to_string())?;
        let size = window.inner_size().map_err(|e| e.to_string())?;
        Ok::<_, String>(
            (!window.is_minimized().unwrap_or(false) && size.width > 0 && size.height > 0)
                .then(|| close_geometry(position, size, expanded_size)),
        )
    })();
    let geometry = match geometry {
        Ok(geometry) => geometry,
        Err(error) => {
            if let Ok(mut inner) = app.state::<StickyNoteManager>().0.lock() {
                inner.window_transitions.remove(&id);
            }
            return Err(error);
        }
    };
    let note_id = id.clone();
    let persisted = io(app, move |manager, path| {
        let mut inner = manager.0.lock().map_err(|_| "便签状态不可用")?;
        ensure_loaded(&mut inner, &path)?;
        let mut store = inner.cache.as_ref().expect("loaded").1.clone();
        let record = store
            .notes
            .iter_mut()
            .find(|record| record.note.id == note_id)
            .ok_or("便签不存在")?;
        if geometry.is_some() && record.geometry != geometry {
            record.geometry = geometry;
            write_store(&path, &store)?;
            inner.cache = Some((path, store));
        }
        inner.sessions.insert(note_id, Session::Closing);
        Ok(())
    })
    .await;
    if let Err(error) = persisted {
        if let Ok(mut inner) = app.state::<StickyNoteManager>().0.lock() {
            inner.window_transitions.remove(&id);
        }
        return Err(error);
    }
    if let Err(error) = window.destroy() {
        if let Ok(mut inner) = app.state::<StickyNoteManager>().0.lock() {
            inner.sessions.insert(id.clone(), Session::Open);
            inner.window_transitions.remove(&id);
        }
        return Err(format!("无法关闭便签: {error}"));
    }
    // Destroyed removes the reservation; do not remove early and permit a
    // second WebView with the same label before native destruction completes.
    Ok(())
}

#[derive(Clone, Copy)]
enum ArchiveAction {
    Trash,
    Restore,
    Delete,
}

fn archive_note(
    manager: &StickyNoteManager,
    path: &Path,
    id: &str,
    action: ArchiveAction,
) -> Result<(), String> {
    validate_id(id)?;
    manager.mutate(path, |store, inner| {
        if inner.sessions.contains_key(id) {
            return Err("请先关闭这张便签，确保编辑内容已保存".into());
        }
        let index = store
            .notes
            .iter()
            .position(|record| record.note.id == id)
            .ok_or("便签不存在")?;
        let note = &mut store.notes[index].note;
        if matches!(action, ArchiveAction::Delete) {
            if note.trashed_at.is_none() {
                return Err("只能永久删除回收站中的便签".into());
            }
            store.notes.remove(index);
        } else {
            let trash = matches!(action, ArchiveAction::Trash);
            if trash == note.trashed_at.is_some() {
                return Ok(());
            }
            if note.revision >= MAX_REVISION {
                return Err("便签版本已达上限".into());
            }
            note.updated_at = Utc::now().timestamp_millis().max(note.updated_at);
            note.trashed_at = if trash { Some(note.updated_at) } else { None };
            note.revision += 1;
        }
        Ok(())
    })
}

async fn archive(window: WebviewWindow, id: String, action: ArchiveAction) -> Result<(), String> {
    authorize_manager(&window)?;
    let note_id = id.clone();
    io(window.app_handle(), move |manager, path| {
        archive_note(&manager, &path, &note_id, action)
    })
    .await?;
    emit_changed(window.app_handle(), &id);
    Ok(())
}

#[tauri::command]
pub(crate) async fn trash_sticky_note(window: WebviewWindow, id: String) -> Result<(), String> {
    archive(window, id, ArchiveAction::Trash).await
}

#[tauri::command]
pub(crate) async fn restore_sticky_note(window: WebviewWindow, id: String) -> Result<(), String> {
    archive(window, id, ArchiveAction::Restore).await
}

#[tauri::command]
pub(crate) async fn delete_sticky_note(window: WebviewWindow, id: String) -> Result<(), String> {
    archive(window, id, ArchiveAction::Delete).await
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TestDir(PathBuf);
    impl TestDir {
        fn new() -> Self {
            Self(std::env::temp_dir().join(format!("dtkit-sticky-test-{}", Uuid::new_v4())))
        }
        fn path(&self) -> PathBuf {
            self.0.join("StickyNotes").join("records.json")
        }
    }
    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn draft(note: &StickyNote, content: &str) -> StickyNoteDraft {
        StickyNoteDraft {
            id: note.note.id.clone(),
            title: "计划".into(),
            content: content.into(),
            color: "green".into(),
            pinned: false,
            tags: None,
            category: None,
            revision: note.note.revision,
        }
    }

    fn imported(title: &str) -> StickyNoteImport {
        StickyNoteImport {
            seed: StickyNoteSeed {
                title: title.into(),
                content: "- [ ] 待办\n多行内容 📝".into(),
                color: "blue".into(),
                pinned: false,
                ..StickyNoteSeed::default()
            },
            created_at: None,
            updated_at: None,
            archived: false,
            completed: false,
            trashed_at: None,
        }
    }

    #[test]
    fn optional_create_seed_preserves_defaults_and_validates_before_write() {
        let seed: StickyNoteSeed = serde_json::from_str(r#"{"title":"今日计划"}"#).unwrap();
        assert_eq!(seed.color, "yellow");
        assert!(seed.pinned);
        assert!(seed.content.is_empty());
        let dir = TestDir::new();
        let manager = StickyNoteManager::default();
        let note = create_seeded_note(&manager, &dir.path(), seed).unwrap();
        assert_eq!(note.note.title, "今日计划");
        assert_eq!(note.note.revision, 1);
        assert!(!note.opened);
        assert!(note.note.trashed_at.is_none());
        let before = fs::read(dir.path()).unwrap();
        let invalid = StickyNoteSeed {
            content: "bad\0content".into(),
            ..StickyNoteSeed::default()
        };
        assert!(create_seeded_note(&manager, &dir.path(), invalid).is_err());
        assert_eq!(fs::read(dir.path()).unwrap(), before);
    }

    #[test]
    fn import_regenerates_identifiers_and_versions_without_overwriting_existing_notes() {
        let dir = TestDir::new();
        let manager = StickyNoteManager::default();
        let existing = create_note(&manager, &dir.path()).unwrap();
        let entries: Vec<StickyNoteImport> = serde_json::from_value(serde_json::json!([
            {
                "id": existing.note.id,
                "title": "恢复副本",
                "content": "line one\nline two 📝",
                "color": "purple",
                "pinned": false,
                "revision": 999,
                "createdAt": 1,
                "updatedAt": 2,
                "trashedAt": null,
                "geometry": { "x": 9999999, "y": 9999999, "width": 1, "height": 1 }
            },
            { "title": "回收站副本", "trashedAt": 123 }
        ]))
        .unwrap();
        let result = import_notes(&manager, &dir.path(), entries).unwrap();
        assert_eq!(result.len(), 2);
        let ids: HashSet<_> = result.iter().map(|note| &note.note.id).collect();
        assert_eq!(ids.len(), 2);
        assert!(result.iter().all(|note| note.note.id != existing.note.id));
        assert!(result
            .iter()
            .all(|note| note.note.revision == 1 && !note.opened));
        assert_eq!(result[0].note.created_at, 1);
        assert_eq!(result[0].note.updated_at, 2);
        assert_eq!(result[0].note.content, "line one\nline two 📝");
        assert_eq!(result[0].note.color, "purple");
        assert!(!result[0].note.pinned);
        assert!(result[0].note.trashed_at.is_none());
        assert_eq!(result[1].note.trashed_at, Some(123));
        assert_eq!(result[1].note.color, "yellow");
        let store = read_store(&dir.path()).unwrap();
        assert_eq!(store.notes.len(), 3);
        assert_eq!(store.notes[0].note.id, existing.note.id);
        assert!(store.notes.iter().all(|record| record.geometry.is_none()));
    }

    #[test]
    fn import_batch_is_atomic_for_bad_entries_capacity_and_write_errors() {
        let dir = TestDir::new();
        let manager = StickyNoteManager::default();
        create_note(&manager, &dir.path()).unwrap();
        let before = fs::read(dir.path()).unwrap();
        let mut invalid = imported("invalid");
        invalid.seed.content = "📝".repeat(MAX_CONTENT / 2 + 1);
        assert!(import_notes(&manager, &dir.path(), vec![imported("valid"), invalid]).is_err());
        let mut invalid_trash = imported("bad timestamp");
        invalid_trash.trashed_at = Some(-1);
        assert!(import_notes(&manager, &dir.path(), vec![invalid_trash]).is_err());
        assert!(import_notes(&manager, &dir.path(), Vec::new()).is_err());
        let too_many = (0..MAX_NOTES).map(|_| imported("capacity")).collect();
        assert!(import_notes(&manager, &dir.path(), too_many).is_err());
        assert_eq!(fs::read(dir.path()).unwrap(), before);
        fs::create_dir(dir.path().with_extension("json.tmp")).unwrap();
        assert!(import_notes(&manager, &dir.path(), vec![imported("write failure")]).is_err());
        manager
            .read(&dir.path(), |store, _| {
                assert_eq!(store.notes.len(), 1);
                Ok(())
            })
            .unwrap();
        assert_eq!(fs::read(dir.path()).unwrap(), before);
    }

    #[test]
    fn both_legacy_files_merge_once_and_keep_window_and_memo_fields() {
        let dir = TestDir::new();
        let path = dir.path();
        let sticky = path.with_file_name("notes.json");
        let memos = dir.0.join("Memos/memos.json");
        let id = Uuid::new_v4().to_string();
        let original = serde_json::json!({"version":1,"notes":[{
            "id":id, "title":"旧便签", "content":"内容", "color":"blue", "pinned":true,
            "revision":2, "createdAt":1, "updatedAt":2, "completed":true, "trashedAt":null,
            "geometry":{"x":25,"y":28,"width":300,"height":280}
        }]})
        .to_string();
        let memo = serde_json::json!({"version":1,"notes":[{
            "id":id, "title":"长备忘录", "body":"长".repeat(100_000), "pinned":true,
            "revision":4, "createdAt":5, "updatedAt":8, "tags":["工作","one two"], "archived":true, "trashedAt":7
        }]}).to_string();
        fs::create_dir_all(sticky.parent().unwrap()).unwrap();
        fs::create_dir_all(memos.parent().unwrap()).unwrap();
        fs::write(&sticky, &original).unwrap();
        fs::write(&memos, &memo).unwrap();
        let manager = StickyNoteManager::default();
        let imported_id = manager
            .read(&path, |store, _| {
                assert_eq!(store.notes.len(), 2);
                let first = &store.notes[0];
                assert_eq!(first.note.id, id);
                assert!(first.note.completed && first.note.pinned && first.note.library_pinned);
                assert_eq!(first.geometry.unwrap().width, 300);
                let second = &store.notes[1].note;
                assert_ne!(second.id, id);
                assert_eq!(second.content.chars().count(), 100_000);
                assert_eq!(second.tags, ["工作", "one two"]);
                assert!(second.library_pinned && second.archived && !second.pinned);
                assert_eq!(
                    (
                        second.created_at,
                        second.updated_at,
                        second.revision,
                        second.trashed_at
                    ),
                    (5, 8, 4, Some(7))
                );
                Ok(second.id.clone())
            })
            .unwrap();
        archive_note(&manager, &path, &imported_id, ArchiveAction::Delete).unwrap();
        manager.invalidate();
        manager
            .read(&path, |store, _| {
                assert_eq!(store.notes.len(), 1);
                Ok(())
            })
            .unwrap();
        assert_eq!(fs::read_to_string(sticky).unwrap(), original);
        assert_eq!(fs::read_to_string(memos).unwrap(), memo);
    }

    #[test]
    fn damaged_legacy_data_never_commits_a_partial_library() {
        let dir = TestDir::new();
        let path = dir.path();
        let memos = dir.0.join("Memos/memos.json");
        fs::create_dir_all(memos.parent().unwrap()).unwrap();
        fs::write(&memos, b"bad").unwrap();
        fs::write(
            memos.with_extension("json.bak"),
            br#"{"version":1,"notes":[]}"#,
        )
        .unwrap();
        let manager = StickyNoteManager::default();
        assert!(create_note(&manager, &path).is_err());
        assert!(!path.exists());
        assert_eq!(fs::read(&memos).unwrap(), b"bad");
        fs::remove_file(&memos).unwrap();
        assert!(create_note(&manager, &path).is_ok());
        assert!(!memos.exists());
    }

    #[test]
    fn organization_survives_desktop_autosave_and_trash_restore() {
        let dir = TestDir::new();
        let path = dir.path();
        let manager = StickyNoteManager::default();
        let note = create_seeded_note(
            &manager,
            &path,
            StickyNoteSeed {
                tags: vec!["标签".into()],
                ..Default::default()
            },
        )
        .unwrap();
        let id = &note.note.id;
        reserve_open(&manager, &path, id).unwrap();
        organize_note(&manager, &path, id, Organization::Pin).unwrap();
        organize_note(&manager, &path, id, Organization::Archive).unwrap();
        let saved = save_note(&manager, &path, draft(&note, "autosave")).unwrap();
        assert!(
            saved.note.archived
                && saved.note.library_pinned
                && !saved.note.pinned
                && !saved.note.completed
        );
        assert_eq!(saved.note.tags, ["标签"]);
        manager.remove_session(id);
        archive_note(&manager, &path, id, ArchiveAction::Trash).unwrap();
        assert!(organize_note(&manager, &path, id, Organization::Unarchive).is_err());
        archive_note(&manager, &path, id, ArchiveAction::Restore).unwrap();
        assert!(read_store(&path).unwrap().notes[0].note.archived);
        organize_note(&manager, &path, id, Organization::Unpin).unwrap();
        organize_note(&manager, &path, id, Organization::Unarchive).unwrap();
        let final_note = &read_store(&path).unwrap().notes[0].note;
        assert!(!final_note.archived && !final_note.library_pinned && !final_note.pinned);
    }

    #[test]
    fn collapsed_close_keeps_expanded_size_and_session_cleanup_releases_window_state() {
        let position = tauri::PhysicalPosition::new(-450, 300);
        let collapsed_size = tauri::PhysicalSize::new(500, 81);
        assert_eq!(
            close_geometry(position, collapsed_size, Some((500, 570))),
            Geometry {
                x: -450,
                y: 300,
                width: 500,
                height: 570
            }
        );
        assert_eq!(close_geometry(position, collapsed_size, None).height, 81);
        let manager = StickyNoteManager::default();
        let id = Uuid::new_v4().to_string();
        {
            let mut inner = manager.0.lock().unwrap();
            inner.sessions.insert(id.clone(), Session::Open);
            inner.collapsed_sizes.insert(id.clone(), (500, 570));
            inner.window_transitions.insert(id.clone());
        }
        manager.remove_session(&id);
        let inner = manager.0.lock().unwrap();
        assert!(!inner.sessions.contains_key(&id));
        assert!(!inner.collapsed_sizes.contains_key(&id));
        assert!(!inner.window_transitions.contains(&id));
    }

    #[test]
    fn completion_survives_autosave_reopen_and_restore() {
        let dir = TestDir::new();
        let manager = StickyNoteManager::default();
        let path = dir.path();
        let note = create_note(&manager, &path).unwrap();
        let id = &note.note.id;
        reserve_open(&manager, &path, id).unwrap();
        mark_completed(&manager, &path, id, true).unwrap();
        let saved = save_note(&manager, &path, draft(&note, "still editable")).unwrap();
        assert!(saved.note.completed);
        manager.remove_session(id);
        archive_note(&manager, &path, id, ArchiveAction::Trash).unwrap();
        assert!(mark_completed(&manager, &path, id, false).is_err());
        archive_note(&manager, &path, id, ArchiveAction::Restore).unwrap();
        assert!(read_store(&path).unwrap().notes[0].note.completed);
        mark_completed(&manager, &path, id, false).unwrap();
        let stored = read_store(&path).unwrap();
        assert!(!stored.notes[0].note.completed);
        assert_eq!(stored.notes[0].note.content, "still editable");
    }

    #[test]
    fn library_edits_require_a_closed_note_and_current_revision() {
        let dir = TestDir::new();
        let manager = StickyNoteManager::default();
        let note = create_note(&manager, &dir.path()).unwrap();
        let edit = || persist_draft(&manager, &dir.path(), draft(&note, "修改正文"), true);
        reserve_open(&manager, &dir.path(), &note.note.id).unwrap();
        assert!(edit().unwrap_err().contains("小窗"));
        manager.remove_session(&note.note.id);
        let saved = edit().unwrap();
        assert_eq!(saved.note.content, "修改正文");
        assert_eq!(saved.note.revision, 2);
        assert!(!saved.opened);
        assert!(edit().unwrap_err().contains("其他位置"));
    }

    #[test]
    fn round_trip_revision_and_conflicting_save() {
        let dir = TestDir::new();
        let manager = StickyNoteManager::default();
        let created = create_note(&manager, &dir.path()).unwrap();
        let saved = save_note(&manager, &dir.path(), draft(&created, "第一行\n第二行 📝")).unwrap();
        assert_eq!(saved.note.revision, 2);
        assert!(save_note(&manager, &dir.path(), draft(&created, "stale")).is_err());
        manager.invalidate();
        manager
            .read(&dir.path(), |store, _| {
                assert_eq!(store.notes[0].note.content, "第一行\n第二行 📝");
                assert!(!store.notes[0].note.pinned);
                Ok(())
            })
            .unwrap();
        assert!(dir.path().with_extension("json.bak").is_file());
    }

    #[test]
    fn missing_primary_recovers_backup_but_corruption_is_not_overwritten() {
        let dir = TestDir::new();
        let manager = StickyNoteManager::default();
        let created = create_note(&manager, &dir.path()).unwrap();
        save_note(&manager, &dir.path(), draft(&created, "next revision")).unwrap();
        fs::remove_file(dir.path()).unwrap();
        manager.invalidate();
        manager
            .read(&dir.path(), |store, _| {
                assert_eq!(store.notes[0].note.revision, 1);
                Ok(())
            })
            .unwrap();
        fs::write(dir.path(), b"damaged").unwrap();
        manager.invalidate();
        assert!(create_note(&manager, &dir.path()).is_err());
        assert_eq!(fs::read(dir.path()).unwrap(), b"damaged");
    }

    #[test]
    fn cache_tracks_root_and_failed_write_does_not_replace_cache() {
        let first = TestDir::new();
        let second = TestDir::new();
        let manager = StickyNoteManager::default();
        let note = create_note(&manager, &first.path()).unwrap();
        manager
            .read(&second.path(), |store, _| {
                assert!(store.notes.is_empty());
                Ok(())
            })
            .unwrap();
        manager
            .read(&first.path(), |store, _| {
                assert_eq!(store.notes[0].note.id, note.note.id);
                Ok(())
            })
            .unwrap();
        fs::create_dir(first.path().with_extension("json.tmp")).unwrap();
        assert!(save_note(&manager, &first.path(), draft(&note, "must not commit")).is_err());
        manager
            .read(&first.path(), |store, _| {
                assert!(store.notes[0].note.content.is_empty());
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn concurrent_creates_are_serialized_without_lost_notes() {
        let dir = TestDir::new();
        let manager = StickyNoteManager::default();
        let threads: Vec<_> = (0..12)
            .map(|_| {
                let path = dir.path();
                let manager = manager.clone();
                std::thread::spawn(move || create_note(&manager, &path).unwrap())
            })
            .collect();
        let ids: HashSet<_> = threads
            .into_iter()
            .map(|t| t.join().unwrap().note.id)
            .collect();
        assert_eq!(ids.len(), 12);
        assert_eq!(read_store(&dir.path()).unwrap().notes.len(), 12);
    }

    #[test]
    fn concurrent_saves_cannot_overwrite_the_same_revision() {
        let dir = TestDir::new();
        let manager = StickyNoteManager::default();
        let note = create_note(&manager, &dir.path()).unwrap();
        let barrier = Arc::new(std::sync::Barrier::new(2));
        let threads: Vec<_> = ["first", "second"]
            .into_iter()
            .map(|content| {
                let manager = manager.clone();
                let path = dir.path();
                let barrier = barrier.clone();
                let draft = draft(&note, content);
                std::thread::spawn(move || {
                    barrier.wait();
                    save_note(&manager, &path, draft)
                })
            })
            .collect();
        let results: Vec<_> = threads
            .into_iter()
            .map(|thread| thread.join().unwrap())
            .collect();
        assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
        assert_eq!(read_store(&dir.path()).unwrap().notes[0].note.revision, 2);
    }

    #[test]
    fn note_windows_cannot_access_other_notes_or_management() {
        let first = Uuid::new_v4().to_string();
        let second = Uuid::new_v4().to_string();
        let label = format!("{LABEL_PREFIX}{first}");
        assert!(authorize_note_label(&label, &first, false).is_ok());
        assert!(authorize_note_label(&label, &second, true).is_err());
        assert!(!is_manager(&label));
        assert!(authorize_note_label("main", &first, true).is_ok());
        assert!(authorize_note_label("main", &first, false).is_err());
        assert!(authorize_note_label("quick-host-1", &first, true).is_ok());
        assert!(authorize_note_label("capture-overlay", &first, true).is_err());
    }

    #[test]
    fn permanent_delete_reclaims_capacity() {
        let dir = TestDir::new();
        let manager = StickyNoteManager::default();
        let first = create_note(&manager, &dir.path()).unwrap();
        manager
            .mutate(&dir.path(), |store, _| {
                let template = store.notes[0].clone();
                for _ in 1..MAX_NOTES {
                    let mut record = template.clone();
                    record.note.id = Uuid::new_v4().to_string();
                    store.notes.push(record);
                }
                Ok(())
            })
            .unwrap();
        assert!(create_note(&manager, &dir.path()).is_err());
        archive_note(&manager, &dir.path(), &first.note.id, ArchiveAction::Trash).unwrap();
        assert!(create_note(&manager, &dir.path()).is_err());
        archive_note(&manager, &dir.path(), &first.note.id, ArchiveAction::Delete).unwrap();
        assert!(create_note(&manager, &dir.path()).is_ok());
    }

    #[test]
    fn archive_refuses_open_notes_and_delete_requires_trash() {
        let dir = TestDir::new();
        let manager = StickyNoteManager::default();
        let note = create_note(&manager, &dir.path()).unwrap();
        let id = note.note.id;
        assert!(archive_note(&manager, &dir.path(), &id, ArchiveAction::Delete).is_err());
        reserve_open(&manager, &dir.path(), &id).unwrap();
        assert!(manager.has_open_notes());
        assert!(archive_note(&manager, &dir.path(), &id, ArchiveAction::Trash).is_err());
        assert!(reserve_open(&manager, &dir.path(), &id).is_err());
        manager.remove_session(&id);
        archive_note(&manager, &dir.path(), &id, ArchiveAction::Trash).unwrap();
        assert!(reserve_open(&manager, &dir.path(), &id).is_err());
        archive_note(&manager, &dir.path(), &id, ArchiveAction::Restore).unwrap();
        archive_note(&manager, &dir.path(), &id, ArchiveAction::Trash).unwrap();
        archive_note(&manager, &dir.path(), &id, ArchiveAction::Delete).unwrap();
        assert!(read_store(&dir.path()).unwrap().notes.is_empty());
    }

    #[test]
    fn limits_validate_before_mutating_and_cap_windows() {
        assert!(validate_id("../notes").is_err());
        assert!(validate_fields("", "", "red", 1).is_err());
        assert!(validate_fields("", "", "yellow", 0).is_err());
        assert!(validate_fields(&"a".repeat(MAX_TITLE + 1), "", "yellow", 1).is_err());
        assert!(validate_fields("", &"a".repeat(MAX_CONTENT + 1), "yellow", 1).is_err());
        assert!(validate_fields("", &"📝".repeat(MAX_CONTENT / 2 + 1), "yellow", 1).is_err());
        let dir = TestDir::new();
        let manager = StickyNoteManager::default();
        for _ in 0..MAX_WINDOWS {
            let note = create_note(&manager, &dir.path()).unwrap();
            reserve_open(&manager, &dir.path(), &note.note.id).unwrap();
        }
        let extra = create_note(&manager, &dir.path()).unwrap();
        assert!(reserve_open(&manager, &dir.path(), &extra.note.id).is_err());
    }

    #[test]
    fn offscreen_and_hidpi_geometry_stays_reachable() {
        let areas = [
            (
                Geometry {
                    x: -1920,
                    y: 0,
                    width: 1920,
                    height: 1040,
                },
                1.0,
            ),
            (
                Geometry {
                    x: 0,
                    y: 0,
                    width: 1920,
                    height: 1040,
                },
                1.5,
            ),
        ];
        let result = clamp_geometry(
            Geometry {
                x: 4000,
                y: 2000,
                width: 100,
                height: 100,
            },
            &areas,
        )
        .unwrap();
        assert_eq!(
            result,
            Geometry {
                x: 1545,
                y: 680,
                width: 375,
                height: 360
            }
        );
        let left = clamp_geometry(
            Geometry {
                x: -1900,
                y: 10,
                width: 400,
                height: 400,
            },
            &areas,
        )
        .unwrap();
        assert_eq!(left.x, -1900);
        assert!(clamp_geometry(left, &[]).is_none());
    }

    #[test]
    fn category_validates_and_persists_independently_from_desktop_autosave() {
        let dir = TestDir::new();
        let path = dir.path();
        let manager = StickyNoteManager::default();
        assert!(validate_category("加急").is_ok());
        assert!(validate_category("").is_ok());
        assert!(validate_category(" 加急").is_err());
        assert!(validate_category(&"类".repeat(MAX_CATEGORY + 1)).is_err());
        assert!(validate_category("坏\0类").is_err());

        let note = create_seeded_note(
            &manager,
            &path,
            StickyNoteSeed {
                category: "待做".into(),
                tags: vec!["日常".into()],
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(note.note.category, "待做");
        reserve_open(&manager, &path, &note.note.id).unwrap();
        update_note_category(&manager, &path, &note.note.id, "加急".into()).unwrap();
        let saved = save_note(&manager, &path, draft(&note, "桌面编辑正文")).unwrap();
        assert_eq!(saved.note.category, "加急");
        assert_eq!(saved.note.tags, ["日常"]);

        let mut with_meta = draft(&saved, "桌面更新标签和分类");
        with_meta.tags = Some(vec!["日常".into(), "重点".into()]);
        with_meta.category = Some("灵感".into());
        let saved2 = save_note(&manager, &path, with_meta).unwrap();
        assert_eq!(saved2.note.tags, ["日常", "重点"]);
        assert_eq!(saved2.note.category, "灵感");

        manager.remove_session(&note.note.id);
        archive_note(&manager, &path, &note.note.id, ArchiveAction::Trash).unwrap();
        assert!(update_note_category(&manager, &path, &note.note.id, "加急".into()).is_err());
        assert!(is_note_window_label(&format!(
            "{LABEL_PREFIX}{}",
            note.note.id
        )));
        assert!(!is_note_window_label("sticky-note-invalid"));
    }
}
