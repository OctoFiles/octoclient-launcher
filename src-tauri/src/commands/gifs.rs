//! GIF picker for the friends chat: one command that searches KLIPY, with an
//! empty query returning the trending GIFs.

use tauri::State;

use crate::error::Result;
use crate::gifapi::{self, GifItem};
use crate::state::AppState;

#[tauri::command]
pub async fn friends_gif_search(
    state: State<'_, AppState>,
    query: String,
    page: Option<u32>,
) -> Result<Vec<GifItem>> {
    gifapi::search(&state.http, &query, page.unwrap_or(1)).await
}
