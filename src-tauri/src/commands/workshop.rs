//! Werkstatt commands: play time, disk usage and the game log.
//!
//! All three are read-only and resolve their folder through the same helper the
//! rest of the launcher uses, so custom directories work as well.

use std::path::PathBuf;

use tauri::{AppHandle, State};

use crate::config::LauncherConfig;
use crate::error::Result;
use crate::state::AppState;
use crate::workshop::{self, LogView, PlayStats, StorageEntry};

use super::{active_instance_dir, instance_dir_for};

/// Instance picked in the UI, or the active one.
fn target_dir(
    app: &AppHandle,
    state: &AppState,
    config: &LauncherConfig,
    instance_id: Option<&str>,
) -> Result<PathBuf> {
    match instance_id.map(str::trim).filter(|value| !value.is_empty()) {
        Some(id) => Ok(instance_dir_for(app, state, config, id)?.1),
        None => Ok(active_instance_dir(app, state, config)?.1),
    }
}

/// Play time and progress of one profile, summed over all its worlds.
#[tauri::command]
pub fn workshop_stats(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: Option<String>,
) -> Result<PlayStats> {
    let config = state.config();
    let dir = target_dir(&app, &state, &config, instance_id.as_deref())?;
    Ok(workshop::play_stats(&dir))
}

/// Disk usage of every configured instance, biggest first.
#[tauri::command]
pub fn workshop_storage(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<StorageEntry>> {
    let config = state.config();
    let mut seen: Vec<PathBuf> = Vec::new();
    let mut entries: Vec<StorageEntry> = Vec::new();
    for instance in &config.instances {
        let Ok((_, dir)) = instance_dir_for(&app, &state, &config, &instance.id) else {
            continue;
        };
        // Two instances may share one folder; counting it twice would lie.
        if seen.iter().any(|other| other == &dir) {
            continue;
        }
        seen.push(dir.clone());
        let exists = dir.is_dir();
        let (bytes, files) = if exists {
            workshop::folder_usage(&dir)
        } else {
            (0, 0)
        };
        let top = if exists {
            workshop::top_folders(&dir, 3)
        } else {
            Vec::new()
        };
        entries.push(StorageEntry {
            instance_id: instance.id.clone(),
            name: instance.name.clone(),
            version: instance.version.clone(),
            directory: dir.to_string_lossy().to_string(),
            exists,
            bytes,
            files,
            top,
        });
    }
    entries.sort_by(|left, right| right.bytes.cmp(&left.bytes));
    Ok(entries)
}

/// Tail of `logs/latest.log` with a severity per line.
#[tauri::command]
pub fn workshop_log(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: Option<String>,
    lines: Option<usize>,
) -> Result<LogView> {
    let config = state.config();
    let dir = target_dir(&app, &state, &config, instance_id.as_deref())?;
    let path = dir.join("logs").join("latest.log");
    Ok(workshop::read_log(&path, lines.unwrap_or(400).clamp(25, 2_000)))
}
