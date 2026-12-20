//! Game launch commands.

use std::collections::HashMap;
use std::io::Read;
use std::sync::Arc;

use serde::Serialize;
use serde_json::json;
use std::fs;
use tauri::{AppHandle, Emitter, State};

use crate::error::{LauncherError, Result};
use crate::installer;
use crate::launcher::{self, InstalledVersion, LaunchPlan};
use crate::performance;
use crate::state::AppState;

use super::{active_instance_dir, instance_dir_for, shared_assets_dir};
use super::cosmetics::game_config_dir;

const PRESENCE_FILE: &str = "octoclient_presence.json";
const JOIN_FILE: &str = "octoclient_join.json";
const FAVORITES_FILE: &str = "octoclient_servers.json";
/// A presence file older than this means the game is no longer running.
const PRESENCE_FRESH_MS: u128 = 30_000;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GamePresence {
    /// Minecraft is running right now (fresh presence heartbeat).
    pub running: bool,
    /// `host:port` of the server the player is connected to, if any.
    pub server: Option<String>,
    /// Display name of that server.
    pub name: Option<String>,
}

/// Instance ids whose Minecraft window is running right now.
///
/// Every game writes its heartbeat into the `config` folder of its own game
/// directory, so a fresh presence file identifies the instance that was
/// started. The favourites list uses this to mark running versions.
#[tauri::command]
pub fn running_instances(app: AppHandle, state: State<'_, AppState>) -> Vec<String> {
    let config = state.config();
    let mut ids = launcher::running_instance_ids();
    for instance in &config.instances {
        if ids.contains(&instance.id) {
            continue;
        }
        // Only the mod writes a heartbeat; the tracked pid also covers a
        // Vanilla window, so both sources count.
        if instance_dir_for(&app, &state, &config, &instance.id)
            .map(|(_, game_dir)| presence_fresh(&game_dir))
            .unwrap_or(false)
        {
            ids.push(instance.id.clone());
        }
    }
    ids
}

fn presence_fresh(game_dir: &std::path::Path) -> bool {
    let Ok(raw) = fs::read_to_string(game_dir.join("config").join(PRESENCE_FILE)) else {
        return false;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return false;
    };
    let at = value.get("at").and_then(serde_json::Value::as_u64).unwrap_or(0) as u128;
    now_ms().saturating_sub(at) <= PRESENCE_FRESH_MS
}

fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}

/// Reads the heartbeat the OctoClient mod writes while Minecraft runs.
#[tauri::command]
pub fn game_presence(app: AppHandle, state: State<'_, AppState>) -> GamePresence {
    read_presence(&app, &state)
}

