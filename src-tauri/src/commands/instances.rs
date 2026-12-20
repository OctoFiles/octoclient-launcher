//! Instance management: live versions, content folders and Modrinth installs.

use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::config::LauncherConfig;
use crate::curseforge;
use crate::error::{LauncherError, Result};
use crate::instances::{self, ContentEntry, ContentManifest, ContentSnapshot, InstalledPack};
use crate::minecraft_meta::{self, VersionCatalog};
use crate::modrinth;
use crate::state::AppState;

use super::instance_dir_for;

#[tauri::command]
pub async fn list_minecraft_versions(
    state: State<'_, AppState>,
    force: Option<bool>,
) -> Result<VersionCatalog> {
    minecraft_meta::catalog(
        &state.http,
        &state.paths.version_cache_file,
        force.unwrap_or(false),
    )
    .await
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstanceInfo {
    pub id: String,
    pub name: String,
    pub version: String,
    pub loader: String,
    pub directory: String,
    pub installed_versions: Vec<String>,
    pub mods: usize,
    pub resourcepacks: usize,
    pub shaderpacks: usize,
    pub packs: usize,
}

/// Puts the newest OctoClient mod jar into an instance right after it was
/// created, so the mod is there before the first start.
#[tauri::command]
pub async fn ensure_instance_mod(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<Option<String>> {
    let config = state.config();
    let (instance, dir) = instance_dir_for(&app, &state, &config, &instance_id)?;
    instances::ensure_layout(&dir)?;
    crate::octoclient_mod::ensure_installed(
        &state.http,
        &state.paths.data_dir,
        &dir,
        &instance.version,
        &instance.mod_profile,
    )
    .await
}

#[tauri::command]
pub fn instance_info(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<InstanceInfo> {
    let config = state.config();
    let (instance, dir) = instance_dir_for(&app, &state, &config, &instance_id)?;
    instances::ensure_layout(&dir)?;
    let mut manifest = ContentManifest::load(&dir)?;
    let snapshot = instances::snapshot(&dir, &mut manifest)?;
    let count = |kind: &str| {
        snapshot
            .entries
            .iter()
            .filter(|entry| entry.kind == kind)
            .count()
    };

    Ok(InstanceInfo {
        id: instance.id,
        name: instance.name,
        version: instance.version.clone(),
        loader: instance.mod_profile.clone(),
        directory: dir.to_string_lossy().to_string(),
        installed_versions: crate::launcher::scan_versions(&dir)
            .into_iter()
            .map(|entry| entry.id)
            .collect(),
        mods: count("mod"),
        resourcepacks: count("resourcepack"),
        shaderpacks: count("shader"),
        packs: snapshot.packs.len(),
    })
}

#[tauri::command]
pub fn list_instance_content(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<ContentSnapshot> {
    let config = state.config();
    let (_, dir) = instance_dir_for(&app, &state, &config, &instance_id)?;
    let mut manifest = ContentManifest::load(&dir)?;
    instances::snapshot(&dir, &mut manifest)
}

#[tauri::command]
pub async fn search_modrinth(
    state: State<'_, AppState>,
    query: String,
    kind: String,
    loader: Option<String>,
    game_version: Option<String>,
    offset: Option<u32>,
) -> Result<modrinth::SearchResults> {
    if !matches!(kind.as_str(), "mod" | "resourcepack" | "shader" | "modpack") {
        return Err(LauncherError::Invalid(format!(
            "Unbekannter Inhaltstyp: {kind}"
        )));
    }
    modrinth::search(
        &state.http,
        &query,
        &kind,
        loader.as_deref(),
        game_version.as_deref(),
        offset.unwrap_or(0),
    )
    .await
}

#[tauri::command]
pub async fn install_modrinth_content(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
    project_id: String,
    kind: String,
) -> Result<ContentSnapshot> {
    let config = state.config();
    let (instance, dir) = instance_dir_for(&app, &state, &config, &instance_id)?;
    instances::ensure_layout(&dir)?;

    if kind == "mod" && instance.mod_profile == "vanilla" {
        return Err(LauncherError::Invalid(
            "Vanilla kann keine Mods laden. Stelle die Instanz auf Fabric oder Forge."
                .into(),
        ));
    }

    let installed = modrinth::install_content(
        &state.http,
        &dir,
        &project_id,
        &kind,
        &instance.mod_profile,
        &instance.version,
    )
    .await?;

    let mut manifest = ContentManifest::load(&dir)?;
    instances::upsert_entry(
        &dir,
        &mut manifest,
        ContentEntry {
            path: installed.path,
            kind: installed.kind,
            project_id: Some(installed.project_id),
            title: installed.title,
            icon_url: installed.icon_url,
            version_number: Some(installed.version_number),
            size: installed.size,
            enabled: true,
        },
    )?;

    instances::snapshot(&dir, &mut manifest)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModpackResult {
    pub config: LauncherConfig,
    pub snapshot: ContentSnapshot,
    pub pack: InstalledPack,
}

#[tauri::command]
pub async fn install_modrinth_modpack(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
    project_id: String,
) -> Result<ModpackResult> {
    let config = state.config();
    let (instance, dir) = instance_dir_for(&app, &state, &config, &instance_id)?;
    instances::ensure_layout(&dir)?;

    let outcome =
        modrinth::install_modpack(&state.http, &dir, &project_id, &instance.version).await?;

    let pack = InstalledPack {
        project_id,
        title: outcome.title.clone(),
        icon_url: outcome.icon_url.clone(),
        version_number: outcome.version_number.clone(),
        installed_at: chrono::Utc::now().to_rfc3339(),
        loader: outcome.loader.clone(),
        game_version: outcome.game_version.clone(),
        files: outcome.files.clone(),
    };

    let entries: Vec<ContentEntry> = outcome
        .entries
        .into_iter()
        .map(|entry| ContentEntry {
            path: entry.path,
            kind: entry.kind,
            project_id: None,
            title: entry.title,
            icon_url: None,
            version_number: None,
            size: entry.size,
            enabled: true,
        })
        .collect();

    let mut manifest = ContentManifest::load(&dir)?;
    instances::record_pack(&dir, &mut manifest, pack.clone(), entries)?;
    let snapshot = instances::snapshot(&dir, &mut manifest)?;

    // The pack defines its own Minecraft version and loader; adopt them.
    let next_version = outcome.game_version.clone();
    let next_loader = outcome.loader.clone();
    if next_version.is_some() || next_loader.is_some() {
        state.update_config(|config| {
            if let Some(instance) = config
                .instances
                .iter_mut()
                .find(|instance| instance.id == instance_id)
            {
                if let Some(version) = next_version.as_ref() {
                    instance.version = version.clone();
                }
                if let Some(loader) = next_loader.as_ref() {
                    instance.mod_profile = loader.clone();
                }
            }
        })?;
    }

    Ok(ModpackResult {
        config: state.config(),
        snapshot,
        pack,
    })
}

#[tauri::command]
pub fn remove_instance_content(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
    kind: String,
    path: String,
) -> Result<ContentSnapshot> {
    let config = state.config();
    let (_, dir) = instance_dir_for(&app, &state, &config, &instance_id)?;
    let mut manifest = ContentManifest::load(&dir)?;
    instances::remove_content(&dir, &mut manifest, &kind, &path)?;
    instances::snapshot(&dir, &mut manifest)
}

#[tauri::command]
pub fn remove_instance_modpack(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
    project_id: String,
) -> Result<ContentSnapshot> {
    let config = state.config();
    let (_, dir) = instance_dir_for(&app, &state, &config, &instance_id)?;
    let mut manifest = ContentManifest::load(&dir)?;
    instances::remove_pack(&dir, &mut manifest, &project_id)?;
    instances::snapshot(&dir, &mut manifest)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportOutcome {
    pub imported: usize,
    pub skipped: Vec<String>,
    pub snapshot: ContentSnapshot,
}

/// Imports files dropped onto the instance window (mods, packs, shaders).
#[tauri::command]
pub fn import_instance_files(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
    paths: Vec<String>,
    kind: Option<String>,
) -> Result<ImportOutcome> {
    let config = state.config();
    let (_, dir) = instance_dir_for(&app, &state, &config, &instance_id)?;
    instances::ensure_layout(&dir)?;
    let mut manifest = ContentManifest::load(&dir)?;
    let (imported, skipped) =
        instances::import_files(&dir, &mut manifest, kind.as_deref(), &paths)?;
    let snapshot = instances::snapshot(&dir, &mut manifest)?;
    Ok(ImportOutcome {
        imported,
        skipped,
        snapshot,
    })
}

#[tauri::command]
pub fn open_instance_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<String> {
    let config = state.config();
    let (_, dir) = instance_dir_for(&app, &state, &config, &instance_id)?;
    instances::ensure_layout(&dir)?;
    app.opener()
        .open_path(dir.to_string_lossy().to_string(), None::<&str>)
        .map_err(|err| {
            LauncherError::Message(format!("Ordner konnte nicht geöffnet werden: {err}"))
        })?;
    Ok(dir.to_string_lossy().to_string())
}

/// Selects one installed content file in the system file explorer, so you can
/// see where it lives (works for enabled and `.disabled` files alike).
#[tauri::command]
pub fn reveal_instance_content(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
    path: String,
) -> Result<String> {
    let config = state.config();
    let (_, dir) = instance_dir_for(&app, &state, &config, &instance_id)?;
    let relative = instances::safe_relative(&path)
        .ok_or_else(|| LauncherError::Invalid("Ungültiger Dateipfad.".into()))?;
    let target = dir.join(relative);
    app.opener().reveal_item_in_dir(&target).map_err(|err| {
        LauncherError::Message(format!(
            "Datei konnte nicht im Explorer geöffnet werden: {err}"
        ))
    })?;
    Ok(target.to_string_lossy().to_string())
}

/// Switches one installed file off/on by renaming it; nothing is deleted.
#[tauri::command]
pub fn toggle_instance_content(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
    kind: String,
    path: String,
    enabled: bool,
) -> Result<ContentSnapshot> {
    let config = state.config();
    let (_, dir) = instance_dir_for(&app, &state, &config, &instance_id)?;
    let mut manifest = ContentManifest::load(&dir)?;
    instances::set_enabled(&dir, &mut manifest, &kind, &path, enabled)?;
    instances::snapshot(&dir, &mut manifest)
}

/// File versions of a Modrinth project that fit the instance.
#[tauri::command]
pub async fn list_modrinth_versions(
    state: State<'_, AppState>,
    project_id: String,
    kind: String,
    loader: Option<String>,
    game_version: Option<String>,
) -> Result<Vec<modrinth::VersionOption>> {
    modrinth::versions(
        &state.http,
        &project_id,
        &kind,
        loader.as_deref(),
        game_version.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn install_modrinth_version(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
    project_id: String,
    version_id: String,
    kind: String,
) -> Result<ContentSnapshot> {
    let config = state.config();
    let (instance, dir) = instance_dir_for(&app, &state, &config, &instance_id)?;
    instances::ensure_layout(&dir)?;
    if kind == "mod" && instance.mod_profile == "vanilla" {
        return Err(LauncherError::Invalid(
            "Vanilla kann keine Mods laden. Stelle die Instanz auf Fabric oder Forge."
                .into(),
        ));
    }

    let installed = modrinth::install_version(&state.http, &dir, &project_id, &version_id, &kind).await?;
    let mut manifest = ContentManifest::load(&dir)?;
    forget_previous(&dir, &mut manifest, &installed.project_id, &kind, &installed.path);
    instances::upsert_entry(
        &dir,
        &mut manifest,
        ContentEntry {
            path: installed.path,
            kind: installed.kind,
            project_id: Some(installed.project_id),
            title: installed.title,
            icon_url: installed.icon_url,
            version_number: Some(installed.version_number),
            size: installed.size,
            enabled: true,
        },
    )?;
    instances::snapshot(&dir, &mut manifest)
}

/// CurseForge search; uses the user's API key or the public mirror.
#[tauri::command]
pub async fn search_curseforge(
    state: State<'_, AppState>,
    query: String,
    kind: String,
    loader: Option<String>,
    game_version: Option<String>,
    offset: Option<u32>,
) -> Result<modrinth::SearchResults> {
    let config = state.config();
    curseforge::search(
        &state.http,
        config.integrations.curseforge_api_key.as_deref(),
        &query,
        &kind,
        loader.as_deref(),
        game_version.as_deref(),
        offset.unwrap_or(0),
    )
    .await
}

#[tauri::command]
pub async fn list_curseforge_files(
    state: State<'_, AppState>,
    project_id: String,
    kind: String,
    loader: Option<String>,
    game_version: Option<String>,
) -> Result<Vec<curseforge::CurseFile>> {
    let config = state.config();
    curseforge::files(
        &state.http,
        config.integrations.curseforge_api_key.as_deref(),
        &project_id,
        &kind,
        loader.as_deref(),
        game_version.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn install_curseforge_content(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: String,
    project_id: String,
    file_id: Option<u64>,
    kind: String,
) -> Result<ContentSnapshot> {
    let config = state.config();
    let (instance, dir) = instance_dir_for(&app, &state, &config, &instance_id)?;
    instances::ensure_layout(&dir)?;
    if kind == "mod" && instance.mod_profile == "vanilla" {
        return Err(LauncherError::Invalid(
            "Vanilla kann keine Mods laden. Stelle die Instanz auf Fabric oder Forge."
                .into(),
        ));
    }

    let installed = curseforge::install(
        &state.http,
        config.integrations.curseforge_api_key.as_deref(),
        &dir,
        &project_id,
        file_id,
        &kind,
        Some(instance.mod_profile.as_str()),
        Some(instance.version.as_str()),
    )
    .await?;

    let mut manifest = ContentManifest::load(&dir)?;
    forget_previous(&dir, &mut manifest, &installed.project_id, &kind, &installed.path);
    instances::upsert_entry(
        &dir,
        &mut manifest,
        ContentEntry {
            path: installed.path,
            kind: installed.kind,
            project_id: Some(installed.project_id),
            title: installed.title,
            icon_url: installed.icon_url,
            version_number: Some(installed.version_number),
            size: installed.size,
            enabled: true,
        },
    )?;
    instances::snapshot(&dir, &mut manifest)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FabricLoaderVersion {
    pub version: String,
    pub stable: bool,
}

/// Loader versions Fabric offers for one Minecraft version.
#[tauri::command]
pub async fn list_fabric_loaders(
    state: State<'_, AppState>,
    game_version: String,
) -> Result<Vec<FabricLoaderVersion>> {
    let response = state
        .http
        .get(format!(
            "https://meta.fabricmc.net/v2/versions/loader/{game_version}"
        ))
        .header("User-Agent", "OctoClientLauncher/0.6.2")
        .send()
        .await?;
    if !response.status().is_success() {
        return Err(LauncherError::Message(format!(
            "Fabric-Loader konnten nicht geladen werden (HTTP {}).",
            response.status().as_u16()
        )));
    }
    let raw: Vec<serde_json::Value> = response.json().await?;
    Ok(raw
        .into_iter()
        .filter_map(|entry| {
            let version = entry.pointer("/loader/version")?.as_str()?.to_string();
            let stable = entry
                .pointer("/loader/stable")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false);
            Some(FabricLoaderVersion { version, stable })
        })
        .collect())
}

/// Drops the previous files of the same project after a version switch.
fn forget_previous(
    dir: &std::path::Path,
    manifest: &mut ContentManifest,
    project_id: &str,
    kind: &str,
    keep: &str,
) {
    let stale: Vec<String> = manifest
        .entries
        .iter()
        .filter(|entry| {
            entry.project_id.as_deref() == Some(project_id)
                && entry.kind == kind
                && entry.path != keep
        })
        .map(|entry| entry.path.clone())
        .collect();
    for path in stale {
        if let Some(relative) = instances::safe_relative(&path) {
            let target = dir.join(relative);
            if target.is_file() {
                let _ = std::fs::remove_file(&target);
            }
        }
        manifest.entries.retain(|entry| entry.path != path);
    }
}

