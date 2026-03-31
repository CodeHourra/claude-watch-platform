//! Bridge → cw Unix domain socket client.

use serde_json::{json, Value};
use std::path::Path;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use tokio::time::{timeout, Duration};

const CW_SOCKET_TIMEOUT: Duration = Duration::from_secs(3);

/// Write input text to a cw process via its Unix domain socket.
pub async fn write_to_cw(socket_path: &Path, text: &str) -> Result<(), String> {
    let stream = timeout(CW_SOCKET_TIMEOUT, UnixStream::connect(socket_path))
        .await
        .map_err(|_| "connect timeout".to_string())?
        .map_err(|e| format!("connect failed: {}", e))?;

    let (reader, mut writer) = stream.into_split();
    let msg = format!("{}\n", json!({"type": "input", "text": text}));
    writer
        .write_all(msg.as_bytes())
        .await
        .map_err(|e| format!("write failed: {}", e))?;

    let mut buf_reader = BufReader::new(reader);
    let mut line = String::new();
    timeout(CW_SOCKET_TIMEOUT, buf_reader.read_line(&mut line))
        .await
        .map_err(|_| "read timeout".to_string())?
        .map_err(|e| format!("read failed: {}", e))?;

    let resp: Value = serde_json::from_str(line.trim()).map_err(|e| format!("invalid response: {}", e))?;
    if resp.get("ok").and_then(|v| v.as_bool()) == Some(true) {
        Ok(())
    } else {
        Err(resp
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown error")
            .into())
    }
}
