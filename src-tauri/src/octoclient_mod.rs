//! Keeps the OctoClient mod itself installed, in the build that matches the
//! instance's Minecraft version.
//!
//! Two sources, in this order:
//!
//! 1. `mods-source/` in the launcher's data folder: a jar the user dropped
//!    there (or an installer build shipped with one). Always wins, so a local
//!    build can be tested without publishing anything.
//! 2. The newest GitHub release of `OctoFiles/octoclient` whose asset name
//!    carries the instance's Minecraft version. Checked at most every six
//!    hours, so a launch costs one request at worst.
//!
//! Unlike the performance mods this one replaces older copies: the mod has to
//! match the launcher, and two OctoClient jars in `mods/` break Fabric.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::instances::{self, ContentManifest};
use crate::storage;

const STATE_FILE: &str = ".octoclient-mod.json";
const RELEASES_URL: &str = "https://api.github.com/repos/OctoFiles/octoclient/releases/latest";
/// Mod release published by our own worker (`mod/latest.json` in KV).
const API_BASE: &str = "https://octoclient-api.octoclient.workers.dev";
const CHECK_INTERVAL_SECS: u64 = 6 * 60 * 60;

#[derive(Debug, Default, Serialize, Deserialize)]
struct State {
    #[serde(default)]
    mc: String,
    /// Release tag or `local:<file name>` that the installed jar came from.
    #[serde(default)]
    source: String,
    #[serde(default)]
    file: String,
    /// Unix seconds of the last remote check.
    #[serde(default)]
    checked: u64,
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

/// `None` when nothing had to change, otherwise the log line worth printing.
pub async fn ensure_installed(
    http: &reqwest::Client,
    data_dir: &Path,
    game_dir: &Path,
    mc_version: &str,
    loader: &str,
) -> Result<Option<String>> {
    // Only Fabric is built for every version so far; Vanilla has no mod folder
    // and Forge instances are not installed by this launcher yet.
    if loader != "fabric" {
        return Ok(None);
    }
    instances::ensure_layout(game_dir)?;

    let mut manifest = ContentManifest::load(game_dir)?;
    // Modpacks bring their own client; adding ours would fight with it.
    if !manifest.packs.is_empty() {
        return Ok(None);
    }

    let state_path = game_dir.join(STATE_FILE);
    let mut state = storage::read_json::<State>(&state_path)?.unwrap_or_default();
    if state.mc != mc_version {
        state = State {
            mc: mc_version.to_string(),
            ..State::default()
        };
    }

    let installed = installed_jar(game_dir, &state);
    if let Some(jar) = local_source(data_dir, mc_version) {
        let source = format!("local:{}", file_name(&jar));
        if installed.is_some() && state.source == source {
            return Ok(None);
        }
        install(game_dir, &jar, &source, mc_version, &mut state, &mut manifest)?;
        storage::write_json(&state_path, &state)?;
        return Ok(Some(format!("OctoClient mod installed from {source}")));
    }

    // The jar published through the OctoClient API: one build for every
    // Minecraft version, so a fresh mod reaches a new instance without a
    // GitHub asset whose name carries the game version.
    match api_install(http, data_dir, game_dir, mc_version, &mut state, &mut manifest).await {
        Ok(Some(note)) => return Ok(Some(note)),
        Ok(None) => {}
        // Offline or an empty manifest: the GitHub check below still runs.
        Err(err) => eprintln!("octoclient mod api skipped: {err}"),
    }

    if installed.is_some() && state.checked != 0 && now_secs().saturating_sub(state.checked) < CHECK_INTERVAL_SECS {
        return Ok(None);
    }

    let remote = match latest_release_asset(http, mc_version).await {
        Ok(Some(remote)) => remote,
        Ok(None) => {
            state.checked = now_secs();
            storage::write_json(&state_path, &state)?;
            return Ok(None);
        }
        // Offline is normal; try again on the next start.
        Err(_) => return Ok(None),
    };

    state.checked = now_secs();
    if installed.is_some() && state.source == remote.tag {
        storage::write_json(&state_path, &state)?;
        return Ok(None);
    }

    let bytes = http
        .get(&remote.url)
        .header(reqwest::header::USER_AGENT, "OctoClient-Launcher")
        .send()
        .await?
        .error_for_status()?
        .bytes()
        .await?;
    let mods = game_dir.join("mods");
    std::fs::create_dir_all(&mods)?;
    let target = mods.join(format!("octoclient-{}.jar", remote.tag));
    std::fs::write(&target, &bytes)?;
    remove_other_jars(&mods, &target);
    remove_bundled_conflicts(&mods);

    state.source = remote.tag.clone();
    state.file = file_name(&target);
    storage::write_json(&state_path, &state)?;
    let _ = instances::snapshot(game_dir, &mut manifest);
    Ok(Some(format!(
        "OctoClient mod updated to {} ({} MB)",
        remote.tag,
        bytes.len() / (1024 * 1024)
    )))
}

/// Path of the OctoClient jar installed in this instance; `None` when the
/// instance has no jar of ours.
pub fn installed_jar_path(game_dir: &Path) -> Option<PathBuf> {
    let state = storage::read_json::<State>(&game_dir.join(STATE_FILE)).ok().flatten()?;
    if state.file.is_empty() {
        return None;
    }
    let path = game_dir.join("mods").join(&state.file);
    path.is_file().then_some(path)
}

/// Where the jar in this instance came from (`api:<version>`, a release tag or
/// `local:<file>`); `None` when no jar of ours is installed.
pub fn installed_source(game_dir: &Path) -> Option<String> {
    let state = storage::read_json::<State>(&game_dir.join(STATE_FILE)).ok().flatten()?;
    if state.file.is_empty() {
        return None;
    }
    game_dir
        .join("mods")
        .join(&state.file)
        .is_file()
        .then_some(state.source)
}

/// Installs an already downloaded jar (the launcher's own update button).
///
/// Same rules as the automatic install: one OctoClient jar in `mods/`, and the
/// mods the jar bundles are removed so Fabric does not abort on duplicates.
pub fn install_jar(
    game_dir: &Path,
    jar: &Path,
    mc_version: &str,
    source: &str,
) -> Result<()> {
    let mods = game_dir.join("mods");
    std::fs::create_dir_all(&mods)?;
    let name = file_name(jar);
    if name.is_empty() {
        return Err(crate::error::LauncherError::Invalid(
            "Das Update hat keinen Dateinamen.".into(),
        ));
    }
    let target = mods.join(&name);
    std::fs::copy(jar, &target)?;
    remove_other_jars(&mods, &target);
    remove_bundled_conflicts(&mods);

    let state = State {
        mc: mc_version.to_string(),
        source: source.to_string(),
        file: name,
        checked: now_secs(),
    };
    storage::write_json(&game_dir.join(STATE_FILE), &state)?;
    let mut manifest = ContentManifest::load(game_dir)?;
    let _ = instances::snapshot(game_dir, &mut manifest);
    Ok(())
}

struct RemoteAsset {
    tag: String,
    url: String,
}

async fn latest_release_asset(http: &reqwest::Client, mc_version: &str) -> Result<Option<RemoteAsset>> {
    let response = http
        .get(RELEASES_URL)
        .header(reqwest::header::USER_AGENT, "OctoClient-Launcher")
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .send()
        .await?
        .error_for_status()?;
    let body: serde_json::Value = response.json().await?;
    let tag = body
        .get("tag_name")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
        .to_string();
    let Some(assets) = body.get("assets").and_then(serde_json::Value::as_array) else {
        return Ok(None);
    };
    for asset in assets {
        let name = asset
            .get("name")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default();
        let lower = name.to_lowercase();
        if !lower.ends_with(".jar") || lower.contains("sources") || !lower.contains("octoclient") {
            continue;
        }
        if !lower.contains(mc_version) {
            continue;
        }
        if let Some(url) = asset
            .get("browser_download_url")
            .and_then(serde_json::Value::as_str)
        {
            return Ok(Some(RemoteAsset {
                tag: tag.clone(),
                url: url.to_string(),
            }));
        }
    }
    Ok(None)
}

/// The jar the state file points at, if it is still there.
fn installed_jar(game_dir: &Path, state: &State) -> Option<PathBuf> {
    if state.file.is_empty() {
        return None;
    }
    let path = game_dir.join("mods").join(&state.file);
    path.is_file().then_some(path)
}

/// A jar dropped into `mods-source/` for this Minecraft version.
fn local_source(data_dir: &Path, mc_version: &str) -> Option<PathBuf> {
    let dir = data_dir.join("mods-source");
    let entries = std::fs::read_dir(dir).ok()?;
    let mut best: Option<(u64, PathBuf)> = None;
    for entry in entries.flatten() {
        let path = entry.path();
        let name = file_name(&path).to_lowercase();
        if !name.ends_with(".jar") || !name.contains("octoclient") {
            continue;
        }
        if !name.contains(mc_version) {
            continue;
        }
        let modified = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_secs())
            .unwrap_or(0);
        if best.as_ref().map(|(stamp, _)| modified > *stamp).unwrap_or(true) {
            best = Some((modified, path));
        }
    }
    best.map(|(_, path)| path)
}

