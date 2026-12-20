//! Modpack export and import.
//!
//! Export writes the Modrinth `.mrpack` format (a ZIP with
//! `modrinth.index.json` plus `overrides/`), which Prism, MultiMC, ATLauncher,
//! GDLauncher, Modrinth and NoRisk can read. Import additionally accepts
//! CurseForge packages (`.zip` with `manifest.json`) and the launcher's older
//! `.octopack`/`.noriskpack` archives by extracting their content folders.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::config::{Instance, LauncherConfig};
use crate::curseforge;
use crate::error::{LauncherError, Result};
use crate::instances::{self, ContentManifest, ContentSnapshot};
use crate::state::AppState;

use super::instance_dir_for;

/// Top-level entries an export can contain. Only these may be requested, so a
/// malformed request can never read files outside the instance.
/// Pack icon written into every export: launchers that read `icon.png` from the
/// archive show the OctoClient logo instead of a blank tile.
const PACK_ICON: &[u8] = include_bytes!("../../icons/128x128.png");

const PACK_CONTENT: &[(&str, &str)] = &[
    ("mods", "Mods"),
    ("config", "Konfiguration"),
    ("resourcepacks", "Resource Packs"),
    ("shaderpacks", "Shader"),
    ("options.txt", "options.txt (Steuerung, Grafik)"),
    ("servers.dat", "servers.dat (Serverliste)"),
];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackImportOutcome {
    pub imported: usize,
    pub skipped: Vec<String>,
    pub snapshot: ContentSnapshot,
    pub instance_id: String,
    pub instance_name: String,
    pub config: LauncherConfig,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackExportOption {
    pub path: String,
    pub label: String,
    pub files: usize,
    pub bytes: u64,
    pub available: bool,
}

fn entry_stats(root: &Path, relative: &str) -> (bool, usize, u64) {
    let target = root.join(relative);
    if target.is_file() {
        let size = std::fs::metadata(&target).map(|meta| meta.len()).unwrap_or(0);
        return (true, 1, size);
    }
    if !target.is_dir() {
        return (false, 0, 0);
    }
    let mut files = 0usize;
    let mut bytes = 0u64;
    let mut stack = vec![target];
    while let Some(folder) = stack.pop() {
        let Ok(read) = std::fs::read_dir(&folder) else {
            continue;
        };
        for entry in read.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if path.is_file() {
                files += 1;
                bytes += entry.metadata().map(|meta| meta.len()).unwrap_or(0);
            }
        }
    }
    (true, files, bytes)
}

/// Available entries of an instance plus their size, for the export picker.
#[tauri::command]
pub fn pack_export_options(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: Option<String>,
) -> Result<Vec<PackExportOption>> {
    let config = state.config();
    let id = instance_id.unwrap_or_else(|| config.active_instance_id.clone());
    let (_, dir) = instance_dir_for(&app, &state, &config, &id)?;
    Ok(PACK_CONTENT
        .iter()
        .map(|(path, label)| {
            let (available, files, bytes) = entry_stats(&dir, path);
            PackExportOption {
                path: (*path).to_string(),
                label: (*label).to_string(),
                files,
                bytes,
                available,
            }
        })
        .collect())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackExport {
    pub path: String,
    pub entries: usize,
}

/// Keeps only known top-level entries in a portable relative form.
fn sanitize_selection(value: &str) -> Option<String> {
    let normalized = value.trim().replace('\\', "/");
    let normalized = normalized.trim_matches('/');
    PACK_CONTENT
        .iter()
        .find(|(path, _)| *path == normalized)
        .map(|(path, _)| (*path).to_string())
}

fn safe_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' || character == '_' {
                character
            } else {
                '-'
            }
        })
        .collect();
    let cleaned = cleaned.trim_matches('-').to_string();
    if cleaned.is_empty() {
        "OctoClient-Pack".into()
    } else {
        cleaned
    }
}

