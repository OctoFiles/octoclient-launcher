//! Update checks and self-update.
//!
//! The launcher reads the newest build from the OctoClient API
//! (`/v1/updates/latest`) and downloads it from the same host. GitHub is only a
//! fallback for installations that predate the API releases, so an old client
//! still sees that something newer exists.
//!
//! Applying an update differs per installation kind:
//!   * Windows: a helper script waits for the launcher to exit, runs the NSIS
//!     setup silently over the current folder and starts the new build.
//!   * Linux AppImage: the new AppImage replaces the running file (a rename is
//!     safe while it is mapped) and the fresh process starts.
//!   * Linux .deb/.rpm: the package is installed by the launcher itself with
//!     `pkexec dnf`/`apt-get` (password prompt), then the new build starts.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, State};

use crate::error::{LauncherError, Result};
use crate::state::AppState;

const LAUNCHER_REPO: &str = "OctoFiles/octoclient-launcher";
const MOD_REPO: &str = "OctoFiles/octoclient";
const USER_AGENT: &str = "OctoClient-Launcher";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownload {
    pub url: String,
    pub sha256: String,
    pub size: u64,
    pub kind: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseInfo {
    pub latest: String,
    pub url: String,
    pub notes: String,
    pub has_update: bool,
    /// `None` when the release has no file for this platform (or comes from
    /// the GitHub fallback).
    pub download: Option<UpdateDownload>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheck {
    pub launcher: ReleaseInfo,
    pub mod_release: ReleaseInfo,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    pub downloaded: u64,
    pub total: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInstallOutcome {
    pub version: String,
    /// `restart`, `installer`, `package`, `manual` or `none`.
    pub action: String,
    pub path: String,
    pub message: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    version: String,
    #[serde(default)]
    notes: String,
    #[serde(default)]
    #[allow(dead_code)]
    published_at: String,
    #[serde(default)]
    files: HashMap<String, ManifestFile>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModManifest {
    version: String,
    #[serde(default)]
    notes: String,
    file: String,
    #[serde(default)]
    sha256: String,
    #[serde(default)]
    size: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManifestFile {
    file: String,
    #[serde(default)]
    sha256: String,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    kind: String,
}

/// Releases are served by our own worker; the friends server may run elsewhere,
/// so updates must not follow `friends_api::base_url()`.
const UPDATE_API: &str = "https://octoclient-api.octoclient.workers.dev";

fn api_base() -> String {
    std::env::var("FROST_UPDATE_API")
        .ok()
        .map(|value| value.trim().trim_end_matches('/').to_string())
        .filter(|value| value.starts_with("http"))
        .unwrap_or_else(|| UPDATE_API.to_string())
}

async fn fetch_manifest(http: &reqwest::Client) -> Result<Manifest> {
    let response = http
        .get(format!("{}/v1/updates/latest", api_base()))
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .send()
        .await?;
    if !response.status().is_success() {
        return Err(LauncherError::Message(format!(
            "Der Update-Server antwortet mit {}.",
            response.status()
        )));
    }
    Ok(response.json::<Manifest>().await?)
}

/// Keys the manifest may use for this machine, best match first.
fn platform_keys() -> Vec<String> {
    let arch = std::env::consts::ARCH;
    if cfg!(windows) {
        return vec![format!("windows-{arch}")];
    }

    let mut keys = Vec::new();
    // An AppImage can replace itself; that is the cleanest update path.
    if std::env::var_os("APPIMAGE").is_some() {
        return vec![format!("linux-{arch}")];
    }
    if let Some(package) = linux_package_key(arch) {
        keys.push(package);
    }
    keys.push(format!("linux-{arch}"));
    keys
}

/// `linux-x86_64-deb` / `linux-x86_64-rpm` when the distro uses one of them.
fn linux_package_key(arch: &str) -> Option<String> {
    let release = std::fs::read_to_string("/etc/os-release").ok()?;
    let field = |name: &str| {
        release
            .lines()
            .find_map(|line| line.strip_prefix(&format!("{name}=")))
            .map(|value| value.trim().trim_matches('"').to_ascii_lowercase())
            .unwrap_or_default()
    };
    let family = format!("{} {}", field("ID"), field("ID_LIKE"));
    if family.contains("debian") || family.contains("ubuntu") {
        return Some(format!("linux-{arch}-deb"));
    }
    if family.contains("fedora") || family.contains("rhel") || family.contains("nobara") {
        return Some(format!("linux-{arch}-rpm"));
    }
    None
}

fn select_file(manifest: &Manifest) -> Option<ManifestFile> {
    platform_keys()
        .into_iter()
        .find_map(|key| manifest.files.get(&key).cloned())
}

fn parts(version: &str) -> Vec<u64> {
    version
        .trim()
        .trim_start_matches(['v', 'V'])
        .split(['.', '-', '+'])
        .map(|part| part.parse::<u64>().unwrap_or(0))
        .collect()
}

fn is_newer(latest: &str, current: &str) -> bool {
    let latest = parts(latest);
    let current = parts(current);
    for index in 0..latest.len().max(current.len()) {
        let left = latest.get(index).copied().unwrap_or(0);
        let right = current.get(index).copied().unwrap_or(0);
        if left != right {
            return left > right;
        }
    }
    false
}

fn clean_version(version: &str) -> String {
    version.trim().trim_start_matches(['v', 'V']).to_string()
}

fn download_url(file: &ManifestFile) -> String {
    format!("{}/v1/updates/files/{}", api_base(), file.file)
}

fn release_from_manifest(manifest: &Manifest, current: &str) -> ReleaseInfo {
    let latest = clean_version(&manifest.version);
    let file = select_file(manifest);
    let download = file.as_ref().map(|file| UpdateDownload {
        url: download_url(file),
        sha256: file.sha256.clone(),
        size: file.size,
        kind: file.kind.clone(),
    });
    ReleaseInfo {
        // A newer manifest without a build for this platform is not an update
        // the user could install, so it must not be advertised as one.
        has_update: is_newer(&latest, current) && download.is_some(),
        latest,
        // "Release öffnen" points at the file the launcher would install.
        url: download
            .as_ref()
            .map(|download| download.url.clone())
            .unwrap_or_default(),
        notes: manifest.notes.clone(),
        download,
    }
}

async fn latest_release(
    http: &reqwest::Client,
    repo: &str,
) -> Result<(String, String, String)> {
    let response = http
        .get(format!("https://api.github.com/repos/{repo}/releases/latest"))
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .send()
        .await?;
    if !response.status().is_success() {
        return Err(LauncherError::Message(format!(
            "GitHub antwortet für {repo} mit {}",
            response.status()
        )));
    }
    let body: serde_json::Value = response.json().await?;
    let tag = body
        .get("tag_name")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_string();
    if tag.is_empty() {
        return Err(LauncherError::Message(format!(
            "Für {repo} gibt es noch kein Release."
        )));
    }
    let url = body
        .get("html_url")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
        .to_string();
    let notes = body
        .get("name")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
        .to_string();
    Ok((tag, url, notes))
}

async fn github_release(
    http: &reqwest::Client,
    repo: &str,
    compare: bool,
    current: &str,
) -> Result<ReleaseInfo> {
    let (tag, url, notes) = latest_release(http, repo).await?;
    Ok(ReleaseInfo {
        has_update: compare && is_newer(&tag, current),
        latest: clean_version(&tag),
        url,
        notes,
        download: None,
    })
}

async fn fetch_mod_manifest(http: &reqwest::Client) -> Result<ModManifest> {
    let response = http
        .get(format!("{}/v1/updates/mod/latest", api_base()))
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .send()
        .await?;
    if !response.status().is_success() {
        return Err(LauncherError::Message(format!(
            "Der Mod-Server antwortet mit {}.",
            response.status()
        )));
    }
    Ok(response.json::<ModManifest>().await?)
}

fn mod_file_url(file: &str) -> String {
    format!("{}/v1/updates/mod/files/{file}", api_base())
}

/// Path of the OctoClient jar in the active instance; `None` when the instance
/// has no jar of ours.
fn installed_mod_jar(app: &AppHandle, state: &AppState) -> Option<PathBuf> {
    let config = state.config();
    let (_, game_dir) = crate::commands::active_instance_dir(app, state, &config).ok()?;
    crate::octoclient_mod::installed_jar_path(&game_dir)
}

fn empty_release() -> ReleaseInfo {
    ReleaseInfo {
        latest: String::new(),
        url: String::new(),
        notes: String::new(),
        has_update: false,
        download: None,
    }
}

/// The mod jar published through the OctoClient API. An instance without the
/// jar gets it on the next click; an installed one only when the file differs.
///
/// The version alone cannot decide this: every build of the mod uses the same
/// version number, so a new jar would never look newer. The SHA-256 of the
/// installed jar against the manifest is the real test.
fn mod_release_from(manifest: &ModManifest, installed: Option<&Path>) -> ReleaseInfo {
    let version = clean_version(&manifest.version);
    let download = (!manifest.sha256.trim().is_empty()).then(|| UpdateDownload {
        url: mod_file_url(&manifest.file),
        sha256: manifest.sha256.clone(),
        size: manifest.size,
        kind: "jar".into(),
    });
    let differs = match installed {
        Some(jar) => sha256_file(jar)
            .map(|digest| !digest.eq_ignore_ascii_case(manifest.sha256.trim()))
            .unwrap_or(true),
        None => true,
    };
    ReleaseInfo {
        has_update: differs && download.is_some(),
        latest: version,
        url: download
            .as_ref()
            .map(|download| download.url.clone())
            .unwrap_or_default(),
        notes: manifest.notes.clone(),
        download,
    }
}

/// Checks the API first and falls back to GitHub for old installations.
#[tauri::command]
pub async fn check_updates(app: AppHandle, state: State<'_, AppState>) -> Result<UpdateCheck> {
    let current = app.package_info().version.to_string();

    let launcher = match fetch_manifest(&state.http).await {
        Ok(manifest) => release_from_manifest(&manifest, &current),
        Err(_) => github_release(&state.http, LAUNCHER_REPO, true, &current).await?,
    };

    // The jar comes from our own bucket; GitHub is only the fallback for
    // installations that predate it. Neither may hide the launcher result.
    let mod_release = match fetch_mod_manifest(&state.http).await {
        Ok(manifest) => {
            let installed = installed_mod_jar(&app, state.inner());
            mod_release_from(&manifest, installed.as_deref())
        }
        Err(_) => github_release(&state.http, MOD_REPO, false, &current)
            .await
            .unwrap_or_else(|_| empty_release()),
    };

    Ok(UpdateCheck {
        launcher,
        mod_release,
    })
}

fn safe_file_name(raw: &str) -> Result<String> {
    // A manifest only ever holds a bare file name; anything with a directory
    // part is rejected instead of being silently reduced to its last segment.
    let name = raw.trim();
    let valid = !name.is_empty()
        && !name.contains(['/', '\\'])
        && name.len() <= 180
        && !name.starts_with('.')
        && name
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '.' | '-' | '_' | '+' | '~'));
    if !valid {
        return Err(LauncherError::Message(
            "Der Update-Server hat einen ungültigen Dateinamen geliefert.".into(),
        ));
    }
    Ok(name.to_string())
}

fn sha256_file(path: &Path) -> Result<String> {
    use std::io::Read;

    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 256 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// A download may run for minutes on a slow line, so it must not share the
/// 30-second cap of the API client. A stall on connect is still caught.
fn download_client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .connect_timeout(Duration::from_secs(30))
        .build()
        .unwrap_or_default()
}

async fn download(
    app: &AppHandle,
    url: &str,
    expected_size: u64,
    target: &Path,
) -> Result<()> {
    use tokio::io::AsyncWriteExt;

    let mut response = download_client()
        .get(url)
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .send()
        .await?;
    if !response.status().is_success() {
        return Err(LauncherError::Message(format!(
            "Der Download antwortet mit {}.",
            response.status()
        )));
    }
    let total = response.content_length().unwrap_or(expected_size);
    let mut file = tokio::fs::File::create(target).await?;
    let mut downloaded = 0u64;
    let mut last_emit = Instant::now();
    let _ = app.emit(
        "update://progress",
        UpdateProgress {
            downloaded: 0,
            total,
        },
    );

    while let Some(chunk) = response.chunk().await? {
        file.write_all(&chunk).await?;
        downloaded += chunk.len() as u64;
        if last_emit.elapsed() >= Duration::from_millis(150) {
            last_emit = Instant::now();
            let _ = app.emit(
                "update://progress",
                UpdateProgress { downloaded, total },
            );
        }
    }
    file.flush().await?;
    let _ = app.emit(
        "update://progress",
        UpdateProgress {
            downloaded,
            total: total.max(downloaded),
        },
    );
    Ok(())
}

#[cfg(target_os = "windows")]
fn powershell_literal(value: &str) -> String {
    // A single-quoted PowerShell string only needs its quotes doubled.
    value.replace('\'', "''")
}

/// The setup must run after this process is gone: Windows locks a running exe,
/// so a setup started next to it cannot replace the file and reports success
/// while nothing changed. PowerShell waits for our process id, installs into
/// the folder the launcher runs from and starts the fresh build again.
#[cfg(target_os = "windows")]
fn windows_update_script(
    pid: u32,
    setup: &Path,
    directory: &Path,
    exe: &Path,
    version: &str,
) -> String {
    let setup = powershell_literal(&setup.to_string_lossy());
    let directory = powershell_literal(&directory.to_string_lossy());
    let exe = powershell_literal(&exe.to_string_lossy());
    format!(
        "$ErrorActionPreference = 'SilentlyContinue'\r\n\
Wait-Process -Id {pid} -Timeout 180\r\n\
Start-Sleep -Milliseconds 1200\r\n\
$setup = '{setup}'\r\n\
$directory = '{directory}'\r\n\
$exe = '{exe}'\r\n\
# NSIS takes /D unquoted, so a folder with spaces goes in as an 8.3 short path.\r\n\
$target = $directory\r\n\
try {{\r\n\
  $fso = New-Object -ComObject Scripting.FileSystemObject\r\n\
  $short = $fso.GetFolder($directory).ShortPath\r\n\
  if ($short) {{ $target = $short }}\r\n\
}} catch {{ }}\r\n\
$setupArgs = @('/S')\r\n\
if ($target -notmatch '\\s') {{ $setupArgs += ('/D=' + $target) }}\r\n\
Start-Process -FilePath $setup -ArgumentList $setupArgs -Wait\r\n\
Start-Sleep -Milliseconds 1500\r\n\
$installed = ''\r\n\
if (Test-Path $exe) {{ $installed = '' + (Get-Item $exe).VersionInfo.ProductVersion }}\r\n\
if ($installed -like '{version}*') {{\r\n\
  Start-Process -FilePath $exe\r\n\
}} else {{\r\n\
  # The silent setup changed nothing (usually missing rights): show it so the\r\n\
  # user can finish the install with the usual Windows prompt.\r\n\
  Start-Process -FilePath $setup\r\n\
}}\r\n",
        pid = pid,
        setup = setup,
        directory = directory,
        exe = exe,
        version = version,
    )
}

#[cfg(target_os = "windows")]
fn apply_update(
    app: &AppHandle,
    file: &Path,
    version: &str,
    _kind: &str,
) -> Result<UpdateInstallOutcome> {
    use std::os::windows::process::CommandExt;

    let exe = std::env::current_exe()?;
    let directory = exe
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .map(Path::to_path_buf)
        .ok_or_else(|| {
            LauncherError::Message(
                "Der Ordner des Launchers ließ sich nicht ermitteln – Update abgebrochen.".into(),
            )
        })?;

    let script = windows_update_script(std::process::id(), file, &directory, &exe, version);
    let script_path = std::env::temp_dir().join("octoclient-update.ps1");
    std::fs::write(&script_path, script).map_err(|error| {
        LauncherError::Message(format!(
            "Update {version} ist geladen, aber das Update-Skript ließ sich nicht schreiben: {error}"
        ))
    })?;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    std::process::Command::new("powershell")
        .args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-WindowStyle",
            "Hidden",
            "-File",
        ])
        .arg(&script_path)
        .creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|error| {
            LauncherError::Message(format!(
                "Update {version} ist geladen, aber der Installer ließ sich nicht starten: {error}. Bitte den Launcher schließen und {} von Hand starten.",
                file.display()
            ))
        })?;

    let outcome = UpdateInstallOutcome {
        version: version.to_string(),
        action: "installer".into(),
        path: file.to_string_lossy().to_string(),
        message: format!("Update {version} wird installiert – der Launcher startet gleich neu."),
    };
    app.exit(0);
    Ok(outcome)
}

