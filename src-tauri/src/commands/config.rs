//! Settings commands.

use tauri::{AppHandle, Manager, State};

use super::instance_dir_for;
use crate::config::LauncherConfig;
use crate::error::Result;
use crate::state::AppState;

#[tauri::command]
pub fn get_config(state: State<'_, AppState>) -> LauncherConfig {
    state.config()
}

#[tauri::command]
pub fn save_config(
    app: AppHandle,
    state: State<'_, AppState>,
    config: LauncherConfig,
) -> Result<LauncherConfig> {
    let config = config.normalized();
    let previous = state.config();

    for next_inst in &config.instances {
        if next_inst.id == "default"
            || next_inst
                .directory
                .as_deref()
                .is_some_and(|value| !value.trim().is_empty())
        {
            continue;
        }
        let Some(prev_inst) = previous
            .instances
            .iter()
            .find(|entry| entry.id == next_inst.id)
        else {
            continue;
        };
        if prev_inst
            .directory
            .as_deref()
            .is_some_and(|value| !value.trim().is_empty())
        {
            continue;
        }
        if let (Ok((_, old_dir)), Ok((_, new_dir))) = (
            instance_dir_for(&app, &state, &previous, &prev_inst.id),
            instance_dir_for(&app, &state, &config, &next_inst.id),
        ) {
            if old_dir != new_dir
                && old_dir.parent() == new_dir.parent()
                && old_dir.is_dir()
                && !new_dir.exists()
            {
                let _ = std::fs::rename(&old_dir, &new_dir);
            }
        }
    }

    {
        let mut current = state
            .config
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *current = config.clone();
    }
    state.save_config()?;
    state.invalidate_java_cache();

    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_always_on_top(config.system.always_on_top);
    }

    Ok(config)
}

#[tauri::command]
pub fn reset_config(app: AppHandle, state: State<'_, AppState>) -> Result<LauncherConfig> {
    let config = LauncherConfig::default().normalized();

    {
        let mut current = state
            .config
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *current = config.clone();
    }
    state.save_config()?;
    state.invalidate_java_cache();

    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_always_on_top(config.system.always_on_top);
    }

    Ok(config)
}