/// Writes the given instance entries into a valid Modrinth `.mrpack`.
///
/// Local files are stored under `overrides/` because they may not be available
/// for download. `files` therefore stays empty, which the format allows.
#[tauri::command]
pub async fn export_instance_pack(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: Option<String>,
    paths: Option<Vec<String>>,
) -> Result<PackExport> {
    let config = state.config();
    let id = instance_id.unwrap_or_else(|| config.active_instance_id.clone());
    let (instance, dir) = instance_dir_for(&app, &state, &config, &id)?;

    let selection: Vec<String> = match paths {
        Some(list) => list.iter().filter_map(|entry| sanitize_selection(entry)).collect(),
        None => PACK_CONTENT.iter().map(|(path, _)| (*path).to_string()).collect(),
    };
    if selection.is_empty() {
        return Err(LauncherError::Invalid(
            "Wähle mindestens einen Ordner oder eine Datei für den Export.".into(),
        ));
    }

    // A missing loader version makes the pack incomplete for other launchers,
    // so ask Fabric for the current one when the instance does not pin it.
    let mut fabric_version = instance.loader_version.clone();
    if instance.mod_profile == "fabric" && fabric_version.is_none() {
        fabric_version = fetch_latest_fabric(&state.http, &instance.version).await;
    }

    let export_dir = state.paths.data_dir.join("exports");
    std::fs::create_dir_all(&export_dir)?;
    let stamp = chrono::Local::now();
    let file_path = export_dir.join(format!(
        "{}-{}.mrpack",
        safe_file_name(&instance.name),
        stamp.format("%Y%m%d-%H%M%S")
    ));

    let file = std::fs::File::create(&file_path)?;
    let mut zip = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);

    let mut dependencies = serde_json::Map::new();
    dependencies.insert(
        "minecraft".to_string(),
        serde_json::Value::String(instance.version.clone()),
    );
    match instance.mod_profile.as_str() {
        "fabric" => {
            if let Some(version) = fabric_version {
                dependencies.insert("fabric-loader".into(), serde_json::Value::String(version));
            }
        }
        // Forge/NeoForge versions are not tracked per instance; leaving the
        // key out keeps the manifest valid instead of writing a wrong one.
        _ => {}
    }

    let index = serde_json::json!({
        "formatVersion": 1,
        "game": "minecraft",
        "versionId": format!("{}-{}", instance.version, stamp.format("%Y%m%d%H%M%S")),
        "name": instance.name,
        "summary": format!(
            "OctoClient-Export · Minecraft {} · {}",
            instance.version, instance.mod_profile
        ),
        "files": [],
        "dependencies": dependencies,
    });
    zip.start_file("modrinth.index.json", options)?;
    zip.write_all(serde_json::to_string_pretty(&index)?.as_bytes())?;
    zip.start_file("icon.png", options)?;
    zip.write_all(PACK_ICON)?;

    let mut entries = 0usize;
    let mut total = 0u64;
    for relative in &selection {
        let source = dir.join(relative);
        if source.is_dir() {
            add_folder(&mut zip, &source, relative, options, &mut entries, &mut total)?;
        } else if source.is_file() {
            add_file(&mut zip, &source, relative, options, &mut entries, &mut total)?;
        }
    }
    zip.finish()?;

    Ok(PackExport {
        path: file_path.to_string_lossy().to_string(),
        entries,
    })
}

async fn fetch_latest_fabric(http: &reqwest::Client, game_version: &str) -> Option<String> {
    let response = http
        .get(format!(
            "https://meta.fabricmc.net/v2/versions/loader/{game_version}"
        ))
        .header("User-Agent", "OctoClientLauncher")
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let value: serde_json::Value = response.json().await.ok()?;
    value
        .get(0)?
        .pointer("/loader/version")?
        .as_str()
        .map(str::to_string)
}

const MAX_PACK_BYTES: u64 = 300 * 1024 * 1024;
/// Import limit for packs on disk (read streaming, so RAM is not the limit).
const MAX_IMPORT_BYTES: u64 = 4 * 1024 * 1024 * 1024;

fn add_file(
    zip: &mut zip::ZipWriter<std::fs::File>,
    source: &Path,
    relative: &str,
    options: zip::write::SimpleFileOptions,
    entries: &mut usize,
    total: &mut u64,
) -> Result<()> {
    let size = std::fs::metadata(source)?.len();
    if *total + size > MAX_PACK_BYTES {
        return Ok(());
    }
    *total += size;
    zip.start_file(format!("overrides/{relative}"), options)?;
    zip.write_all(&std::fs::read(source)?)?;
    *entries += 1;
    Ok(())
}

