//! Minimal Discord Rich Presence over the local IPC pipe.
//!
//! Discord exposes a small framed JSON protocol on `discord-ipc-0..9` (named
//! pipes on Windows, unix sockets elsewhere).
//!
//! Important: Discord clears the activity as soon as the IPC connection closes.
//! A connect/send/disconnect cycle therefore shows the presence for a blink and
//! then nothing. The session below stays open for the whole app lifetime and is
//! reused for every update; a broken connection (Discord restarted) is detected
//! and replaced automatically.
//!
//! The activity carries text only. Discord falls back to the application name and
//! the App Icon uploaded in the developer portal, so friends see "OctoClient"
//! with the launcher logo. A custom art asset would have to exist in the portal
//! first; a key that is not there is dropped silently.

use std::io::{Read, Write};
use std::sync::Mutex;

use serde_json::{json, Value};

#[derive(Debug, Clone)]
pub struct Activity {
    pub details: String,
    pub state: String,
    pub started_at: i64,
}

trait ReadWrite: Read + Write + Send {}
impl<T: Read + Write + Send> ReadWrite for T {}

/// Optional art asset with the launcher logo. Uploaded images live under
/// "Rich Presence -> Art Assets" in the Discord developer portal and are
/// addressed by their lowercase key.
const LOGO_ASSET: &str = "logo";

const OP_HANDSHAKE: u32 = 0;
const OP_FRAME: u32 = 1;
const OP_CLOSE: u32 = 2;
const OP_PING: u32 = 3;
const OP_PONG: u32 = 4;

#[cfg(windows)]
fn connect() -> Option<Box<dyn ReadWrite>> {
    for index in 0..10 {
        let path = format!(r"\\.\pipe\discord-ipc-{index}");
        if let Ok(file) = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(path)
        {
            return Some(Box::new(file));
        }
    }
    None
}

#[cfg(not(windows))]
fn connect() -> Option<Box<dyn ReadWrite>> {
    use std::os::unix::net::UnixStream;

    // Flatpak Discord exposes its socket inside the app-specific runtime
    // directory; a native install uses the runtime directory directly.
    let mut bases = Vec::new();
    if let Ok(dir) = std::env::var("XDG_RUNTIME_DIR") {
        bases.push(dir.clone());
        bases.push(format!("{dir}/app/com.discordapp.Discord"));
        bases.push(format!("{dir}/snap.discord"));
    }
    bases.push("/tmp".into());

    for base in bases {
        for index in 0..10 {
            let path = format!("{base}/discord-ipc-{index}");
            if let Ok(stream) = UnixStream::connect(path) {
                return Some(Box::new(stream));
            }
        }
    }
    None
}

fn write_frame(stream: &mut dyn ReadWrite, op: u32, body: &[u8]) -> std::io::Result<()> {
    stream.write_all(&op.to_le_bytes())?;
    stream.write_all(&(body.len() as u32).to_le_bytes())?;
    stream.write_all(body)?;
    stream.flush()
}

fn read_frame(stream: &mut dyn ReadWrite) -> std::io::Result<(u32, Vec<u8>)> {
    let mut header = [0u8; 8];
    stream.read_exact(&mut header)?;
    let op = u32::from_le_bytes([header[0], header[1], header[2], header[3]]);
    let length = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
    if length > 65_536 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "Discord frame too large",
        ));
    }
    let mut body = vec![0u8; length];
    stream.read_exact(&mut body)?;
    Ok((op, body))
}

/// One open IPC connection with a completed handshake.
struct Session {
    client_id: String,
    stream: Box<dyn ReadWrite>,
    nonce: u64,
}

impl Session {
    fn open(client_id: &str) -> Result<Session, String> {
        let Some(stream) = connect() else {
            return Err("Discord läuft nicht (kein discord-ipc-Socket gefunden).".into());
        };
        let mut session = Session {
            client_id: client_id.to_string(),
            stream,
            nonce: 0,
        };
        session
            .request(OP_HANDSHAKE, &json!({ "v": 1, "client_id": client_id }))
            .map_err(|error| format!("Discord hat die App-ID abgelehnt: {error}"))?;
        Ok(session)
    }

