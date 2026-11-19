//! Durable, revision-checked timeline memos shared by all application windows.
use super::storage::StorageManager;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use uuid::Uuid;

const MAX_NOTES: usize = 500;
const MAX_BYTES: u64 = 32 * 1024 * 1024;
const MAX_REVISION: u64 = 9_007_199_254_740_990;

#[derive(Clone, Default)]
pub(crate) struct MemoManager(Arc<Mutex<()>>);
impl MemoManager {
    pub(crate) fn migration_guard(&self) -> Result<MutexGuard<'_, ()>, String> {
        self.0.lock().map_err(|_| "备忘录存储状态不可用".into())
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Memo {
    id: String,
    title: String,
    body: String,
    tags: Vec<String>,
    pinned: bool,
    archived: bool,
    trashed_at: Option<i64>,
    created_at: i64,
    updated_at: i64,
    revision: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MemoSeed {
    title: String,
    body: String,
    tags: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MemoDraft {
    id: String,
    title: String,
    body: String,
    tags: Vec<String>,
    revision: u64,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct Store {
    version: u32,
    notes: Vec<Memo>,
}

fn valid_id(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|id_parsed| id_parsed.to_string() == id)
}

fn validate_fields(title: &str, body: &str, tags: &[String]) -> Result<(), String> {
    if title.encode_utf16().count() > 160 || body.encode_utf16().count() > 100_000 {
        return Err("备忘录标题最多 160 字，正文最多 100000 字".into());
    }
    if title.contains('\0') || body.contains('\0') || tags.len() > 8 {
        return Err("备忘录内容或标签无效".into());
    }
    let mut seen = HashSet::new();
    for tag in tags {
        if tag.trim() != tag
            || tag.is_empty()
            || tag.contains('\0')
            || tag.encode_utf16().count() > 32
            || !seen.insert(tag)
        {
            return Err("标签必须非空、不重复，且每项最多 32 字".into());
        }
    }
    Ok(())
}

fn validate_store(store: &Store) -> Result<(), String> {
    if store.version != 1 || store.notes.len() > MAX_NOTES {
        return Err("备忘录文件版本或数量无效".into());
    }
    let mut ids = HashSet::new();
    for note in &store.notes {
        validate_fields(&note.title, &note.body, &note.tags)?;
        if !valid_id(&note.id)
            || !ids.insert(&note.id)
            || note.revision == 0
            || note.revision > MAX_REVISION
            || note.created_at <= 0
            || note.updated_at < note.created_at
            || note
                .trashed_at
                .is_some_and(|time| time < note.created_at || time > note.updated_at)
        {
            return Err("备忘录文件包含无效标识、版本或时间".into());
        }
    }
    Ok(())
}

fn read_file(path: &Path) -> Result<Store, String> {
    let file = File::open(path).map_err(|e| format!("读取备忘录失败: {e}"))?;
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("读取备忘录失败: {e}"))?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("备忘录文件过大，原文件已保留".into());
    }
    let store: Store =
        serde_json::from_slice(&bytes).map_err(|e| format!("备忘录文件损坏，原文件已保留: {e}"))?;
    validate_store(&store).map_err(|e| format!("备忘录文件损坏，原文件已保留: {e}"))?;
    Ok(store)
}

fn read_store(path: &Path) -> Result<Store, String> {
    match fs::metadata(path) {
        Ok(_) => return read_file(path),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("读取备忘录状态失败: {error}")),
    }
    let backup = path.with_extension("json.bak");
    match fs::metadata(&backup) {
        Ok(_) => {
            let store = read_file(&backup)?;
            write_store(path, &store)?;
            Ok(store)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Store {
            version: 1,
            notes: vec![],
        }),
        Err(error) => Err(format!("读取备忘录备份状态失败: {error}")),
    }
}

fn write_temp(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| format!("创建备忘录临时文件失败: {e}"))?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|e| format!("保存备忘录失败: {e}"))
}

fn write_store(path: &Path, store: &Store) -> Result<(), String> {
    validate_store(store)?;
    let bytes = serde_json::to_vec(store).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("备忘录总大小超过 32 MiB，原数据已保留".into());
    }
    let parent = path.parent().ok_or("备忘录目录无效")?;
    fs::create_dir_all(parent).map_err(|e| format!("创建备忘录目录失败: {e}"))?;
    let temporary = parent.join(format!(".memo-{}.tmp", Uuid::new_v4()));
    let backup_temp = parent.join(format!(".memo-backup-{}.tmp", Uuid::new_v4()));
    let backup = path.with_extension("json.bak");
    let result = (|| {
        write_temp(&temporary, &bytes)?;
        if path.exists() {
            let old = fs::read(path).map_err(|e| format!("读取备忘录备份失败: {e}"))?;
            write_temp(&backup_temp, &old)?;
            fs::rename(&backup_temp, &backup).map_err(|e| format!("提交备忘录备份失败: {e}"))?;
        }
        fs::rename(&temporary, path).map_err(|e| format!("提交备忘录失败，原数据已保留: {e}"))
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
        let _ = fs::remove_file(&backup_temp);
    }
    result
}