fn install(
    game_dir: &Path,
    source_jar: &Path,
    source: &str,
    mc_version: &str,
    state: &mut State,
    manifest: &mut ContentManifest,
) -> Result<()> {
    let mods = game_dir.join("mods");
    std::fs::create_dir_all(&mods)?;
    let name = format!("octoclient-{mc_version}.jar");
    let target = mods.join(name);
    std::fs::copy(source_jar, &target)?;
    remove_other_jars(&mods, &target);
    remove_bundled_conflicts(&mods);
    state.source = source.to_string();
    state.file = file_name(&target);
    let _ = instances::snapshot(game_dir, manifest);
    Ok(())
}

/// Mods the OctoClient jar already bundles. A second copy in `mods/` makes
/// Fabric abort with a duplicate mod id, so an instance that installed them
/// before this feature keeps working.
fn remove_bundled_conflicts(mods: &Path) {
    const BUNDLED: [&str; 5] = ["sodium", "lithium", "ferrite", "krypton", "immediatelyfast"];
    let Ok(entries) = std::fs::read_dir(mods) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = file_name(&path).to_lowercase();
        if !name.ends_with(".jar") || name.starts_with("octoclient") {
            continue;
        }
        if BUNDLED.iter().any(|prefix| name.starts_with(prefix)) {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Two copies of the mod on the classpath are a hard crash, so the old one goes.
fn remove_other_jars(mods: &Path, keep: &Path) {
    let Ok(entries) = std::fs::read_dir(mods) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path == keep {
            continue;
        }
        let name = file_name(&path).to_lowercase();
        if name.starts_with("octoclient") && name.ends_with(".jar") {
            let _ = std::fs::remove_file(path);
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiRelease {
    #[serde(default)]
    version: String,
    #[serde(default)]
    file: String,
    #[serde(default)]
    sha256: String,
    #[serde(default)]
    size: u64,
}

fn api_base() -> String {
    std::env::var("FROST_UPDATE_API")
        .ok()
        .map(|value| value.trim().trim_end_matches('/').to_string())
        .filter(|value| value.starts_with("http"))
        .unwrap_or_else(|| API_BASE.to_string())
}

fn sha256_file(path: &Path) -> Option<String> {
    use std::io::Read;
    use sha2::{Digest, Sha256};

    let mut file = std::fs::File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 256 * 1024];
    loop {
        let read = file.read(&mut buffer).ok()?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Some(format!("{:x}", hasher.finalize()))
}

/// Installs the jar the API publishes as the newest one.
///
/// The download is cached in the data folder, so a second instance copies a
/// local file instead of downloading the (large) jar again. `Ok(None)` means
/// there was nothing to do; the caller falls back to GitHub on errors.
async fn api_install(
    http: &reqwest::Client,
    data_dir: &Path,
    game_dir: &Path,
    mc_version: &str,
    state: &mut State,
    manifest: &mut ContentManifest,
) -> Result<Option<String>> {
    let response = http
        .get(format!("{}/v1/updates/mod/latest", api_base()))
        .header(reqwest::header::USER_AGENT, "OctoClient-Launcher")
        .send()
        .await?;
    if !response.status().is_success() {
        return Ok(None);
    }
    let release: ApiRelease = response.json().await?;
    let expected = release.sha256.trim().to_ascii_lowercase();
    let name = release.file.trim();
    let valid_hash = expected.len() == 64 && expected.chars().all(|character| character.is_ascii_hexdigit());
    let valid_name = !name.is_empty()
        && !name.contains(['/', '\\'])
        && name.to_ascii_lowercase().ends_with(".jar");
    if !valid_hash || !valid_name {
        return Ok(None);
    }

    // The same file is already in this instance: nothing to download.
    if let Some(jar) = installed_jar(game_dir, state) {
        if sha256_file(&jar).is_some_and(|digest| digest == expected) {
            state.checked = now_secs();
            storage::write_json(&game_dir.join(STATE_FILE), state)?;
            return Ok(None);
        }
    }

    let cache_dir = data_dir.join("mods-cache");
    std::fs::create_dir_all(&cache_dir)?;
    let cached = cache_dir.join(name);
    let cached_ok = cached.is_file() && sha256_file(&cached).is_some_and(|digest| digest == expected);
    if !cached_ok {
        let bytes = http
            .get(format!("{}/v1/updates/mod/files/{name}", api_base()))
            .header(reqwest::header::USER_AGENT, "OctoClient-Launcher")
            .send()
            .await?
            .error_for_status()?
            .bytes()
            .await?;
        if release.size > 0 && bytes.len() as u64 != release.size {
            return Err(crate::error::LauncherError::Invalid(
                "Die OctoClient-Mod wurde unvollständig geladen.".into(),
            ));
        }
        let digest = {
            use sha2::{Digest, Sha256};
            let mut hasher = Sha256::new();
            hasher.update(&bytes);
            format!("{:x}", hasher.finalize())
        };
        if digest != expected {
            return Err(crate::error::LauncherError::Invalid(
                "Die heruntergeladene OctoClient-Mod ist beschädigt (Prüfsumme stimmt nicht).".into(),
            ));
        }
        std::fs::write(&cached, &bytes)?;
    }

    let version = release.version.trim();
    let source = if version.is_empty() {
        format!("api:{name}")
    } else {
        format!("api:{version}")
    };
    install(game_dir, &cached, &source, mc_version, state, manifest)?;
    state.checked = now_secs();
    storage::write_json(&game_dir.join(STATE_FILE), state)?;
    Ok(Some(format!("OctoClient mod installed from the API ({name})")))
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_default()
}