fn read_presence(app: &AppHandle, state: &AppState) -> GamePresence {
    let empty = GamePresence {
        running: false,
        server: None,
        name: None,
    };
    let Ok(dir) = game_config_dir(app, state) else {
        return empty;
    };
    let Ok(raw) = fs::read_to_string(dir.join(PRESENCE_FILE)) else {
        return empty;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return empty;
    };
    let at = value.get("at").and_then(serde_json::Value::as_u64).unwrap_or(0) as u128;
    if now_ms().saturating_sub(at) > PRESENCE_FRESH_MS {
        return empty;
    }
    let server = value
        .get("server")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
        .map(str::to_string);
    let name = value
        .get("name")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
        .map(str::to_string);
    GamePresence {
        running: true,
        server,
        name,
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteServer {
    pub name: String,
    /// `host` or `host:port` as written in the server list.
    pub address: String,
    /// 64×64 server icon as base64 PNG, taken from the in-game server list.
    pub icon: Option<String>,
}

/// Lower-cased address without the default port, so `host` and `host:25565`
/// match the same server icon.
fn server_key(address: &str) -> String {
    let trimmed = address.trim().to_ascii_lowercase();
    let without_port = trimmed
        .strip_suffix(":25565")
        .unwrap_or(trimmed.as_str());
    without_port.trim_end_matches('.').to_string()
}

enum NbtValue {
    Str(String),
    List(Vec<NbtValue>),
    Compound(HashMap<String, NbtValue>),
    Other,
}

/// Minimal NBT reader for `servers.dat`; only strings, lists and compounds are
/// kept, every other tag is skipped.
struct NbtReader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> NbtReader<'a> {
    fn bytes(&mut self, len: usize) -> Option<&'a [u8]> {
        let end = self.pos.checked_add(len)?;
        let slice = self.data.get(self.pos..end)?;
        self.pos = end;
        Some(slice)
    }

    fn u8(&mut self) -> Option<u8> {
        self.bytes(1).map(|bytes| bytes[0])
    }

    fn i16(&mut self) -> Option<i16> {
        self.bytes(2)
            .map(|bytes| i16::from_be_bytes([bytes[0], bytes[1]]))
    }

    fn i32(&mut self) -> Option<i32> {
        self.bytes(4).map(|bytes| {
            i32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
        })
    }

    fn string(&mut self) -> Option<String> {
        // NBT strings are signed 16-bit, so a negative length is the only
        // invalid case; the maximum is already the type's own limit.
        let len = self.i16()?;
        if len < 0 {
            return None;
        }
        let bytes = self.bytes(len as usize)?;
        String::from_utf8(bytes.to_vec()).ok()
    }

    fn payload(&mut self, tag: u8, depth: usize) -> Option<NbtValue> {
        if depth > 24 {
            return None;
        }
        match tag {
            1 => self.bytes(1).map(|_| NbtValue::Other),
            2 => self.bytes(2).map(|_| NbtValue::Other),
            3 | 5 => self.bytes(4).map(|_| NbtValue::Other),
            4 | 6 => self.bytes(8).map(|_| NbtValue::Other),
            7 => {
                let len = self.i32()?.max(0) as usize;
                self.bytes(len).map(|_| NbtValue::Other)
            }
            8 => self.string().map(NbtValue::Str),
            9 => {
                let kind = self.u8()?;
                let len = self.i32()?;
                if len < 0 || len > 8_192 {
                    return None;
                }
                let mut items = Vec::with_capacity(len.min(64) as usize);
                for _ in 0..len {
                    items.push(self.payload(kind, depth + 1)?);
                }
                Some(NbtValue::List(items))
            }
            10 => self.compound(depth + 1).map(NbtValue::Compound),
            11 => {
                let len = self.i32()?.max(0) as usize;
                self.bytes(len.checked_mul(4)?).map(|_| NbtValue::Other)
            }
            12 => {
                let len = self.i32()?.max(0) as usize;
                self.bytes(len.checked_mul(8)?).map(|_| NbtValue::Other)
            }
            _ => None,
        }
    }

    fn compound(&mut self, depth: usize) -> Option<HashMap<String, NbtValue>> {
        if depth > 24 {
            return None;
        }
        let mut map = HashMap::new();
        loop {
            let tag = self.u8()?;
            if tag == 0 {
                return Some(map);
            }
            let name = self.string()?;
            let value = self.payload(tag, depth + 1)?;
            map.insert(name, value);
        }
    }
}