fn storage_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .state::<StorageManager>()
        .layout()?
        .kits
        .join("Memos")
        .join("memos.json"))
}

fn authorize(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "main"
        || window
            .label()
            .starts_with(super::quick_host::QUICK_HOST_LABEL_PREFIX)
    {
        Ok(())
    } else {
        Err("当前窗口不能管理备忘录".into())
    }
}

async fn io<T: Send + 'static>(
    app: &AppHandle,
    f: impl FnOnce(&Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let _work = super::launch::keep_native_work(app);
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let manager = app.state::<MemoManager>();
        let _guard = manager.migration_guard()?;
        let path = storage_path(&app)?;
        f(&path)
    })
    .await
    .map_err(|e| format!("备忘录任务异常结束: {e}"))?
}

fn notify(app: &AppHandle, id: &str) {
    let _ = app.emit("memos-changed", serde_json::json!({ "id": id }));
}

fn create(path: &Path, seed: MemoSeed) -> Result<Memo, String> {
    validate_fields(&seed.title, &seed.body, &seed.tags)?;
    let mut store = read_store(path)?;
    if store.notes.len() >= MAX_NOTES {
        return Err("最多保存 500 条备忘录，请先从回收站永久删除不需要的记录".into());
    }
    let now = Utc::now().timestamp_millis();
    let note = Memo {
        id: Uuid::new_v4().to_string(),
        title: seed.title,
        body: seed.body,
        tags: seed.tags,
        pinned: false,
        archived: false,
        trashed_at: None,
        created_at: now,
        updated_at: now,
        revision: 1,
    };
    store.notes.push(note.clone());
    write_store(path, &store)?;
    Ok(note)
}

fn editable<'a>(store: &'a mut Store, id: &str, revision: u64) -> Result<&'a mut Memo, String> {
    if !valid_id(id) {
        return Err("备忘录标识无效".into());
    }
    let note = store
        .notes
        .iter_mut()
        .find(|note| note.id == id)
        .ok_or("备忘录不存在")?;
    if note.revision != revision {
        return Err("备忘录版本冲突，请重新读取后处理未保存的内容".into());
    }
    if note.revision >= MAX_REVISION {
        return Err("备忘录版本已达上限".into());
    }
    Ok(note)
}

fn touch(note: &mut Memo) {
    note.updated_at = Utc::now()
        .timestamp_millis()
        .max(note.updated_at.saturating_add(1));
    note.revision += 1;
}

fn update(path: &Path, draft: MemoDraft) -> Result<Memo, String> {
    validate_fields(&draft.title, &draft.body, &draft.tags)?;
    let mut store = read_store(path)?;
    let note = editable(&mut store, &draft.id, draft.revision)?;
    if note.trashed_at.is_some() {
        return Err("请先恢复回收站中的备忘录".into());
    }
    note.title = draft.title;
    note.body = draft.body;
    note.tags = draft.tags;
    touch(note);
    let result = note.clone();
    write_store(path, &store)?;
    Ok(result)
}

fn set_state(path: &Path, id: &str, revision: u64, action: &str) -> Result<Memo, String> {
    let mut store = read_store(path)?;
    let note = editable(&mut store, id, revision)?;
    match action {
        "pin" if note.trashed_at.is_none() => note.pinned = true,
        "unpin" if note.trashed_at.is_none() => note.pinned = false,
        "archive" if note.trashed_at.is_none() => note.archived = true,
        "unarchive" if note.trashed_at.is_none() => note.archived = false,
        "trash" if note.trashed_at.is_none() => {
            touch(note);
            note.trashed_at = Some(note.updated_at);
            let result = note.clone();
            write_store(path, &store)?;
            return Ok(result);
        }
        "restore" if note.trashed_at.is_some() => note.trashed_at = None,
        _ => return Err("备忘录状态操作无效".into()),
    }
    touch(note);
    let result = note.clone();
    write_store(path, &store)?;
    Ok(result)
}

fn delete_trashed(path: &Path, id: &str, revision: u64) -> Result<(), String> {
    let mut store = read_store(path)?;
    if editable(&mut store, id, revision)?.trashed_at.is_none() {
        return Err("只能永久删除回收站中的备忘录".into());
    }
    store.notes.retain(|note| note.id != id);
    write_store(path, &store)
}

#[tauri::command]
pub(crate) async fn list_memos(window: WebviewWindow) -> Result<Vec<Memo>, String> {
    authorize(&window)?;
    io(window.app_handle(), |path| Ok(read_store(path)?.notes)).await
}