#[cfg(target_os = "linux")]
fn apply_update(
    app: &AppHandle,
    file: &Path,
    version: &str,
    kind: &str,
) -> Result<UpdateInstallOutcome> {
    use std::os::unix::fs::PermissionsExt;
    use tauri_plugin_opener::OpenerExt;

    // A running AppImage can be replaced by renaming a new file over it; the
    // old inode stays mapped until this process exits.
    if let Some(running) = std::env::var_os("APPIMAGE") {
        let running = PathBuf::from(running);
        // Hidden sibling, so a half-copied file never looks like a startable
        // AppImage and desktop integration keeps ignoring it.
        let name = running
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| "octoclient.AppImage".into());
        let staged = running.with_file_name(format!(".{name}.new"));
        std::fs::copy(file, &staged)?;
        std::fs::set_permissions(&staged, std::fs::Permissions::from_mode(0o755))?;
        std::fs::rename(&staged, &running)?;
        let _ = std::fs::remove_file(file);

        // The new process must not inherit APPIMAGE/APPDIR from the old one,
        // and it must start after this process let go of its window. A shell
        // waits one second, then replaces itself with the fresh AppImage.
        let started = std::process::Command::new("sh")
            .arg("-c")
            .arg("sleep 1; exec \"$1\"")
            .arg("sh")
            .arg(&running)
            .env_remove("APPIMAGE")
            .env_remove("APPDIR")
            .env_remove("ARGV0")
            .env_remove("OWD")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();

        if let Err(error) = started {
            // The file is already replaced, so a manual start completes the
            // update; say exactly that instead of a bare OS error.
            return Err(LauncherError::Message(format!(
                "Update {version} ist gespeichert, aber der automatische Neustart scheiterte: {error}. Bitte den Launcher einmal von Hand schließen und neu öffnen – dann läuft die neue Version."
            )));
        }

        let outcome = UpdateInstallOutcome {
            version: version.to_string(),
            action: "restart".into(),
            path: running.to_string_lossy().to_string(),
            message: format!("Update {version} installiert – der Launcher startet neu."),
        };
        app.exit(0);
        return Ok(outcome);
    }

    if kind == "deb" || kind == "rpm" {
        return install_package(app, file, version);
    }

    app.opener()
        .open_path(file.to_string_lossy().to_string(), None::<&str>)
        .map_err(|error| {
            LauncherError::Message(format!("Update wurde gespeichert, ließ sich aber nicht öffnen: {error}"))
        })?;
    Ok(UpdateInstallOutcome {
        version: version.to_string(),
        action: "manual".into(),
        path: file.to_string_lossy().to_string(),
        message: format!("Update {version} als AppImage gespeichert und geöffnet."),
    })
}