/// Server icons from the game's own `servers.dat`, keyed like `server_key`.
///
/// Minecraft keeps the 64×64 favicon of every multiplayer entry in that gzipped
/// NBT file; the mod's favourites file only stores names and addresses.
fn read_server_icons(game_dir: &std::path::Path) -> HashMap<String, String> {
    let Ok(raw) = fs::read(game_dir.join("servers.dat")) else {
        return HashMap::new();
    };
    let mut decoder = flate2::read::GzDecoder::new(&raw[..]);
    let mut data = Vec::new();
    if decoder.read_to_end(&mut data).is_err() || data.len() > 4 * 1024 * 1024 {
        return HashMap::new();
    }

    let mut reader = NbtReader { data: &data, pos: 0 };
    if reader.u8() != Some(10) || reader.string().is_none() {
        return HashMap::new();
    }
    let Some(root) = reader.compound(0) else {
        return HashMap::new();
    };
    let Some(NbtValue::List(entries)) = root.get("servers") else {
        return HashMap::new();
    };

    let mut icons = HashMap::new();
    for entry in entries {
        let NbtValue::Compound(server) = entry else {
            continue;
        };
        let (Some(NbtValue::Str(ip)), Some(NbtValue::Str(icon))) =
            (server.get("ip"), server.get("icon"))
        else {
            continue;
        };
        if ip.trim().is_empty() || icon.is_empty() || icon.len() > 200_000 {
            continue;
        }
        icons.insert(server_key(ip), icon.clone());
    }
    icons
}

/// Servers starred in the mod's multiplayer list.
///
/// The mod and the launcher share one game directory, so the star writes
/// `config/octoclient_servers.json` and this reads it. A missing or broken file
/// simply means "no favourites", never an error in the Play screen.
#[tauri::command]
pub fn favorite_servers(app: AppHandle, state: State<'_, AppState>) -> Vec<FavoriteServer> {
    let Ok(dir) = game_config_dir(&app, &state) else {
        return Vec::new();
    };
    // Icons live next to `servers.dat` in the instance's game directory.
    let icons = active_instance_dir(&app, &state, &state.config())
        .map(|(_, game_dir)| read_server_icons(&game_dir))
        .unwrap_or_default();
    let Ok(raw) = fs::read_to_string(dir.join(FAVORITES_FILE)) else {
        return Vec::new();
    };
    if raw.len() > 64 * 1024 {
        return Vec::new();
    }
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return Vec::new();
    };
    value
        .get("servers")
        .and_then(serde_json::Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .filter_map(|entry| {
                    let address = entry
                        .get("address")
                        .and_then(serde_json::Value::as_str)?
                        .trim()
                        .to_string();
                    if address.is_empty() || address.len() > 120 {
                        return None;
                    }
                    let name = entry
                        .get("name")
                        .and_then(serde_json::Value::as_str)
                        .map(str::trim)
                        .filter(|name| !name.is_empty())
                        .unwrap_or(&address)
                        .to_string();
                    let icon = entry
                        .get("icon")
                        .and_then(serde_json::Value::as_str)
                        .map(str::trim)
                        .filter(|icon| !icon.is_empty() && icon.len() <= 200_000)
                        .map(str::to_string)
                        .or_else(|| icons.get(&server_key(&address)).cloned());
                    Some(FavoriteServer {
                        name,
                        address,
                        icon,
                    })
                })
                .take(12)
                .collect()
        })
        .unwrap_or_default()
}

