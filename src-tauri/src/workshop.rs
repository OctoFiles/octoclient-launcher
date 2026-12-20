//! Read-only diagnostics: play time, disk usage and the game log.
//!
//! Nothing in here writes or deletes anything. The "Werkstatt" page uses it to
//! answer three everyday questions: how long did I actually play, how much
//! space does a profile take, and why did the game die.

use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use chrono::{DateTime, SecondsFormat, Utc};
use serde::Serialize;
use serde_json::Value;

/// Only the end of `latest.log` is read; a full log can be hundreds of MB.
const LOG_TAIL_BYTES: u64 = 2 * 1024 * 1024;
/// Safety net so a huge folder tree cannot stall the launcher forever.
const MAX_SEEN_ENTRIES: usize = 400_000;

/// Distances are stored as `<movement>_one_cm` by the game.
const DISTANCE_KEYS: [&str; 11] = [
    "minecraft:walk_one_cm",
    "minecraft:sprint_one_cm",
    "minecraft:swim_one_cm",
    "minecraft:fly_one_cm",
    "minecraft:aviate_one_cm",
    "minecraft:boat_one_cm",
    "minecraft:minecart_one_cm",
    "minecraft:horse_one_cm",
    "minecraft:strider_one_cm",
    "minecraft:pig_one_cm",
    "minecraft:happy_ghast_one_cm",
];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorldStats {
    pub world: String,
    pub play_seconds: i64,
    pub deaths: i64,
    pub mob_kills: i64,
    pub blocks_mined: i64,
    pub distance_cm: i64,
    pub modified: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayStats {
    pub directory: String,
    pub worlds: Vec<WorldStats>,
    pub play_seconds: i64,
    pub deaths: i64,
    pub mob_kills: i64,
    pub blocks_mined: i64,
    pub distance_cm: i64,
    pub last_played: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageFolder {
    pub name: String,
    pub bytes: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageEntry {
    pub instance_id: String,
    pub name: String,
    pub version: String,
    pub directory: String,
    pub exists: bool,
    pub bytes: u64,
    pub files: u64,
    pub top: Vec<StorageFolder>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogLine {
    pub level: String,
    pub text: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogView {
    pub path: String,
    pub exists: bool,
    pub lines: Vec<LogLine>,
    pub errors: usize,
    pub warns: usize,
    pub size: u64,
    pub modified: Option<String>,
}

fn stamp(time: SystemTime) -> Option<String> {
    let moment: DateTime<Utc> = time.into();
    Some(moment.to_rfc3339_opts(SecondsFormat::Secs, true))
}

fn counter(map: &Value, key: &str) -> i64 {
    map.get(key).and_then(Value::as_i64).unwrap_or(0)
}

/// Reads one `stats/<uuid>.json` file into
/// `(play_ticks, deaths, mob_kills, blocks_mined, distance_cm)`.
pub fn parse_world_stats(value: &Value) -> (i64, i64, i64, i64, i64) {
    let empty = Value::Null;
    let stats = value.get("stats").unwrap_or(&empty);
    let custom = stats.get("minecraft:custom").unwrap_or(&empty);
    // `play_time` replaced `play_one_minute`, both count ticks.
    let play = counter(custom, "minecraft:play_time").max(counter(custom, "minecraft:play_one_minute"));
    let deaths = counter(custom, "minecraft:deaths");
    let mob_kills = counter(custom, "minecraft:mob_kills");
    let distance = DISTANCE_KEYS
        .iter()
        .map(|key| counter(custom, key))
        .sum::<i64>();
    let mined = stats
        .get("minecraft:mined")
        .and_then(Value::as_object)
        .map(|blocks| blocks.values().filter_map(Value::as_i64).sum::<i64>())
        .unwrap_or(0);
    (play, deaths, mob_kills, mined, distance)
}

/// Every world of a profile with its local player statistics.
///
/// Statistics live per world (`saves/<world>/stats/<uuid>.json`), so all files
/// of one world are summed up: a shared PC then shows every player's progress.
pub fn play_stats(directory: &Path) -> PlayStats {
    let mut worlds: Vec<WorldStats> = Vec::new();
    if let Ok(entries) = fs::read_dir(directory.join("saves")) {
        for entry in entries.flatten() {
            let world_dir = entry.path();
            if !world_dir.is_dir() {
                continue;
            }
            let world = entry.file_name().to_string_lossy().to_string();
            let (mut play, mut deaths, mut kills, mut mined, mut distance) = (0, 0, 0, 0, 0);
            let mut modified: Option<SystemTime> = None;
            if let Ok(files) = fs::read_dir(world_dir.join("stats")) {
                for file in files.flatten() {
                    let path = file.path();
                    if path.extension().and_then(|value| value.to_str()) != Some("json") {
                        continue;
                    }
                    let Ok(raw) = fs::read(&path) else { continue };
                    let Ok(value) = serde_json::from_slice::<Value>(&raw) else {
                        continue;
                    };
                    let (a, b, c, d, e) = parse_world_stats(&value);
                    play += a;
                    deaths += b;
                    kills += c;
                    mined += d;
                    distance += e;
                    if let Ok(meta) = file.metadata() {
                        if let Ok(time) = meta.modified() {
                            modified = Some(modified.map_or(time, |current| current.max(time)));
                        }
                    }
                }
            }
            worlds.push(WorldStats {
                world,
                // Ticks are 1/20 s.
                play_seconds: play / 20,
                deaths,
                mob_kills: kills,
                blocks_mined: mined,
                distance_cm: distance,
                modified: modified.and_then(stamp),
            });
        }
    }
    worlds.sort_by(|a, b| b.play_seconds.cmp(&a.play_seconds));

    PlayStats {
        directory: directory.to_string_lossy().to_string(),
        play_seconds: worlds.iter().map(|world| world.play_seconds).sum(),
        deaths: worlds.iter().map(|world| world.deaths).sum(),
        mob_kills: worlds.iter().map(|world| world.mob_kills).sum(),
        blocks_mined: worlds.iter().map(|world| world.blocks_mined).sum(),
        distance_cm: worlds.iter().map(|world| world.distance_cm).sum(),
        last_played: worlds.iter().filter_map(|world| world.modified.clone()).max(),
        worlds,
    }
}

/// Size and file count of a folder tree; symlinks are never followed.
pub fn folder_usage(root: &Path) -> (u64, u64) {
    let mut bytes = 0u64;
    let mut files = 0u64;
    let mut seen = 0usize;
    let mut stack: Vec<PathBuf> = vec![root.to_path_buf()];
    while let Some(directory) = stack.pop() {
        let Ok(entries) = fs::read_dir(&directory) else {
            continue;
        };
        for entry in entries.flatten() {
            seen += 1;
            if seen > MAX_SEEN_ENTRIES {
                return (bytes, files);
            }
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_symlink() {
                continue;
            }
            if kind.is_dir() {
                stack.push(entry.path());
            } else if let Ok(meta) = entry.metadata() {
                bytes += meta.len();
                files += 1;
            }
        }
    }
    (bytes, files)
}

/// The biggest direct subfolders, so a 20 GB profile says *where* it hurts.
pub fn top_folders(root: &Path, limit: usize) -> Vec<StorageFolder> {
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut folders: Vec<StorageFolder> = entries
        .flatten()
        .filter(|entry| entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false))
        .map(|entry| {
            let (bytes, _) = folder_usage(&entry.path());
            StorageFolder {
                name: entry.file_name().to_string_lossy().to_string(),
                bytes,
            }
        })
        .filter(|folder| folder.bytes > 0)
        .collect();
    folders.sort_by(|a, b| b.bytes.cmp(&a.bytes));
    folders.truncate(limit);
    folders
}

/// `error`, `warn`, `trace` (stack frames) or `info` for one log line.
pub fn level_for(line: &str) -> &'static str {
    let trimmed = line.trim_start();
    if trimmed.starts_with("Caused by:") {
        return "error";
    }
    if trimmed.starts_with("at ") || trimmed.starts_with("... ") {
        return "trace";
    }
    if line.contains("/FATAL]") || line.contains("/ERROR]") {
        return "error";
    }
    if line.contains("/WARN]") || line.contains("/WARNING]") {
        return "warn";
    }
    if line.contains("Exception") || line.contains("Error: ") {
        return "error";
    }
    "info"
}

/// The last `want` lines of a log file, with their severity.
pub fn read_log(path: &Path, want: usize) -> LogView {
    let mut view = LogView {
        path: path.to_string_lossy().to_string(),
        exists: false,
        lines: Vec::new(),
        errors: 0,
        warns: 0,
        size: 0,
        modified: None,
    };
    let Ok(file) = fs::File::open(path) else {
        return view;
    };
    let Ok(meta) = file.metadata() else {
        return view;
    };
    view.exists = true;
    view.size = meta.len();
    view.modified = meta.modified().ok().and_then(stamp);

    let mut file = file;
    let start = view.size.saturating_sub(LOG_TAIL_BYTES);
    if file.seek(SeekFrom::Start(start)).is_err() {
        return view;
    }
    let mut buffer = Vec::new();
    if file.read_to_end(&mut buffer).is_err() {
        return view;
    }
    let text = String::from_utf8_lossy(&buffer);
    let mut lines: Vec<&str> = text.lines().collect();
    // Starting mid-file leaves one broken line at the top.
    if start > 0 && !lines.is_empty() {
        lines.remove(0);
    }
    let slice = &lines[lines.len().saturating_sub(want)..];
    for line in slice {
        let level = level_for(line);
        if level == "error" {
            view.errors += 1;
        } else if level == "warn" {
            view.warns += 1;
        }
        view.lines.push(LogLine {
            level: level.to_string(),
            text: line.to_string(),
        });
    }
    view
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_vanilla_stats() {
        let value = json!({
            "stats": {
                "minecraft:custom": {
                    "minecraft:play_time": 72_000,
                    "minecraft:deaths": 3,
                    "minecraft:mob_kills": 41,
                    "minecraft:walk_one_cm": 1_000,
                    "minecraft:sprint_one_cm": 500
                },
                "minecraft:mined": { "minecraft:stone": 120, "minecraft:dirt": 30 }
            }
        });
        assert_eq!(parse_world_stats(&value), (72_000, 3, 41, 150, 1_500));
    }

    #[test]
    fn old_stats_files_still_count() {
        let value = json!({
            "stats": { "minecraft:custom": { "minecraft:play_one_minute": 1_200 } }
        });
        let (play, _, _, _, _) = parse_world_stats(&value);
        assert_eq!(play, 1_200);
    }

    #[test]
    fn classifies_log_lines() {
        assert_eq!(level_for("[12:00:00] [main/INFO]: hello"), "info");
        assert_eq!(level_for("[12:00:00] [main/WARN]: slow"), "warn");
        assert_eq!(level_for("[12:00:00] [Render thread/ERROR]: boom"), "error");
        assert_eq!(level_for("\tat net.minecraft.Client.run(Client.java:1)"), "trace");
        assert_eq!(level_for("Caused by: java.lang.NullPointerException"), "error");
        assert_eq!(level_for("[12:00:00] [main/INFO]: java.lang.Exception in thread"), "error");
    }

    #[test]
    fn reads_only_the_tail() {
        let dir = std::env::temp_dir().join(format!("octoclient-log-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("latest.log");
        let text: String = (1..=5)
            .map(|index| format!("[12:00:0{index}] [main/INFO]: line {index}\n"))
            .collect();
        fs::write(&path, text).unwrap();
        let view = read_log(&path, 2);
        assert!(view.exists);
        assert_eq!(view.lines.len(), 2);
        assert_eq!(view.lines[1].text, "[12:00:05] [main/INFO]: line 5");
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn missing_log_is_not_an_error() {
        let view = read_log(Path::new("definitely-not-here/latest.log"), 10);
        assert!(!view.exists);
        assert!(view.lines.is_empty());
    }

    #[test]
    fn measures_a_folder_tree() {
        let dir = std::env::temp_dir().join(format!("octoclient-usage-{}", std::process::id()));
        let nested = dir.join("mods");
        fs::create_dir_all(&nested).unwrap();
        fs::write(dir.join("a.txt"), b"12345").unwrap();
        fs::write(nested.join("b.txt"), b"123").unwrap();
        let (bytes, files) = folder_usage(&dir);
        assert_eq!(files, 2);
        assert_eq!(bytes, 8);
        assert_eq!(top_folders(&dir, 3)[0].name, "mods");
        fs::remove_dir_all(&dir).ok();
    }
}