/// Installs a downloaded `.rpm`/`.deb` with the system package manager.
///
/// Handing the file to the desktop opener is not enough: the GUI tools fail on
/// a package without GPG signature and close without any feedback after the
/// password prompt, so the update looks like it did nothing. Driving `pkexec`
/// ourselves shows the same password prompt but gives us the exit code, and the
/// launcher restarts into the new build when it worked.
#[cfg(target_os = "linux")]
fn install_package(app: &AppHandle, file: &Path, version: &str) -> Result<UpdateInstallOutcome> {
    use tauri_plugin_opener::OpenerExt;

    // Keep the path from before the install: the package manager replaces the
    // file, so /proc/self/exe points at a deleted inode afterwards.
    let exe = std::env::current_exe().ok();

    let Some(mut command) = package_install_command(file) else {
        // No polkit agent or package manager to drive: let the desktop try.
        app.opener()
            .open_path(file.to_string_lossy().to_string(), None::<&str>)
            .map_err(|error| {
                LauncherError::Message(format!(
                    "Update gespeichert, aber der Paketmanager ließ sich nicht öffnen: {error}"
                ))
            })?;
        return Ok(UpdateInstallOutcome {
            version: version.to_string(),
            action: "package".into(),
            path: file.to_string_lossy().to_string(),
            message: format!(
                "Update {version} geladen. Bitte die Installation im geöffneten Paketmanager bestätigen."
            ),
        });
    };

    let output = command.output().map_err(|error| {
        LauncherError::Message(format!(
            "Update {version} ist geladen, aber die Installation ließ sich nicht starten: {error}. Bitte den Launcher schließen und {} von Hand installieren.",
            file.display()
        ))
    })?;

    if !output.status.success() {
        return Err(LauncherError::Message(format!(
            "Update {version} wurde nicht installiert: {}. Bitte den Launcher schließen und {} von Hand installieren.",
            last_output_line(&output),
            file.display()
        )));
    }

    let restart = exe
        .filter(|path| path.is_file())
        .map(|exe| {
            std::process::Command::new("sh")
                .arg("-c")
                .arg("sleep 1; exec \"$1\"")
                .arg("sh")
                .arg(&exe)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
        })
        .transpose();

    if let Err(error) = &restart {
        return Err(LauncherError::Message(format!(
            "Update {version} ist installiert, aber der automatische Neustart scheiterte: {error}. Bitte den Launcher einmal neu öffnen."
        )));
    }

    let outcome = UpdateInstallOutcome {
        version: version.to_string(),
        action: "restart".into(),
        path: file.to_string_lossy().to_string(),
        message: format!("Update {version} installiert – der Launcher startet neu."),
    };
    app.exit(0);
    Ok(outcome)
}