/// Asks a running game to join a server; `running` tells the caller whether the
/// request was queued (game open) or the game has to be started first.
#[tauri::command]
pub fn request_game_join(
    app: AppHandle,
    state: State<'_, AppState>,
    host: String,
    port: u16,
    name: Option<String>,
) -> Result<GamePresence> {
    let host: String = host
        .trim()
        .chars()
        .filter(|character| character.is_ascii_alphanumeric() || matches!(character, '.' | '-' | '_' | ':'))
        .take(120)
        .collect();
    if host.is_empty() {
        return Err(LauncherError::Invalid("Diese Server-Adresse ist ungültig.".into()));
    }
    let presence = read_presence(&app, &state);
    let dir = game_config_dir(&app, &state)?;
    fs::create_dir_all(&dir)?;
    let payload = json!({
        "host": host,
        "port": port,
        "name": name.unwrap_or_default(),
        "at": now_ms() as u64,
    });
    fs::write(dir.join(JOIN_FILE), payload.to_string())?;
    Ok(presence)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchResult {
    pub version: String,
    pub java: String,
    pub args: Vec<String>,
    pub note: String,
    pub pid: u32,
}

#[tauri::command]
pub fn list_versions(app: AppHandle, state: State<'_, AppState>) -> Vec<InstalledVersion> {
    let config = state.config();
    match active_instance_dir(&app, &state, &config) {
        Ok((_, game_dir)) => launcher::scan_versions(&game_dir),
        Err(_) => Vec::new(),
    }
}

#[tauri::command]
pub fn build_launch_preview(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<LaunchPlan>> {
    let config = state.config();
    let Some(account) = state.auth.current() else {
        return Err(LauncherError::NotSignedIn);
    };
    let Some(token) = state.auth.access_token() else {
        return Err(LauncherError::NotSignedIn);
    };
    let Some(java) = state.java(&config) else {
        return Ok(None);
    };
    let (instance, game_dir) = active_instance_dir(&app, &state, &config)?;
    // All instances read the same content-addressed asset store.
    let assets_dir = shared_assets_dir(&app, &state, &config);

    match launcher::build_plan(
        &config,
        &account,
        &token,
        &instance.version,
        &game_dir,
        &assets_dir,
        &java,
        None,
    ) {
        Ok(plan) => Ok(Some(plan)),
        // A version that is not installed is a normal state, not an error here.
        Err(LauncherError::VersionMissing(_)) => Ok(None),
        Err(err) => Err(err),
    }
}

/// Aborts the start that is downloading or installing right now.
#[tauri::command]
pub fn cancel_launch() {
    installer::request_cancel();
}

/// Stops the Minecraft window of an instance and clears its heartbeat, so the
/// launcher switches back to "not running" at once.
#[tauri::command]
pub fn stop_instance(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: Option<String>,
) -> Result<bool> {
    let config = state.config();
    let id = instance_id.unwrap_or_else(|| config.active_instance_id.clone());
    let stopped = launcher::stop_running(&id);
    if let Ok((_, game_dir)) = instance_dir_for(&app, &state, &config, &id) {
        let _ = fs::remove_file(game_dir.join("config").join(PRESENCE_FILE));
    }
    Ok(stopped)
}

#[tauri::command]
pub async fn launch_game(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: Option<String>,
    // `host` or `host:port` to join right after the start (party button).
    server: Option<String>,
) -> Result<LaunchResult> {
    installer::begin_launch();
    let outcome = start_game(app, state, instance_id, server).await;
    // Never leak the flag into the next start or another install.
    installer::end_launch();
    outcome
}

/// Stops a start as soon as the user presses "Abbrechen".
fn ensure_not_cancelled() -> Result<()> {
    if installer::cancelled() {
        Err(LauncherError::Cancelled)
    } else {
        Ok(())
    }
}

/// The actual start; `launch_game` owns the cancellation flag around it.
async fn start_game(
    app: AppHandle,
    state: State<'_, AppState>,
    instance_id: Option<String>,
    server: Option<String>,
) -> Result<LaunchResult> {
    let config = state.config();
    let account = state.auth.current().ok_or(LauncherError::NotSignedIn)?;
    let token = state.auth.access_token().ok_or(LauncherError::NotSignedIn)?;
    // The Play screen launches the active instance; the instance window can
    // start any saved instance directly.
    let (instance, game_dir) = match instance_id.as_deref() {
        Some(id) => instance_dir_for(&app, &state, &config, id)?,
        None => active_instance_dir(&app, &state, &config)?,
    };

    if instance.mod_profile == "forge" {
        return Err(LauncherError::Message(
            "Forge wird noch nicht automatisch installiert. Stelle die Instanz auf Fabric oder Vanilla."
                .into(),
        ));
    }

    // Install missing game files (and a suitable Java runtime) before launching.
    let progress: installer::ProgressSink = {
        let handle = app.clone();
        Arc::new(move |update| {
            let _ = handle.emit("install://progress", update);
        })
    };
    let assets_dir = shared_assets_dir(&app, &state, &config);
    let installed = installer::install(
        &state.http,
        &game_dir,
        &assets_dir,
        &instance.version,
        progress.clone(),
    )
    .await?;
    ensure_not_cancelled()?;

    // Fabric needs its own profile + libraries; without it Minecraft runs
    // vanilla and silently ignores everything in the mods folder.
    let fabric = if instance.mod_profile == "fabric" {
        Some(
            installer::install_fabric(
                &state.http,
                &game_dir,
                &instance.version,
                instance.loader_version.as_deref(),
                progress.clone(),
            )
            .await?,
        )
        } else {
        None
    };
    ensure_not_cancelled()?;

    // Performance mods: a fresh Fabric instance gets ModernFix, Sodium, Lithium
    // and friends on its first start; later launches skip the check.
    if fabric.is_some() {
        // Before the performance mods: the OctoClient jar already ships Sodium,
        // Lithium and friends, and a second copy would abort the start with a
        // duplicate-mod error.
        match crate::octoclient_mod::ensure_installed(
            &state.http,
            &state.paths.data_dir,
            &game_dir,
            &instance.version,
            "fabric",
        )
        .await
        {
            Ok(Some(note)) => println!("{note}"),
            Ok(None) => {}
            Err(err) => eprintln!("octoclient mod skipped: {err}"),
        }

        ensure_not_cancelled()?;
        let _ = app.emit(
            "install://progress",
            installer::InstallProgress {
                version: instance.version.clone(),
                stage: "mods".into(),
                current: 0,
                total: performance::PERFORMANCE_MODS.len() as u64,
            },
        );
        match performance::ensure_installed(&state.http, &game_dir, &instance.version, "fabric")
            .await
        {
            Ok(outcome) if !outcome.installed.is_empty() => {
                println!("performance mods installed: {:?}", outcome.installed);
            }
            Ok(_) => {}
            Err(err) => eprintln!("performance mods skipped: {err}"),
        }

    }

    let (launch_version, display_version) = match fabric.as_ref() {
        Some(fabric) => (
            fabric.version_id.clone(),
            format!("Fabric {}", instance.version),
        ),
        None => (instance.version.clone(), instance.version.clone()),
    };

    let java = installer::ensure_java(
        &state.http,
        &game_dir,
        installed.java_major,
        installed.java_component.as_deref(),
        state.java(&config),
        progress,
    )
    .await?;
    ensure_not_cancelled()?;
    state.set_java_cache(Some(java.clone()));

    let _ = app.emit(
        "install://progress",
        installer::InstallProgress {
            version: instance.version.clone(),
            stage: "done".into(),
            current: 1,
            total: 1,
        },
    );

    let mut plan = launcher::build_plan(
        &config,
        &account,
        &token,
        &launch_version,
        &game_dir,
        &assets_dir,
        &java,
        Some(&display_version),
    )?;

    // Party join: start the game straight on the server instead of the menu.
    if let Some(server) = server
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
    {
        let (host, port) = match server.rsplit_once(':') {
            Some((host, port)) if !host.is_empty() && port.parse::<u16>().is_ok() => {
                (host.to_string(), port.to_string())
            }
            _ => (server, "25565".to_string()),
        };
        plan.args.push("--server".into());
        plan.args.push(host);
        plan.args.push("--port".into());
        plan.args.push(port);
    }

    ensure_not_cancelled()?;
    let child = launcher::spawn_game(&plan, &game_dir, config.launch.show_console)?;
    let pid = child.id();
    // Remembered so the launcher can stop this instance again.
    launcher::record_running(&instance.id, child);

    if config.launch.close_launcher {
        app.exit(0);
    }

    Ok(LaunchResult {
        version: plan.version,
        java: plan.java,
        args: plan.args,
        note: plan.note,
        pid,
    })
}
