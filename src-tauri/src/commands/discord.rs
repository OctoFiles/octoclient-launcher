//! Discord Rich Presence status for the settings screen.
//!
//! The background task in `lib.rs` publishes the presence every 20 s; this
//! command performs one immediate connect so the user gets a clear yes/no
//! instead of guessing whether Discord is running and the app id is valid.

use serde::Serialize;
use tauri::State;

use crate::config::LauncherConfig;
use crate::discord::{self, Activity};
use crate::state::AppState;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordStatus {
    /// An app id is configured, so a presence is possible at all.
    pub configured: bool,
    /// Discord accepted the handshake and the activity right now.
    pub connected: bool,
    pub message: String,
}

/// Mirrors the activity the background loop publishes: the app name Discord already
/// shows, plus the current instance and Minecraft version. Kept short on purpose
/// ("OctoClient", not "OctoClient Launcher") so the card does not repeat itself.
pub fn activity_for(config: &LauncherConfig, started_at: i64) -> Activity {
    let instance = config
        .instances
        .iter()
        .find(|instance| instance.id == config.active_instance_id)
        .map(|instance| instance.name.clone())
        .unwrap_or_else(|| config.profile.version.clone());
    let state = if config.discord.show_server {
        format!("{} · {}", instance, config.profile.version)
    } else {
        format!("Minecraft {}", config.profile.version)
    };
    Activity {
        details: "OctoClient".into(),
        state,
        started_at,
    }
}

#[tauri::command]
pub fn discord_status(state: State<'_, AppState>) -> DiscordStatus {
    let config = state.config();
    let Some(app_id) = config.discord.app_id.clone() else {
        return DiscordStatus {
            configured: false,
            connected: false,
            message: "Keine Discord App-ID eingetragen – ohne ID zeigt Discord keinen Launcher-Status."
                .into(),
        };
    };
    if !config.discord.enabled {
        return DiscordStatus {
            configured: true,
            connected: false,
            message: "Rich Presence ist ausgeschaltet.".into(),
        };
    }

    // A wrong app id, a missing Discord or a rate limit is reported verbatim.
    let activity = activity_for(&config, chrono::Utc::now().timestamp());
    match discord::probe(&app_id, &activity) {
        Ok(()) => DiscordStatus {
            configured: true,
            connected: true,
            message: "Presence aktiv – Discord zeigt jetzt den Launcher.".into(),
        },
        Err(message) => DiscordStatus {
            configured: true,
            connected: false,
            message,
        },
    }
}