/// The last non-empty line of a failed install, for the error message.
#[cfg(target_os = "linux")]
fn last_output_line(output: &std::process::Output) -> String {
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stderr),
        String::from_utf8_lossy(&output.stdout)
    );
    let line = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .last()
        .unwrap_or("unbekannter Fehler");
    line.chars().take(300).collect()
}

/// `pkexec dnf install …` for an `.rpm`, `pkexec apt-get install …` for a
/// `.deb`. `--nogpgcheck` is needed because our packages are not signed, which
/// is exactly what the desktop tools refuse.
#[cfg(target_os = "linux")]
fn package_install_command(file: &Path) -> Option<std::process::Command> {
    let find = |candidates: &[&str]| -> Option<PathBuf> {
        candidates
            .iter()
            .map(PathBuf::from)
            .find(|path| path.is_file())
    };

    let pkexec = find(&["/usr/bin/pkexec", "/bin/pkexec"])?;
    let mut command = std::process::Command::new(pkexec);

    if file
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("rpm"))
    {
        let dnf = find(&["/usr/bin/dnf5", "/usr/bin/dnf"])?;
        command
            .arg(dnf)
            .args(["install", "-y", "--nogpgcheck"])
            .arg(file);
    } else {
        let apt = find(&["/usr/bin/apt-get", "/usr/bin/apt"])?;
        command.arg(apt).args(["install", "-y"]).arg(file);
    }

    Some(command)
}