    /// Sends one frame and waits for the matching reply. Discord's keepalive
    /// pings are answered inline so they never get mistaken for a reply.
    fn request(&mut self, op: u32, payload: &Value) -> Result<Value, String> {
        let body = serde_json::to_vec(payload)
            .map_err(|error| format!("Discord-IPC Fehler: {error}"))?;
        write_frame(&mut *self.stream, op, &body)
            .map_err(|error| format!("Discord-IPC antwortet nicht: {error}"))?;
        loop {
            let (reply_op, reply_body) = read_frame(&mut *self.stream)
                .map_err(|error| format!("Discord-IPC antwortet nicht: {error}"))?;
            match reply_op {
                OP_PING => {
                    write_frame(&mut *self.stream, OP_PONG, &reply_body)
                        .map_err(|error| format!("Discord-IPC antwortet nicht: {error}"))?;
                    continue;
                }
                OP_CLOSE => {
                    return Err(format!(
                        "Discord hat die Verbindung geschlossen: {}",
                        String::from_utf8_lossy(&reply_body)
                    ));
                }
                _ => {}
            }
            let Ok(reply) = serde_json::from_slice::<Value>(&reply_body) else {
                continue;
            };
            if reply.get("evt").and_then(Value::as_str) == Some("ERROR") {
                let message = reply
                    .get("data")
                    .and_then(|data| data.get("message"))
                    .and_then(Value::as_str)
                    .unwrap_or("unbekannter Fehler");
                return Err(message.to_string());
            }
            return Ok(reply);
        }
    }

    /// Sends the activity with the logo asset. Discord drops an unknown asset key
    /// without any error, so the reply is checked: when the image did not survive,
    /// the activity is sent again without assets and Discord falls back to the App
    /// Icon from the developer portal.
    fn set(&mut self, activity: &Activity) -> Result<(), String> {
        if self.send(activity, true)? {
            return Ok(());
        }
        self.send(activity, false).map(|_| ())
    }

    /// Returns whether Discord kept the large image.
    fn send(&mut self, activity: &Activity, with_asset: bool) -> Result<bool, String> {
        self.nonce += 1;
        let mut payload = json!({
            "cmd": "SET_ACTIVITY",
            "nonce": self.nonce.to_string(),
            "args": {
                "pid": std::process::id(),
                "activity": {
                    // 5 = "Competing". Discord sorts custom status > competing >
                    // streaming > playing > listening/watching, so this keeps the
                    // launcher above other running apps instead of below them.
                    "type": 5,
                    "details": activity.details,
                    "state": activity.state,
                    "timestamps": { "start": activity.started_at },
                }
            }
        });
        if with_asset {
            payload["args"]["activity"]["assets"] = json!({
                "large_image": LOGO_ASSET,
                "large_text": activity.details,
            });
        }
        let reply = self.request(OP_FRAME, &payload)?;
        let kept = reply
            .get("data")
            .and_then(|data| data.get("assets"))
            .and_then(|assets| assets.get("large_image"))
            .is_some();
        Ok(kept)
    }

    fn clear(&mut self) -> Result<(), String> {
        self.nonce += 1;
        let payload = json!({
            "cmd": "SET_ACTIVITY",
            "nonce": self.nonce.to_string(),
            "args": { "pid": std::process::id(), "activity": Value::Null }
        });
        self.request(OP_FRAME, &payload).map(|_| ())
    }
}

/// The connection lives as long as the process, so the presence stays visible.
static SESSION: Mutex<Option<Session>> = Mutex::new(None);

fn lock() -> std::sync::MutexGuard<'static, Option<Session>> {
    SESSION.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Sends one update over the open connection, or opens a new one when Discord
/// was not running, restarted, or a different app id was configured.
fn update(client_id: &str, activity: Option<&Activity>) -> Result<(), String> {
    let client_id = client_id.trim();
    if client_id.is_empty() {
        return Err("Keine Discord App-ID eingetragen.".into());
    }
    let mut guard = lock();
    if let Some(session) = guard.as_mut() {
        let same_id = session.client_id == client_id;
        let sent = match activity {
            Some(activity) => session.set(activity),
            None => session.clear(),
        };
        if same_id && sent.is_ok() {
            return Ok(());
        }
        // Dead connection or new app id: drop it and start over.
        *guard = None;
    }
    let Some(activity) = activity else {
        // Nothing to clear without a connection.
        return Ok(());
    };
    let mut session = Session::open(client_id)?;
    session.set(activity)?;
    *guard = Some(session);
    Ok(())
}

/// One update with a readable error for the settings screen.
pub fn probe(client_id: &str, activity: &Activity) -> Result<(), String> {
    update(client_id, Some(activity))
}

/// Sends one SET_ACTIVITY frame. Returns `false` when Discord is not reachable.
pub fn set_activity(client_id: &str, activity: &Activity) -> bool {
    update(client_id, Some(activity)).is_ok()
}

/// Removes the presence, e.g. when the user turns the feature off.
pub fn clear(client_id: &str) {
    let _ = update(client_id, None);
}