#[tauri::command]
pub(crate) async fn create_memo(window: WebviewWindow, seed: MemoSeed) -> Result<Memo, String> {
    authorize(&window)?;
    let app = window.app_handle().clone();
    let note = io(&app, move |path| create(path, seed)).await?;
    notify(&app, &note.id);
    Ok(note)
}

#[tauri::command]
pub(crate) async fn update_memo(window: WebviewWindow, draft: MemoDraft) -> Result<Memo, String> {
    authorize(&window)?;
    let app = window.app_handle().clone();
    let note = io(&app, move |path| update(path, draft)).await?;
    notify(&app, &note.id);
    Ok(note)
}

#[tauri::command]
pub(crate) async fn set_memo_state(
    window: WebviewWindow,
    id: String,
    revision: u64,
    action: String,
) -> Result<Memo, String> {
    authorize(&window)?;
    let app = window.app_handle().clone();
    let note = io(&app, move |path| set_state(path, &id, revision, &action)).await?;
    notify(&app, &note.id);
    Ok(note)
}

#[tauri::command]
pub(crate) async fn delete_memo_permanently(
    window: WebviewWindow,
    id: String,
    revision: u64,
) -> Result<(), String> {
    authorize(&window)?;
    let app = window.app_handle().clone();
    let changed_id = id.clone();
    io(&app, move |path| delete_trashed(path, &id, revision)).await?;
    notify(&app, &changed_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            Self(std::env::temp_dir().join(format!("dtkit-memos-test-{}", Uuid::new_v4())))
        }
        fn path(&self) -> PathBuf {
            self.0.join("memos.json")
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn seed(body: &str) -> MemoSeed {
        MemoSeed {
            title: "标题".into(),
            body: body.into(),
            tags: vec!["工作".into()],
        }
    }
    fn draft(note: &Memo, body: &str) -> MemoDraft {
        MemoDraft {
            id: note.id.clone(),
            title: note.title.clone(),
            body: body.into(),
            tags: note.tags.clone(),
            revision: note.revision,
        }
    }

    #[test]
    fn lifecycle_persists_and_conflicting_edits_do_not_overwrite() {
        let fixture = Fixture::new();
        let path = fixture.path();
        let initial = create(&path, seed("初稿")).unwrap();
        let updated = update(&path, draft(&initial, "窗口 A 的内容")).unwrap();
        assert!(update(&path, draft(&initial, "窗口 B 的内容"))
            .unwrap_err()
            .contains("版本冲突"));
        assert_eq!(read_store(&path).unwrap().notes[0].body, "窗口 A 的内容");
        let archived = set_state(&path, &updated.id, updated.revision, "archive").unwrap();
        let trashed = set_state(&path, &archived.id, archived.revision, "trash").unwrap();
        assert!(update(&path, draft(&trashed, "意外修改")).is_err());
        let restored = set_state(&path, &trashed.id, trashed.revision, "restore").unwrap();
        assert!(restored.archived);
        assert!(delete_trashed(&path, &restored.id, restored.revision).is_err());
        let trashed = set_state(&path, &restored.id, restored.revision, "trash").unwrap();
        delete_trashed(&path, &trashed.id, trashed.revision).unwrap();
        assert!(read_store(&path).unwrap().notes.is_empty());
    }

    #[test]
    fn invalid_and_corrupt_data_are_preserved() {
        let fixture = Fixture::new();
        let path = fixture.path();
        let initial = create(&path, seed("原始")).unwrap();
        let before = fs::read(&path).unwrap();
        let mut bad = draft(&initial, "修改");
        bad.tags = vec!["重复".into(), "重复".into()];
        assert!(update(&path, bad).is_err());
        assert_eq!(fs::read(&path).unwrap(), before);
        fs::write(&path, b"{not json").unwrap();
        assert!(create(&path, seed("不能覆盖"))
            .unwrap_err()
            .contains("损坏"));
        assert_eq!(fs::read(&path).unwrap(), b"{not json");
    }

    #[test]
    fn backup_recovers_if_primary_is_missing() {
        let fixture = Fixture::new();
        let path = fixture.path();
        let initial = create(&path, seed("第一个版本")).unwrap();
        update(&path, draft(&initial, "第二个版本")).unwrap();
        fs::remove_file(&path).unwrap();
        assert_eq!(read_store(&path).unwrap().notes[0].body, "第一个版本");
        assert!(path.exists());
    }

    #[test]
    fn serialized_writers_keep_both_creations() {
        let fixture = Fixture::new();
        let path = fixture.path();
        let manager = MemoManager::default();
        let handles: Vec<_> = (0..8)
            .map(|n| {
                let manager = manager.clone();
                let path = path.clone();
                std::thread::spawn(move || {
                    let _guard = manager.migration_guard().unwrap();
                    create(&path, seed(&n.to_string())).unwrap()
                })
            })
            .collect();
        for handle in handles {
            handle.join().unwrap();
        }
        assert_eq!(read_store(&path).unwrap().notes.len(), 8);
    }
}