#[cfg(not(any(target_os = "windows", target_os = "linux")))]
fn apply_update(
    app: &AppHandle,
    file: &Path,
    version: &str,
    _kind: &str,
) -> Result<UpdateInstallOutcome> {
    use tauri_plugin_opener::OpenerExt;

    app.opener()
        .open_path(file.to_string_lossy().to_string(), None::<&str>)
        .map_err(|error| LauncherError::Message(error.to_string()))?;
    Ok(UpdateInstallOutcome {
        version: version.to_string(),
        action: "manual".into(),
        path: file.to_string_lossy().to_string(),
        message: format!("Update {version} gespeichert."),
    })
}

/// Downloads the newest build, verifies its SHA-256 and installs it.
#[tauri::command]
pub async fn install_update(app: AppHandle, state: State<'_, AppState>) -> Result<UpdateInstallOutcome> {
    let current = app.package_info().version.to_string();
    let manifest = fetch_manifest(&state.http).await?;
    let version = clean_version(&manifest.version);

    if !is_newer(&version, &current) {
        return Ok(UpdateInstallOutcome {
            version: version.clone(),
            action: "none".into(),
            path: String::new(),
            message: format!("Der Launcher ist bereits aktuell (v{current})."),
        });
    }

    let file = select_file(&manifest).ok_or_else(|| {
        LauncherError::Message(format!(
            "Für dieses System gibt es in Version {version} kein Update-Paket."
        ))
    })?;
    if file.sha256.trim().is_empty() {
        return Err(LauncherError::Message(
            "Das Update-Paket hat keine Prüfsumme – Installation abgebrochen.".into(),
        ));
    }

    let name = safe_file_name(&file.file)?;
    let directory = state.paths.data_dir.join("updates");
    std::fs::create_dir_all(&directory)?;
    let target = directory.join(&name);

    download(&app, &download_url(&file), file.size, &target).await?;

    let digest = sha256_file(&target)?;
    if !digest.eq_ignore_ascii_case(file.sha256.trim()) {
        let _ = std::fs::remove_file(&target);
        return Err(LauncherError::Message(
            "Das heruntergeladene Update ist beschädigt (Prüfsumme stimmt nicht).".into(),
        ));
    }

    // A package install waits for the password prompt and for `dnf`/`apt`, so
    // it must not block the async runtime.
    #[cfg(target_os = "linux")]
    if file.kind == "deb" || file.kind == "rpm" {
        let app = app.clone();
        let target = target.clone();
        let version = version.clone();
        let cancelled = version.clone();
        return tauri::async_runtime::spawn_blocking(move || {
            install_package(&app, &target, &version)
        })
        .await
        .map_err(|error| {
            LauncherError::Message(format!("Update {cancelled} abgebrochen: {error}"))
        })?;
    }

    apply_update(&app, &target, &version, &file.kind)
}

