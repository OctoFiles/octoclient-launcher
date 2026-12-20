//! GIF search for the friends chat, powered by KLIPY (<https://klipy.com>).
//!
//! The app key travels in the URL path — KLIPY expects it there. It is baked in
//! at build time from `OCTOCLIENT_KLIPY_KEY` (see `klipy.key` next to
//! `Cargo.toml`), so a shipped launcher works without any setup; the env var at
//! runtime wins while developing.

use serde::Serialize;
use serde_json::Value;

use crate::error::{LauncherError, Result};

const BASE: &str = "https://api.klipy.com/api/v1";
const PER_PAGE: &str = "24";
/// `high` keeps the results family friendly; the chat is not a browser.
const CONTENT_FILTER: &str = "high";
/// Only the formats the chat renders, so every result has a preview and a GIF.
const FORMAT_FILTER: &str = "gif,webp";

const BAKED_KEY: &str = match option_env!("OCTOCLIENT_KLIPY_KEY") {
    Some(key) => key,
    None => "",
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GifItem {
    /// KLIPY slug, stable per GIF.
    pub id: String,
    pub title: String,
    /// Small animated WebP used in the picker grid.
    pub preview: String,
    /// GIF that is put into the chat.
    pub url: String,
    pub width: u32,
    pub height: u32,
}

fn app_key() -> Result<String> {
    let runtime = std::env::var("OCTOCLIENT_KLIPY_KEY").unwrap_or_default();
    for candidate in [runtime.as_str(), BAKED_KEY] {
        let trimmed = candidate.trim();
        if !trimmed.is_empty() {
            return Ok(trimmed.to_string());
        }
    }
    Err(LauncherError::Invalid(
        "Kein KLIPY-Schlüssel hinterlegt. Kostenlos auf partner.klipy.com erstellen und in klipy.key eintragen."
            .into(),
    ))
}

/// Searches KLIPY; an empty query returns the trending GIFs.
pub async fn search(http: &reqwest::Client, query: &str, page: u32) -> Result<Vec<GifItem>> {
    let key = app_key()?;
    let term = query.trim();
    let path = if term.is_empty() {
        "gifs/trending"
    } else {
        "gifs/search"
    };

    let mut request = http
        .get(format!("{BASE}/{key}/{path}"))
        .query(&[
            ("page", page.max(1).to_string()),
            ("per_page", PER_PAGE.to_string()),
            ("content_filter", CONTENT_FILTER.to_string()),
            ("format_filter", FORMAT_FILTER.to_string()),
        ]);
    if !term.is_empty() {
        request = request.query(&[("q", term)]);
    }

    let response = request.send().await?;
    let success = response.status().is_success();
    let payload: Value = response.json().await?;
    if !success || payload.get("result").and_then(Value::as_bool) != Some(true) {
        let message = payload
            .pointer("/errors/message/0")
            .and_then(Value::as_str)
            .unwrap_or("");
        let friendly = if message.to_lowercase().contains("api key") {
            "KLIPY lehnt den Schlüssel ab. Bitte einen neuen auf partner.klipy.com erstellen und in klipy.key eintragen.".to_string()
        } else if message.is_empty() {
            "Die GIF-Suche ist gerade nicht erreichbar.".to_string()
        } else {
            format!("GIF-Suche: {message}")
        };
        return Err(LauncherError::Invalid(friendly));
    }

    Ok(parse_items(&payload))
}

fn parse_items(payload: &Value) -> Vec<GifItem> {
    payload
        .pointer("/data/data")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(parse_item).collect())
        .unwrap_or_default()
}

fn parse_item(item: &Value) -> Option<GifItem> {
    let file = item.get("file")?;
    let preview = media(file, "sm", "webp").or_else(|| media(file, "sm", "gif"))?;
    // `md` keeps a posted GIF around a few megabytes; `sm` is the safety net.
    let full = ["md", "sm", "hd"]
        .iter()
        .filter_map(|size| media(file, size, "gif"))
        .find(|entry| entry.3 <= 3_500_000)
        .or_else(|| media(file, "sm", "gif"))?;

    Some(GifItem {
        id: item
            .get("slug")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        title: item
            .get("title")
            .and_then(Value::as_str)
            .filter(|title| !title.trim().is_empty())
            .unwrap_or("GIF")
            .to_string(),
        preview: preview.0,
        url: full.0,
        width: full.1,
        height: full.2,
    })
}

/// `(url, width, height, bytes)` of one format of one size.
fn media(file: &Value, size: &str, format: &str) -> Option<(String, u32, u32, u64)> {
    let node = file.get(size)?.get(format)?;
    let raw = node.get("url")?.as_str()?.trim();
    if raw.is_empty() {
        return None;
    }
    let url = if raw.starts_with("http") {
        raw.to_string()
    } else {
        format!("https://{raw}")
    };
    let width = node.get("width").and_then(Value::as_u64).unwrap_or(0) as u32;
    let height = node.get("height").and_then(Value::as_u64).unwrap_or(0) as u32;
    let bytes = node.get("size").and_then(Value::as_u64).unwrap_or(0);
    Some((url, width, height, bytes))
}
