//! Locate `claude` / `codex` binaries (same search order as Node bridge).

use std::path::PathBuf;

pub fn find_claude() -> Option<PathBuf> {
    let home = dirs::home_dir()?;
    let candidates = [
        home.join(".local/bin/claude"),
        PathBuf::from("/usr/local/bin/claude"),
        PathBuf::from("/opt/homebrew/bin/claude"),
    ];
    for c in candidates {
        if c.is_file() {
            return Some(c);
        }
    }
    which::which("claude").ok()
}

pub fn find_gemini() -> Option<PathBuf> {
    let home = dirs::home_dir()?;
    let candidates = [
        home.join(".local/bin/gemini"),
        PathBuf::from("/usr/local/bin/gemini"),
        PathBuf::from("/opt/homebrew/bin/gemini"),
    ];
    for c in candidates {
        if c.is_file() {
            return Some(c);
        }
    }
    which::which("gemini").ok()
}

pub fn find_codex() -> Option<PathBuf> {
    let home = dirs::home_dir()?;
    let candidates = [
        home.join(".local/bin/codex"),
        PathBuf::from("/usr/local/bin/codex"),
        PathBuf::from("/opt/homebrew/bin/codex"),
    ];
    for c in candidates {
        if c.is_file() {
            return Some(c);
        }
    }
    which::which("codex").ok()
}
