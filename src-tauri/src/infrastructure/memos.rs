//! Read-only decoder for the former memo tool. Its files are never rewritten.
use serde::Deserialize;
use std::{collections::HashSet, fs::File, io::Read, path::Path};
use uuid::Uuid;

const MAX_NOTES: usize = 500;
const MAX_BYTES: u64 = 32 * 1024 * 1024;
const MAX_REVISION: u64 = 9_007_199_254_740_990;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Memo {
    pub(super) id: String,
    pub(super) title: String,
    pub(super) body: String,
    pub(super) tags: Vec<String>,
    pub(super) pinned: bool,
    pub(super) archived: bool,
    pub(super) trashed_at: Option<i64>,
    pub(super) created_at: i64,
    pub(super) updated_at: i64,
    pub(super) revision: u64,
}

#[derive(Deserialize)]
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

pub(super) fn read_legacy(path: &Path) -> Result<Vec<Memo>, String> {
    Ok(read_file(path)?.notes)
}
