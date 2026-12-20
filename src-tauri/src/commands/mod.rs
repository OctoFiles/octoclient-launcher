//! Tauri commands, grouped by domain. The frontend talks to these via
//! `invoke(...)`; see `src/lib/bridge.ts` for the typed client.

pub mod auth;
pub mod config;
pub mod cosmetics;
pub mod discord;
pub mod friends;
pub mod gifs;
pub mod instances;
pub mod launcher;
pub mod news;
pub mod pack;
pub mod skins;
pub mod system;
pub mod updates;
pub mod workshop;

use std::path::PathBuf;

use tauri::{AppHandle, Manager};

use crate::config::{Instance, LauncherConfig};
use crate::error::{LauncherError, Result};
use crate::paths::AppPaths;
use crate::state::AppState;

/// Configured game directory or the default `~/.minecraft`.
pub fn resolve_game_dir(app: &AppHandle, config: &LauncherConfig) -> PathBuf {
    match config.game.directory.as_ref() {
        Some(dir) => PathBuf::from(dir),
        None => app
            .path()
            .home_dir()
            .map(|home| home.join(".minecraft"))
            .unwrap_or_else(|_| PathBuf::from(".minecraft")),
    }
}

pub fn find_instance(config: &LauncherConfig, id: &str) -> Result<Instance> {
    config
        .instances
        .iter()
        .find(|instance| instance.id == id)
        .cloned()
        .ok_or_else(|| LauncherError::Invalid("Instanz nicht gefunden.".into()))
}

/// Resolves the game directory of an instance.
///
/// * explicit `directory` wins,
/// * the migrated `default` instance keeps using the global game directory,
/// * every other instance gets its own folder named after the instance under
///   `<app data>/instances/<name>`.
pub fn instance_dir_for(
    app: &AppHandle,
    state: &AppState,
    config: &LauncherConfig,
    id: &str,
) -> Result<(Instance, PathBuf)> {
    let instance = find_instance(config, id)?;
    let dir = match instance
        .directory
        .as_deref()
        .filter(|value| !value.trim().is_empty())
    {
        Some(dir) => PathBuf::from(dir),
        None if instance.id == "default" => resolve_game_dir(app, config),
        // A custom game directory is the base for every instance, so installs
        // end up under the path the user configured in the settings. Each
        // instance keeps its own subfolder to separate mods and worlds.
        None => match config
            .game
            .directory
            .as_deref()
            .filter(|value| !value.trim().is_empty())
        {
            Some(base) => PathBuf::from(base)
                .join("instances")
                .join(instance_folder_name(config, &instance)),
            None => state
                .paths
                .instances_dir
                .join(instance_folder_name(config, &instance)),
        },
    };
    Ok((instance, dir))
}

/// Shared asset store for every instance.
///
/// Minecraft assets are content-addressed (SHA-1 folders), so 1.21, 1.26.2 and
/// modded instances can all read the same files. Keeping one store avoids
/// downloading the same several hundred megabytes again per instance.
pub fn shared_assets_dir(app: &AppHandle, state: &AppState, config: &LauncherConfig) -> PathBuf {
    let assets = resolve_game_dir(app, config).join("assets");
    // Older builds downloaded assets into every instance folder. Adopt the
    // first store that already has objects instead of downloading them again.
    if !assets.join("objects").is_dir() {
        for instance in &config.instances {
            let candidate = instance_dir_for(app, state, config, &instance.id)
                .map(|(_, dir)| dir.join("assets"))
                .ok();
            if let Some(candidate) = candidate {
                if candidate.join("objects").is_dir() {
                    let _ = std::fs::create_dir_all(&assets);
                    if std::fs::rename(&candidate, &assets).is_ok() {
                        break;
                    }
                }
            }
        }
    }
    assets
}

pub fn active_instance_dir(
    app: &AppHandle,
    state: &AppState,
    config: &LauncherConfig,
) -> Result<(Instance, PathBuf)> {
    let id = config.active_instance_id.clone();
    instance_dir_for(app, state, config, &id)
}

