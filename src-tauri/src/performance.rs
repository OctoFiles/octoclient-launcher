//! Curated performance mods for Fabric instances.
//!
//! The list is deliberately short: only mods with a clear, measurable effect and
//! an active Fabric build. Everything comes from Modrinth with the instance's
//! Minecraft version and loader applied, so a mod without a build for the chosen
//! version is skipped instead of breaking the launch.
//!
//! `.performance-mods.json` remembers what was handled for the current version:
//! deleting a mod in the launcher is a real opt-out and it is not reinstalled on
//! the next start.

use std::collections::BTreeSet;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::instances::{self, ContentEntry, ContentManifest};
use crate::modrinth;
use crate::storage;

/// Modrinth slug plus a filename hint used to detect a mod that is already
/// installed (by the player or by hand).
///
/// Order matters: startup wins first, then memory, then frame rate.
pub const PERFORMANCE_MODS: [(&str, &str); 10] = [
    // Shortens mod loading and start-up the most.
    ("modernfix", "modernfix"),
    // Rendering; the single biggest frame-rate gain.
    ("sodium", "sodium"),
    // Game logic and ticking.
    ("lithium", "lithium"),
    // Heap usage, fewer GC pauses.
    ("ferrite-core", "ferritecore"),
    // Network stack.
    ("krypton", "krypton"),
    // Immediate-mode rendering (HUD, text, maps).
    ("immediatelyfast", "immediatelyfast"),
    // Skips rendering of invisible entities.
    ("entityculling", "entityculling"),
    // Fabric API: what most mods build on, so it belongs to every Fabric instance.
    ("fabric-api", "fabric-api"),
    // In-game mod list with toggles – makes the installed mods visible.
    ("modmenu", "modmenu"),
    // World load: spawn chunks are not pulled in up front.
    ("ksyxis", "ksyxis"),
];

const STATE_FILE: &str = ".performance-mods.json";

#[derive(Debug, Default, Serialize, Deserialize)]
struct State {
    /// Minecraft version the list was processed for.
    #[serde(default)]
    mc: String,
    /// Slugs that are done or were deliberately left out.
    #[serde(default)]
    handled: BTreeSet<String>,
}

#[derive(Debug, Default)]
pub struct Outcome {
    pub installed: Vec<String>,
    pub skipped: Vec<String>,
}

/// Installs whatever is missing of [`PERFORMANCE_MODS`] into `dir`.
///
/// Never fails on a single mod: network problems are retried on the next launch,
/// a version without a build is remembered so it is not asked for again.
pub async fn ensure_installed(
    http: &reqwest::Client,
    dir: &Path,
    mc_version: &str,
    loader: &str,
) -> Result<Outcome> {
    instances::ensure_layout(dir)?;

    let state_path = dir.join(STATE_FILE);
    let mut state = storage::read_json::<State>(&state_path)?.unwrap_or_default();
    if state.mc != mc_version {
        state = State {
            mc: mc_version.to_string(),
            handled: BTreeSet::new(),
        };
    }

    let mut manifest = ContentManifest::load(dir)?;
    // Modpacks ship their own mod set; adding to it can break the pack.
    if !manifest.packs.is_empty() {
        return Ok(Outcome::default());
    }

    let mut present: Vec<String> = instances::snapshot(dir, &mut manifest)?
        .entries
        .into_iter()
        .map(|entry| entry.path.to_lowercase())
        .collect();

    // The OctoClient jar bundles these itself; installing a second copy from
    // Modrinth makes Fabric refuse to start (duplicate mod id).
    const BUNDLED_IN_OCTOCLIENT: [&str; 5] = [
        "sodium",
        "lithium",
        "ferrite-core",
        "krypton",
        "immediatelyfast",
    ];
    let octoclient_jar = present.iter().any(|path| path.contains("octoclient"));

    let mut outcome = Outcome::default();

    for (slug, hint) in PERFORMANCE_MODS {
        if state.handled.contains(slug) {
            continue;
        }
        if octoclient_jar && BUNDLED_IN_OCTOCLIENT.contains(&slug) {
            state.handled.insert(slug.to_string());
            continue;
        }
        // Already there (for example installed by hand): keep it, just remember.
        if present.iter().any(|path| path.contains(hint)) {
            state.handled.insert(slug.to_string());
            continue;
        }

        match modrinth::install_content(http, dir, slug, "mod", loader, mc_version).await {
            Ok(content) => {
                present.push(content.path.to_lowercase());
                instances::upsert_entry(
                    dir,
                    &mut manifest,
                    ContentEntry {
                        path: content.path,
                        kind: content.kind,
                        project_id: Some(content.project_id),
                        title: content.title,
                        icon_url: content.icon_url,
                        version_number: Some(content.version_number),
                        size: content.size,
                        enabled: true,
                    },
                )?;
                state.handled.insert(slug.to_string());
                outcome.installed.push(slug.to_string());
            }
            Err(_) => {
                // Mostly "no build for this Minecraft version yet". Not marked as
                // handled, so a mod that gains support later is picked up then.
                outcome.skipped.push(slug.to_string());
            }
        }
    }

    storage::write_json(&state_path, &state)?;
    let _ = instances::snapshot(dir, &mut manifest);
    Ok(outcome)
}