fn add_folder(
    zip: &mut zip::ZipWriter<std::fs::File>,
    root: &Path,
    prefix: &str,
    options: zip::write::SimpleFileOptions,
    entries: &mut usize,
    total: &mut u64,
) -> Result<()> {
    for entry in std::fs::read_dir(root)? {
        let entry = entry?;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let relative = format!("{prefix}/{name}");
        if path.is_dir() {
            add_folder(zip, &path, &relative, options, entries, total)?;
        } else if path.is_file() {
            add_file(zip, &path, &relative, options, entries, total)?;
        }
    }
    Ok(())
}

/// Selects an exported pack in the system file manager.
#[tauri::command]
pub fn reveal_export_file(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<String> {
    let exports = state.paths.data_dir.join("exports");
    std::fs::create_dir_all(&exports)?;
    let candidate = std::fs::canonicalize(&path)
        .map_err(|_| LauncherError::Invalid("Die Exportdatei wurde nicht gefunden.".into()))?;
    let root = std::fs::canonicalize(&exports)?;
    if !candidate.starts_with(&root) {
        return Err(LauncherError::Invalid(
            "Nur Exporte aus dem Export-Ordner lassen sich öffnen.".into(),
        ));
    }
    app.opener().reveal_item_in_dir(&candidate).map_err(|err| {
        LauncherError::Message(format!("Ordner konnte nicht geöffnet werden: {err}"))
    })?;
    Ok(candidate.to_string_lossy().to_string())
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

#[derive(Debug, Default, Deserialize)]
struct MrpackIndex {
    #[serde(rename = "formatVersion", default)]
    format_version: u32,
    #[serde(default)]
    name: String,
    #[serde(default)]
    files: Vec<MrpackFile>,
    #[serde(default)]
    dependencies: HashMap<String, String>,
}

#[derive(Debug, Default, Deserialize)]
struct MrpackFile {
    #[serde(default)]
    path: String,
    #[serde(default)]
    downloads: Vec<String>,
    #[serde(default)]
    hashes: HashMap<String, String>,
    #[serde(default)]
    env: Option<MrpackEnv>,
    #[serde(rename = "fileSize", default)]
    file_size: u64,
}

#[derive(Debug, Default, Deserialize)]
struct MrpackEnv {
    #[serde(default)]
    client: Option<String>,
}

#[derive(Debug, Default, Clone, Deserialize)]
struct CurseManifest {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    overrides: Option<String>,
    #[serde(default)]
    minecraft: Option<CurseMinecraft>,
    #[serde(default)]
    files: Vec<CurseFileRef>,
}

/// One `files[]` entry of a CurseForge `manifest.json`.
#[derive(Debug, Default, Clone, Deserialize)]
struct CurseFileRef {
    #[serde(rename = "projectID", default)]
    project_id: u64,
    #[serde(rename = "fileID", default)]
    file_id: u64,
}

#[derive(Debug, Default, Clone, Deserialize)]
struct CurseMinecraft {
    #[serde(default)]
    version: Option<String>,
    #[serde(rename = "modLoaders", default)]
    mod_loaders: Vec<CurseLoader>,
}

#[derive(Debug, Default, Clone, Deserialize)]
struct CurseLoader {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    primary: bool,
}

const CONTENT_ROOTS: &[&str] = &[
    "mods/",
    "config/",
    "defaultconfigs/",
    "resourcepacks/",
    "shaderpacks/",
    "saves/",
    "kubejs/",
    "scripts/",
    "server-resource-packs/",
];

const METADATA_FILES: &[&str] = &[
    "modrinth.index.json",
    "manifest.json",
    "noriskpack.json",
    "modpack.json",
    "octoclient-pack.json",
];

fn is_metadata(name: &str) -> bool {
    let trimmed = name.trim_start_matches("./");
    !trimmed.contains('/')
        && METADATA_FILES
            .iter()
            .any(|file| trimmed.eq_ignore_ascii_case(file))
}

/// Resolves an archive path to an instance-relative path.
///
/// Works for `overrides/…`, CurseForge override folders and plain packs that
/// keep `mods/…` at the root or inside one wrapper folder.
fn content_relative(name: &str, override_prefixes: &[String]) -> Option<String> {
    let normalized = name.replace('\\', "/").trim_start_matches("./").to_string();
    if normalized.is_empty() || normalized.ends_with('/') && normalized.len() <= 1 {
        return None;
    }
    for prefix in override_prefixes {
        if let Some(rest) = normalized.strip_prefix(prefix.as_str()) {
            if !rest.is_empty() {
                return instances::safe_relative(rest)
                    .map(|path| path.to_string_lossy().replace('\\', "/"));
            }
        }
    }
    if CONTENT_ROOTS.iter().any(|root| normalized.starts_with(root))
        || normalized == "options.txt"
        || normalized == "servers.dat"
    {
        return instances::safe_relative(&normalized)
            .map(|path| path.to_string_lossy().replace('\\', "/"));
    }
    // One wrapper folder, e.g. "My Pack/mods/foo.jar".
    let (first, rest) = normalized.split_once('/')?;
    if first.is_empty() || rest.is_empty() {
        return None;
    }
    if CONTENT_ROOTS.iter().any(|root| rest.starts_with(root))
        || rest == "options.txt"
        || rest == "servers.dat"
    {
        return instances::safe_relative(rest)
            .map(|path| path.to_string_lossy().replace('\\', "/"));
    }
    None
}

fn read_zip_text<R: Read + std::io::Seek>(
    archive: &mut zip::ZipArchive<R>,
    index: usize,
) -> Option<String> {
    let mut entry = archive.by_index(index).ok()?;
    let mut text = String::new();
    entry.read_to_string(&mut text).ok()?;
    Some(text)
}

fn sha1_hex(bytes: &[u8]) -> String {
    use sha1::{Digest, Sha1};
    let mut hasher = Sha1::new();
    hasher.update(bytes);
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// Reads a modpack from disk. Large packs must not travel through the webview:
/// a 500 MB pack became ~700 MB of base64 strings and exhausted the renderer.
#[tauri::command]
pub async fn import_pack_path(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<PackImportOutcome> {
    let file_path = std::path::PathBuf::from(&path);
    let meta = std::fs::metadata(&file_path)
        .map_err(|_| LauncherError::Invalid("Die Paketdatei wurde nicht gefunden.".into()))?;
    if !meta.is_file() {
        return Err(LauncherError::Invalid("Das ist keine Datei.".into()));
    }
    if meta.len() > MAX_IMPORT_BYTES {
        return Err(LauncherError::Invalid(format!(
            "Das Pack ist zu groß ({} GB, erlaubt sind {} GB).",
            meta.len() / 1_073_741_824,
            MAX_IMPORT_BYTES / 1_073_741_824
        )));
    }
    let name = file_path
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "pack".into());
    let file = std::fs::File::open(&file_path)?;
    let archive = zip::ZipArchive::new(file).map_err(|_| invalid_archive(&name))?;
    import_pack_archive(app, state, name, archive).await
}

/// Imports a pack that already sits in the webview as base64 (small files).
#[tauri::command]
pub async fn import_pack_file(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    data: String,
) -> Result<PackImportOutcome> {
    use base64::Engine as _;

    let payload = data.split_once(',').map(|(_, body)| body).unwrap_or(&data);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(payload)
        .map_err(|_| LauncherError::Invalid("Die Paketdatei konnte nicht gelesen werden.".into()))?;
    let archive =
        zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|_| invalid_archive(&name))?;
    import_pack_archive(app, state, name, archive).await
}

fn invalid_archive(name: &str) -> LauncherError {
    LauncherError::Invalid(format!(
        "„{name}“ ist kein gültiges Pack-Archiv. Unterstützt werden .mrpack (Modrinth, Prism, ATLauncher), CurseForge-.zip, .noriskpack und .octopack."
    ))
}

/// Imports a pack into a **new** instance named after it, so the import shows up
/// in the instance list immediately. Modrinth entries and CurseForge file ids
/// are downloaded; bundled files come from the format's override folder.
async fn import_pack_archive<R: Read + std::io::Seek>(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    mut archive: zip::ZipArchive<R>,
) -> Result<PackImportOutcome> {
    let names: Vec<String> = (0..archive.len())
        .filter_map(|index| archive.by_index(index).ok().map(|entry| entry.name().to_string()))
        .collect();

    let mut skipped: Vec<String> = Vec::new();
    let mut detected_name: Option<String> = None;
    let mut detected_version: Option<String> = None;
    let mut detected_loader: Option<String> = None;
    let mut detected_loader_version: Option<String> = None;
    let mut override_prefixes: Vec<String> = Vec::new();
    let mut mrpack: Option<MrpackIndex> = None;
    let mut curse_manifest: Option<CurseManifest> = None;

    // --- Modrinth manifest -------------------------------------------------
    let mrpack_pos = names
        .iter()
        .enumerate()
        .filter(|(_, entry)| entry.ends_with("modrinth.index.json"))
        .min_by_key(|(_, entry)| entry.matches('/').count())
        .map(|(index, _)| index);

    if let Some(index) = mrpack_pos {
        override_prefixes.push("overrides/".into());
        override_prefixes.push("client-overrides/".into());
        let raw = read_zip_text(&mut archive, index).ok_or_else(|| {
            LauncherError::Invalid("Die modrinth.index.json im Paket ist beschädigt.".into())
        })?;
        let manifest: MrpackIndex = serde_json::from_str(&raw).map_err(|_| {
            LauncherError::Invalid("Die modrinth.index.json im Paket ist beschädigt.".into())
        })?;
        if manifest.format_version > 1 {
            skipped.push(format!("formatVersion {}", manifest.format_version));
        }
        if !manifest.name.trim().is_empty() {
            detected_name = Some(manifest.name.trim().to_string());
        }
        if let Some(version) = manifest.dependencies.get("minecraft") {
            detected_version = Some(version.clone());
        }
        if let Some(version) = manifest.dependencies.get("fabric-loader") {
            detected_loader = Some("fabric".into());
            detected_loader_version = Some(version.clone());
        } else if manifest.dependencies.contains_key("forge") {
            detected_loader = Some("forge".into());
        } else if manifest.dependencies.contains_key("neoforge") {
            // NeoForge packs run on the Forge profile of this launcher.
            detected_loader = Some("forge".into());
        } else if manifest.dependencies.contains_key("quilt-loader") {
            detected_loader = Some("fabric".into());
        }
        mrpack = Some(manifest);
    }

    // --- CurseForge manifest ----------------------------------------------
    if mrpack.is_none() {
        let curse_pos = names
            .iter()
            .enumerate()
            .filter(|(_, entry)| entry == &"manifest.json" || entry.ends_with("/manifest.json"))
            .min_by_key(|(_, entry)| entry.matches('/').count())
            .map(|(index, _)| index);
        if let Some(index) = curse_pos {
            if let Some(raw) = read_zip_text(&mut archive, index) {
                if let Ok(manifest) = serde_json::from_str::<CurseManifest>(&raw) {
                    curse_manifest = Some(manifest.clone());
                    let folder = manifest
                        .overrides
                        .as_deref()
                        .map(str::trim)
                        .filter(|value| !value.is_empty())
                        .unwrap_or("overrides");
                    override_prefixes.push(format!("{}/", folder.trim_end_matches('/')));
                    if let Some(pack_name) = manifest
                        .name
                        .as_deref()
                        .map(str::trim)
                        .filter(|value| !value.is_empty())
                    {
                        detected_name = Some(pack_name.to_string());
                    }
                    if let Some(minecraft) = manifest.minecraft.clone() {
                        if let Some(version) = minecraft.version.filter(|value| !value.is_empty()) {
                            detected_version = Some(version);
                        }
                        if let Some(loader) = minecraft
                            .mod_loaders
                            .iter()
                            .find(|loader| loader.primary)
                            .or_else(|| minecraft.mod_loaders.first())
                        {
                            if let Some(id) = loader.id.as_deref() {
                                // "fabric-0.16.9", "forge-47.2.0"
                                let (kind, version) = id.split_once('-').unwrap_or((id, ""));
                                let kind = kind.to_ascii_lowercase();
                                if matches!(kind.as_str(), "fabric" | "forge" | "neoforge" | "quilt") {
                                    detected_loader = Some(
                                        if kind == "quilt" { "fabric" } else if kind == "neoforge" { "forge" } else { kind.as_str() }
                                            .to_string(),
                                    );
                                    if !version.is_empty() {
                                        detected_loader_version = Some(version.to_string());
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // --- The import becomes its own instance -------------------------------
    let current = state.config();
    let fallback = current
        .instances
        .iter()
        .find(|instance| instance.id == current.active_instance_id)
        .cloned()
        .unwrap_or_default();
    let title = detected_name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| pack_title(&name));
    let instance = Instance {
        id: new_instance_id(&current),
        name: unique_instance_name(&current, &title),
        version: detected_version
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| fallback.version.clone()),
        mod_profile: detected_loader
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| fallback.mod_profile.clone()),
        loader_version: detected_loader_version,
        favorite: true,
        directory: None,
    };

    let mut next = current.clone();
    next.instances.push(instance.clone());
    next.active_instance_id = instance.id.clone();
    let (_, dir) = instance_dir_for(&app, &state, &next, &instance.id)?;
    instances::ensure_layout(&dir)?;

    let mut imported = 0usize;

    // --- Modrinth files ----------------------------------------------------
    if let Some(manifest) = &mrpack {
        for file in &manifest.files {
            if file
                .env
                .as_ref()
                .and_then(|env| env.client.as_deref())
                == Some("unsupported")
            {
                skipped.push(file.path.clone());
                continue;
            }
            let Some(relative) = instances::safe_relative(&file.path) else {
                skipped.push(file.path.clone());
                continue;
            };
            let Some(url) = file.downloads.first() else {
                skipped.push(file.path.clone());
                continue;
            };
            let target = dir.join(&relative);
            match download_checked(&state.http, url, &file.hashes, file.file_size).await {
                Some(content) => {
                    if let Some(parent) = target.parent() {
                        std::fs::create_dir_all(parent)?;
                    }
                    std::fs::write(&target, content)?;
                    imported += 1;
                }
                None => skipped.push(file.path.clone()),
            }
        }
    }

    // --- CurseForge files --------------------------------------------------
    if let Some(manifest) = &curse_manifest {
        let key = state.config().integrations.curseforge_api_key.clone();
        for entry in &manifest.files {
            if entry.project_id == 0 || entry.file_id == 0 {
                continue;
            }
            let project = entry.project_id.to_string();
            let Ok(file) =
                curseforge::file(&state.http, key.as_deref(), &project, entry.file_id).await
            else {
                skipped.push(format!(
                    "CurseForge {} / {}",
                    entry.project_id, entry.file_id
                ));
                continue;
            };
            let Some(url) = curseforge::download_url(&file) else {
                skipped.push(file.file_name.clone());
                continue;
            };
            let file_name = file
                .file_name
                .rsplit(['/', '\\'])
                .next()
                .unwrap_or(&file.file_name)
                .trim()
                .to_string();
            if file_name.is_empty() {
                skipped.push(format!("CurseForge {}", entry.file_id));
                continue;
            }
            match download_checked(&state.http, &url, &HashMap::new(), file.file_length).await {
                Some(content) => {
                    let target = dir.join("mods").join(&file_name);
                    if let Some(parent) = target.parent() {
                        std::fs::create_dir_all(parent)?;
                    }
                    std::fs::write(&target, content)?;
                    imported += 1;
                }
                None => skipped.push(file_name),
            }
        }
    }

    // --- Bundled files -----------------------------------------------------
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|_| LauncherError::Invalid("Das Paket ist beschädigt.".into()))?;
        let entry_name = entry.name().to_string();
        if entry_name.starts_with("server-overrides/") {
            continue;
        }
        if is_metadata(&entry_name) {
            continue;
        }
        if entry
            .unix_mode()
            .map(|mode| mode & 0o170000 == 0o120000)
            .unwrap_or(false)
        {
            continue;
        }
        let Some(relative) = content_relative(&entry_name, &override_prefixes) else {
            continue;
        };
        let target = dir.join(&relative);
        if entry.is_dir() {
            std::fs::create_dir_all(&target)?;
            continue;
        }
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut content = Vec::new();
        entry.read_to_end(&mut content)?;
        std::fs::write(&target, content)?;
        imported += 1;
    }

    if imported == 0 {
        let _ = std::fs::remove_dir_all(&dir);
        return Err(LauncherError::Invalid(format!(
            "In „{name}“ wurden keine Spieldateien gefunden (mods, config, resourcepacks …)."
        )));
    }

    // Persist the new instance only once content actually landed on disk.
    state.update_config(|config| {
        *config = next.clone();
    })?;

    let mut manifest = ContentManifest::load(&dir)?;
    let snapshot = instances::snapshot(&dir, &mut manifest)?;
    Ok(PackImportOutcome {
        imported,
        skipped,
        snapshot,
        instance_id: instance.id,
        instance_name: instance.name,
        config: state.config(),
    })
}

fn new_instance_id(config: &LauncherConfig) -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let candidate = format!("instance-{nanos:x}");
    if config.instances.iter().any(|entry| entry.id == candidate) {
        format!("{candidate}-b")
    } else {
        candidate
    }
}

/// Title from a file name: `My_Pack.mrpack` → `My Pack`.
fn pack_title(file_name: &str) -> String {
    let file = file_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(file_name)
        .trim();
    let stem = file.rsplit_once('.').map_or(file, |(stem, _)| stem);
    let cleaned = stem.replace('_', " ").trim().to_string();
    if cleaned.is_empty() {
        "Importiertes Pack".into()
    } else {
        cleaned
    }
}

fn unique_instance_name(config: &LauncherConfig, base: &str) -> String {
    let base = base.trim();
    let base = if base.is_empty() { "Importiertes Pack" } else { base };
    let taken: Vec<String> = config
        .instances
        .iter()
        .map(|instance| instance.name.to_lowercase())
        .collect();
    let mut candidate = base.to_string();
    let mut suffix = 2usize;
    while taken.contains(&candidate.to_lowercase()) {
        candidate = format!("{base} ({suffix})");
        suffix += 1;
    }
    candidate
}

/// Downloads one manifest file and verifies its SHA-1 when the pack ships it.
async fn download_checked(
    http: &reqwest::Client,
    url: &str,
    hashes: &HashMap<String, String>,
    expected_size: u64,
) -> Option<Vec<u8>> {
    let response = http
        .get(url)
        .header("User-Agent", "OctoClientLauncher")
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let bytes = response.bytes().await.ok()?.to_vec();
    if expected_size > 0 && bytes.len() as u64 != expected_size {
        return None;
    }
    if let Some(expected) = hashes.get("sha1").filter(|value| !value.is_empty()) {
        if !sha1_hex(&bytes).eq_ignore_ascii_case(expected) {
            return None;
        }
    }
    Some(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn derives_instance_titles_from_file_names() {
        assert_eq!(pack_title("My_Pack.zip"), "My Pack");
        assert_eq!(
            pack_title("Fabulously.Optimized-v15.mrpack"),
            "Fabulously.Optimized-v15"
        );
        assert_eq!(pack_title("  "), "Importiertes Pack");
    }

    #[test]
    fn selection_only_allows_known_entries() {
        assert_eq!(sanitize_selection("mods"), Some("mods".into()));
        assert_eq!(sanitize_selection(" mods/ "), Some("mods".into()));
        assert_eq!(sanitize_selection("options.txt"), Some("options.txt".into()));
        assert_eq!(sanitize_selection("../secret"), None);
        assert_eq!(sanitize_selection("saves"), None);
    }

    #[test]
    fn maps_override_and_plain_paths() {
        let prefixes = vec!["overrides/".to_string(), "client-overrides/".to_string()];
        assert_eq!(
            content_relative("overrides/mods/a.jar", &prefixes).as_deref(),
            Some("mods/a.jar")
        );
        assert_eq!(
            content_relative("client-overrides/config/x.toml", &prefixes).as_deref(),
            Some("config/x.toml")
        );
        assert_eq!(
            content_relative("mods/a.jar", &prefixes).as_deref(),
            Some("mods/a.jar")
        );
        assert_eq!(
            content_relative("MyPack/mods/a.jar", &prefixes).as_deref(),
            Some("mods/a.jar")
        );
        assert_eq!(
            content_relative("options.txt", &prefixes).as_deref(),
            Some("options.txt")
        );
    }

    #[test]
    fn refuses_traversal_and_metadata() {
        assert_eq!(content_relative("../evil.jar", &[]), None);
        assert_eq!(
            content_relative("overrides/../../evil.jar", &["overrides/".into()]),
            None
        );
        assert_eq!(content_relative("README.md", &[]), None);
        assert!(is_metadata("modrinth.index.json"));
        assert!(is_metadata("./manifest.json"));
        assert!(!is_metadata("mods/manifest.json"));
    }
}