/// Computes a unique, filesystem-safe folder name from `target.name`.
pub fn instance_folder_name(config: &LauncherConfig, target: &Instance) -> String {
    let mut used: Vec<String> = Vec::new();
    for instance in &config.instances {
        if instance.id == "default"
            || instance
                .directory
                .as_deref()
                .is_some_and(|value| !value.trim().is_empty())
        {
            continue;
        }
        let base = sanitize_instance_folder_name(&instance.name);
        let mut candidate = base.clone();
        let mut suffix = 2usize;
        while used
            .iter()
            .any(|existing| existing.eq_ignore_ascii_case(&candidate))
        {
            candidate = format!("{base} ({suffix})");
            suffix += 1;
        }
        if instance.id == target.id {
            return candidate;
        }
        used.push(candidate);
    }
    sanitize_instance_folder_name(&target.name)
}

/// Renames old UUID-based instance folders (e.g. `D5B7...`) to the instance name
/// on startup when the named folder does not exist yet.
pub fn migrate_instance_folders(paths: &AppPaths, config: &LauncherConfig) {
    for instance in &config.instances {
        if instance.id == "default"
            || instance
                .directory
                .as_deref()
                .is_some_and(|value| !value.trim().is_empty())
        {
            continue;
        }
        let legacy_dir = paths.instances_dir.join(legacy_id_folder_name(&instance.id));
        let named_dir = paths
            .instances_dir
            .join(instance_folder_name(config, instance));
        if legacy_dir != named_dir && legacy_dir.is_dir() && !named_dir.exists() {
            let _ = std::fs::rename(&legacy_dir, &named_dir);
        }
    }
}

fn sanitize_instance_folder_name(name: &str) -> String {
    let mut cleaned: String = name
        .chars()
        .map(|character| {
            if character.is_control() || matches!(character, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '-'
            } else {
                character
            }
        })
        .take(80)
        .collect();
    cleaned = cleaned.trim_matches(|c: char| c == ' ' || c == '.').to_string();
    if cleaned.is_empty() {
        return "Instanz".into();
    }
    let stem = cleaned.split('.').next().unwrap_or(&cleaned);
    let reserved = matches!(
        stem.to_ascii_uppercase().as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    );
    if reserved {
        cleaned.push('_');
    }
    cleaned
}

fn legacy_id_folder_name(id: &str) -> String {
    let cleaned: String = id
        .chars()
        .filter(|character| character.is_ascii_alphanumeric() || *character == '-' || *character == '_')
        .take(64)
        .collect();
    if cleaned.is_empty() {
        "instance".into()
    } else {
        cleaned
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_instance(id: &str, name: &str) -> Instance {
        Instance {
            id: id.into(),
            name: name.into(),
            version: "1.21.10".into(),
            mod_profile: "fabric".into(),
            loader_version: None,
            favorite: true,
            directory: None,
        }
    }

    #[test]
    fn uses_instance_name_and_disambiguates_duplicates() {
        let first = test_instance("d5b7-1", "Survival 1.21");
        let second = test_instance("d5b7-2", "survival 1.21");
        let illegal = test_instance("d5b7-3", "Test: Pack/1?");
        let config = LauncherConfig {
            instances: vec![
                Instance::default(),
                first.clone(),
                second.clone(),
                illegal.clone(),
            ],
            ..LauncherConfig::default()
        };

        assert_eq!(instance_folder_name(&config, &first), "Survival 1.21");
        assert_eq!(instance_folder_name(&config, &second), "survival 1.21 (2)");
        assert_eq!(instance_folder_name(&config, &illegal), "Test- Pack-1-");
    }

    #[test]
    fn avoids_windows_reserved_names() {
        assert_eq!(sanitize_instance_folder_name("CON"), "CON_");
        assert_eq!(sanitize_instance_folder_name("...   "), "Instanz");
    }
}
