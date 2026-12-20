//! CurseForge API client.
//!
//! CurseForge needs an API key for its official endpoint. Instead of shipping
//! one, the launcher uses the public read-only mirror `api.curse.tools` unless
//! the user stores their own key in the settings. Both speak the same v1 API,
//! so every request below is written once and only the base URL/header differ.
//!
//! Project ids are prefixed with `curseforge:` in the content manifest so a mod
//! from Modrinth and a mod from CurseForge can never be confused.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::{LauncherError, Result};
use crate::modrinth::{InstalledContent, SearchHit, SearchResults};

const OFFICIAL_API: &str = "https://api.curseforge.com/v1";
const PUBLIC_PROXY: &str = "https://api.curse.tools/v1/cf";
const USER_AGENT: &str = "OctoClientLauncher/0.6.2 (OctoClient Launcher)";
const MINECRAFT_GAME_ID: u32 = 432;
pub const PROJECT_PREFIX: &str = "curseforge:";

/// One downloadable file of a CurseForge project.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CurseFile {
    pub id: u64,
    pub display_name: String,
    pub file_name: String,
    pub download_url: Option<String>,
    pub game_versions: Vec<String>,
    pub release_type: u32,
    pub file_date: String,
    pub file_length: u64,
}

#[derive(Deserialize, Default)]
struct Pagination {
    #[serde(default, rename = "totalCount")]
    total_count: u64,
}

#[derive(Deserialize)]
struct SearchResponse {
    #[serde(default)]
    data: Vec<ModEntry>,
    #[serde(default)]
    pagination: Pagination,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModEntry {
    id: u64,
    #[serde(default)]
    name: String,
    #[serde(default)]
    slug: String,
    #[serde(default)]
    summary: String,
    #[serde(default)]
    download_count: u64,
    #[serde(default)]
    logo: Option<ModLogo>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModLogo {
    #[serde(default)]
    thumbnail_url: String,
}

#[derive(Deserialize)]
struct FilesResponse {
    #[serde(default)]
    data: Vec<RawFile>,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct RawFile {
    id: u64,
    #[serde(default)]
    display_name: String,
    #[serde(default)]
    file_name: String,
    #[serde(default)]
    download_url: Option<String>,
    #[serde(default)]
    game_versions: Vec<String>,
    #[serde(default)]
    release_type: u32,
    #[serde(default)]
    file_date: String,
    #[serde(default)]
    file_length: u64,
}

#[derive(Deserialize)]
struct ModResponse {
    data: ModEntry,
}

impl From<RawFile> for CurseFile {
    fn from(file: RawFile) -> Self {
        Self {
            id: file.id,
            display_name: file.display_name,
            file_name: file.file_name,
            download_url: file.download_url,
            game_versions: file.game_versions,
            release_type: file.release_type,
            file_date: file.file_date,
            file_length: file.file_length,
        }
    }
}

struct Client<'a> {
    http: &'a reqwest::Client,
    api_key: Option<&'a str>,
}

impl Client<'_> {
    fn request(&self, path: &str) -> reqwest::RequestBuilder {
        let base = if self.api_key.is_some() {
            OFFICIAL_API
        } else {
            PUBLIC_PROXY
        };
        let request = self
            .http
            .get(format!("{base}{path}"))
            .header("User-Agent", USER_AGENT)
            .header("Accept", "application/json");
        match self.api_key {
            Some(key) => request.header("x-api-key", key),
            None => request,
        }
    }
}

/// `classId` of the Minecraft section on CurseForge.
fn class_id(kind: &str) -> Option<u32> {
    match kind {
        "mod" => Some(6),
        "resourcepack" => Some(12),
        "modpack" => Some(4471),
        "shader" => Some(6552),
        _ => None,
    }
}

fn loader_id(loader: &str) -> Option<u32> {
    match loader {
        "forge" => Some(1),
        "fabric" => Some(4),
        "quilt" => Some(5),
        "neoforge" => Some(6),
        _ => None,
    }
}

fn folder_for(kind: &str) -> Result<&'static str> {
    match kind {
        "mod" => Ok("mods"),
        "resourcepack" => Ok("resourcepacks"),
        "shader" => Ok("shaderpacks"),
        other => Err(LauncherError::Invalid(format!(
            "Unbekannter Inhaltstyp: {other}"
        ))),
    }
}

