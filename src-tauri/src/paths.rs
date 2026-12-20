//! Application paths. Everything the launcher persists lives in the OS-specific
//! config/data directories under `OctoClient` so a portable or packaged build behaves the same.

use std::fs;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

use crate::error::Result;

const APP_FOLDER: &str = "OctoClient";
const LEGACY_APP_FOLDER: &str = "gg.frostclient.launcher";

#[derive(Debug, Clone)]
pub struct AppPaths {
    pub config_dir: PathBuf,
    pub data_dir: PathBuf,
    pub config_file: PathBuf,
    pub auth_fallback_file: PathBuf,
    pub skins_dir: PathBuf,
    pub instances_dir: PathBuf,
    pub version_cache_file: PathBuf,
}

impl AppPaths {
    pub fn resolve(app: &AppHandle) -> Result<Self> {
        let config_root = app.path().config_dir().ok();
        let data_root = app.path().data_dir().ok();

        let config_dir = match &config_root {
            Some(root) => root.join(APP_FOLDER),
            None => app.path().app_config_dir()?,
        };
        let data_dir = match &data_root {
            Some(root) => root.join(APP_FOLDER),
            None => app.path().app_data_dir()?,
        };

        if let Some(root) = &config_root {
            migrate_legacy_entries(
                &root.join(LEGACY_APP_FOLDER),
                &config_dir,
                &["config.json", "minecraft-versions.json"],
            );
        }
        if let Some(root) = &data_root {
            migrate_legacy_entries(
                &root.join(LEGACY_APP_FOLDER),
                &data_dir,
                &["auth-session.json", "skins", "instances", "mods-source", "exports"],
            );
        }

        let skins_dir = data_dir.join("skins");
        let instances_dir = data_dir.join("instances");

        fs::create_dir_all(&config_dir)?;
        fs::create_dir_all(&data_dir)?;
        fs::create_dir_all(&skins_dir)?;
        fs::create_dir_all(&instances_dir)?;

        Ok(Self {
            config_file: config_dir.join("config.json"),
            auth_fallback_file: data_dir.join("auth-session.json"),
            version_cache_file: config_dir.join("minecraft-versions.json"),
            config_dir,
            data_dir,
            skins_dir,
            instances_dir,
        })
    }
}

/// Moves launcher data from the legacy `gg.frostclient.launcher` directory into
/// `OctoClient` when upgrading, without overwriting files already present.
fn migrate_legacy_entries(legacy_dir: &Path, target_dir: &Path, entries: &[&str]) {
    if !legacy_dir.is_dir() || legacy_dir == target_dir {
        return;
    }
    if fs::create_dir_all(target_dir).is_err() {
        return;
    }
    for name in entries {
        let src = legacy_dir.join(name);
        let dst = target_dir.join(name);
        if !src.exists() || dst.exists() {
            continue;
        }
        let _ = fs::rename(&src, &dst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_missing_legacy_entries_without_overwriting() {
        let root = std::env::temp_dir().join(format!(
            "octoclient-paths-test-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        let legacy = root.join(LEGACY_APP_FOLDER);
        let target = root.join(APP_FOLDER);
        fs::create_dir_all(legacy.join("instances/MeinPack")).unwrap();
        fs::write(legacy.join("config.json"), b"old-config").unwrap();
        fs::write(legacy.join("auth-session.json"), b"old-auth").unwrap();

        fs::create_dir_all(&target).unwrap();
        fs::write(target.join("config.json"), b"new-config").unwrap();

        migrate_legacy_entries(
            &legacy,
            &target,
            &["config.json", "auth-session.json", "instances"],
        );

        assert_eq!(fs::read(target.join("config.json")).unwrap(), b"new-config");
        assert_eq!(fs::read(target.join("auth-session.json")).unwrap(), b"old-auth");
        assert!(target.join("instances/MeinPack").is_dir());

        let _ = fs::remove_dir_all(&root);
    }
}
