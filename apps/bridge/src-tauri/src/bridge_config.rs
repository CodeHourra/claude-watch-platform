//! Persisted Bridge preferences under `~/.claude-watch/bridge-config.json`.

use crate::ingest_router::IngestPreference;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Error, ErrorKind, Result};
use std::path::PathBuf;

fn config_path() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".claude-watch")
        .join("bridge-config.json")
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BridgeConfigFile {
    #[serde(default)]
    ingest_preference: IngestPreference,
}

pub fn load_ingest_preference() -> IngestPreference {
    let path = config_path();
    let raw = match fs::read_to_string(&path) {
        Ok(s) => s,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return IngestPreference::default(),
        Err(_) => return IngestPreference::default(),
    };
    let t = raw.trim();
    if t.is_empty() {
        return IngestPreference::default();
    }
    match serde_json::from_str::<BridgeConfigFile>(t) {
        Ok(c) => c.ingest_preference,
        Err(_) => IngestPreference::default(),
    }
}

pub fn save_ingest_preference(pref: IngestPreference) -> Result<()> {
    let path = config_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let cfg = BridgeConfigFile {
        ingest_preference: pref,
    };
    let out = serde_json::to_string_pretty(&cfg)
        .map_err(|e| Error::new(ErrorKind::InvalidData, e))?;
    fs::write(&path, format!("{}\n", out))
}