/// Strips the manifest prefix: `curseforge:123` → `123`.
pub fn project_id(raw: &str) -> &str {
    raw.strip_prefix(PROJECT_PREFIX).unwrap_or(raw)
}

pub async fn search(
    http: &reqwest::Client,
    api_key: Option<&str>,
    query: &str,
    kind: &str,
    loader: Option<&str>,
    game_version: Option<&str>,
    offset: u32,
) -> Result<SearchResults> {
    let class_id = class_id(kind).ok_or_else(|| {
        LauncherError::Invalid(format!("Unbekannter Inhaltstyp: {kind}"))
    })?;
    let client = Client { http, api_key };
    let mut request = client.request("/mods/search").query(&[
        ("gameId", MINECRAFT_GAME_ID.to_string()),
        ("classId", class_id.to_string()),
        ("index", offset.to_string()),
        ("pageSize", "20".to_string()),
        // Without an explicit sort the mirror returns unrelated projects.
        ("sortField", "2".to_string()),
        ("sortOrder", "desc".to_string()),
    ]);
    let trimmed = query.trim();
    if !trimmed.is_empty() {
        request = request.query(&[("searchFilter", trimmed.to_string())]);
    }
    if let Some(version) = game_version.filter(|value| !value.is_empty()) {
        request = request.query(&[("gameVersion", version.to_string())]);
    }
    if kind == "mod" {
        if let Some(id) = loader.and_then(loader_id) {
            request = request.query(&[("modLoaderType", id.to_string())]);
        }
    }

    let response = request.send().await?;
    let status = response.status();
    if !status.is_success() {
        return Err(LauncherError::Message(format!(
            "CurseForge-Suche fehlgeschlagen (HTTP {}). Ohne eigenen API-Key läuft sie über den öffentlichen Proxy – der kann gedrosselt sein.",
            status.as_u16()
        )));
    }
    let raw: SearchResponse = response.json().await?;
    Ok(SearchResults {
        total: raw.pagination.total_count,
        offset,
        hits: raw
            .data
            .into_iter()
            .map(|entry| SearchHit {
                project_id: format!("{PROJECT_PREFIX}{}", entry.id),
                slug: entry.slug,
                title: entry.name,
                description: entry.summary,
                icon_url: entry
                    .logo
                    .map(|logo| logo.thumbnail_url)
                    .filter(|url| !url.is_empty()),
                downloads: entry.download_count,
                project_type: kind.to_string(),
                categories: Vec::new(),
            })
            .collect(),
    })
}

/// Every file of a project that matches the instance, newest first.
pub async fn files(
    http: &reqwest::Client,
    api_key: Option<&str>,
    project: &str,
    kind: &str,
    loader: Option<&str>,
    game_version: Option<&str>,
) -> Result<Vec<CurseFile>> {
    let client = Client { http, api_key };
    let mut request = client
        .request(&format!("/mods/{}/files", project_id(project)))
        .query(&[("pageSize", "50".to_string())]);
    if let Some(version) = game_version.filter(|value| !value.is_empty()) {
        request = request.query(&[("gameVersion", version.to_string())]);
    }
    if kind == "mod" {
        if let Some(id) = loader.and_then(loader_id) {
            request = request.query(&[("modLoaderType", id.to_string())]);
        }
    }

    let response = request.send().await?;
    let status = response.status();
    if !status.is_success() {
        return Err(LauncherError::Message(format!(
            "CurseForge-Versionen konnten nicht geladen werden (HTTP {}).",
            status.as_u16()
        )));
    }
    let raw: FilesResponse = response.json().await?;
    Ok(raw.data.into_iter().map(CurseFile::from).collect())
}

#[derive(Deserialize)]
struct FileResponse {
    data: RawFile,
}

/// Resolves one specific file of a project; CurseForge modpacks reference
/// `projectID`/`fileID` pairs instead of download URLs.
pub async fn file(
    http: &reqwest::Client,
    api_key: Option<&str>,
    project: &str,
    file_id: u64,
) -> Result<CurseFile> {
    let client = Client { http, api_key };
    let response = client
        .request(&format!("/mods/{}/files/{file_id}", project_id(project)))
        .send()
        .await?;
    let status = response.status();
    if !status.is_success() {
        return Err(LauncherError::Message(format!(
            "CurseForge-Datei nicht gefunden (HTTP {}).",
            status.as_u16()
        )));
    }
    let raw: FileResponse = response.json().await?;
    Ok(CurseFile::from(raw.data))
}