/// Downloads the newest mod jar from the API and puts it into the active
/// instance, replacing the jar already there.
#[tauri::command]
pub async fn install_mod_update(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<UpdateInstallOutcome> {
    let config = state.config();
    let (instance, game_dir) = crate::commands::active_instance_dir(&app, state.inner(), &config)?;
    let manifest = fetch_mod_manifest(&state.http).await?;
    let version = clean_version(&manifest.version);

    if manifest.sha256.trim().is_empty() {
        return Err(LauncherError::Message(
            "Das Mod-Update hat keine Prüfsumme – Installation abgebrochen.".into(),
        ));
    }

    // Same rule as the update check: the file decides, not the version number.
    if let Some(jar) = crate::octoclient_mod::installed_jar_path(&game_dir) {
        let identical = sha256_file(&jar)
            .map(|digest| digest.eq_ignore_ascii_case(manifest.sha256.trim()))
            .unwrap_or(false);
        if identical {
            return Ok(UpdateInstallOutcome {
                version: version.clone(),
                action: "none".into(),
                path: String::new(),
                message: format!("Die OctoClient-Mod ist bereits aktuell ({version})."),
            });
        }
    }

    let name = safe_file_name(&manifest.file)?;
    let directory = state.paths.data_dir.join("updates");
    std::fs::create_dir_all(&directory)?;
    let target = directory.join(&name);

    download(
        &app,
        &mod_file_url(&manifest.file),
        manifest.size,
        &target,
    )
    .await?;

    let digest = sha256_file(&target)?;
    if !digest.eq_ignore_ascii_case(manifest.sha256.trim()) {
        let _ = std::fs::remove_file(&target);
        return Err(LauncherError::Message(
            "Die heruntergeladene Mod ist beschädigt (Prüfsumme stimmt nicht).".into(),
        ));
    }

    let source = format!("api:{version}");
    crate::octoclient_mod::install_jar(&game_dir, &target, &instance.version, &source)?;
    let installed_path = game_dir.join("mods").join(&name);
    let _ = std::fs::remove_file(&target);

    Ok(UpdateInstallOutcome {
        version: version.clone(),
        action: "jar".into(),
        path: installed_path.to_string_lossy().to_string(),
        message: format!("Mod {version} in die Instanz {} installiert.", instance.name),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_versions_numerically() {
        assert!(is_newer("0.7.10", "0.7.9"));
        assert!(is_newer("1.0.0", "0.9.9"));
        assert!(!is_newer("0.7.5", "0.7.5"));
        assert!(!is_newer("0.7.4", "0.7.5"));
    }

    #[test]
    fn rejects_path_traversal_in_file_names() {
        assert!(safe_file_name("../../etc/passwd").is_err());
        assert!(safe_file_name(".hidden").is_err());
        assert!(safe_file_name("OctoClient_0.7.6_amd64.AppImage").is_ok());
    }

    #[test]
    fn picks_the_file_for_this_platform() {
        let mut files = HashMap::new();
        files.insert(
            platform_keys()[0].clone(),
            ManifestFile {
                file: "OctoClient_0.7.6".into(),
                sha256: "00".into(),
                size: 1,
                kind: "appimage".into(),
            },
        );
        let manifest = Manifest {
            version: "0.7.6".into(),
            notes: String::new(),
            published_at: String::new(),
            files,
        };
        assert!(select_file(&manifest).is_some());
    }
}