/// Direct download URL, falling back to the CDN path when the API hides it.
pub fn download_url(file: &CurseFile) -> Option<String> {
    file.download_url
        .clone()
        .filter(|value| !value.is_empty())
        .or_else(|| cdn_fallback(file))
}

pub async fn install(
    http: &reqwest::Client,
    api_key: Option<&str>,
    instance_dir: &Path,
    project: &str,
    file_id: Option<u64>,
    kind: &str,
    loader: Option<&str>,
    game_version: Option<&str>,
) -> Result<InstalledContent> {
    let folder = folder_for(kind)?;
    let available = files(http, api_key, project, kind, loader, game_version).await?;
    let picked = match file_id {
        Some(id) => available.iter().find(|file| file.id == id).cloned(),
        None => available.first().cloned(),
    };
    let file = picked.ok_or_else(|| {
        LauncherError::Message(format!(
            "Keine passende CurseForge-Datei für Minecraft {} / {} gefunden.",
            game_version.unwrap_or("?"),
            loader.unwrap_or("?")
        ))
    })?;

    let url = file
        .download_url
        .clone()
        .filter(|value| !value.is_empty())
        .or_else(|| cdn_fallback(&file))
        .ok_or_else(|| {
            LauncherError::Message(
                "Der Autor erlaubt für diese Datei keinen direkten Download.".into(),
            )
        })?;

    let response = http
        .get(&url)
        .header("User-Agent", USER_AGENT)
        .send()
        .await?;
    if !response.status().is_success() {
        return Err(LauncherError::Message(format!(
            "CurseForge-Download fehlgeschlagen (HTTP {}).",
            response.status().as_u16()
        )));
    }
    let bytes = response.bytes().await?;
    let file_name = safe_file_name(&file.file_name)?;
    std::fs::create_dir_all(instance_dir.join(folder))?;
    std::fs::write(instance_dir.join(folder).join(&file_name), &bytes)?;

    let (title, icon_url) = match project_meta(http, api_key, project).await {
        Ok((title, icon)) => (title, icon),
        Err(_) => (file_name.clone(), None),
    };
    let version_number = if file.display_name.trim().is_empty() {
        file.file_name.clone()
    } else {
        file.display_name.clone()
    };

    Ok(InstalledContent {
        path: format!("{folder}/{file_name}"),
        kind: kind.to_string(),
        project_id: format!("{PROJECT_PREFIX}{}", project_id(project)),
        title,
        icon_url,
        version_number,
        size: bytes.len() as u64,
    })
}

async fn project_meta(
    http: &reqwest::Client,
    api_key: Option<&str>,
    project: &str,
) -> Result<(String, Option<String>)> {
    let client = Client { http, api_key };
    let response = client
        .request(&format!("/mods/{}", project_id(project)))
        .send()
        .await?;
    if !response.status().is_success() {
        return Err(LauncherError::Message(
            "CurseForge-Projekt nicht gefunden.".into(),
        ));
    }
    let raw: ModResponse = response.json().await?;
    Ok((
        raw.data.name,
        raw.data
            .logo
            .map(|logo| logo.thumbnail_url)
            .filter(|url| !url.is_empty()),
    ))
}

/// CurseForge's public CDN layout, used when the API hides the download URL.
fn cdn_fallback(file: &CurseFile) -> Option<String> {
    let first = file.id / 1000;
    let last = file.id % 1000;
    if file.file_name.is_empty() {
        return None;
    }
    Some(format!(
        "https://edge.forgecdn.net/files/{first}/{last}/{}",
        encode_path_segment(&file.file_name)
    ))
}

fn encode_path_segment(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for byte in name.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

fn safe_file_name(name: &str) -> Result<String> {
    let cleaned = Path::new(name)
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_default();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        return Err(LauncherError::Invalid("Ungültiger Dateiname.".into()));
    }
    Ok(cleaned.replace(['\\', '/'], "_"))
}
