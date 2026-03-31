//! Pairing code + session token (matches Node bridge).

use crate::state::{
    BridgeInner, BridgeState, PAIRING_CODE_TTL_MS, RATE_LIMIT_MAX_ATTEMPTS, RATE_LIMIT_WINDOW_MS,
};
use rand::Rng;
use rand::RngCore;
use serde_json::json;

fn now_ms() -> u64 {
    chrono::Utc::now().timestamp_millis() as u64
}

pub fn generate_pairing_code(inner: &mut BridgeInner) -> String {
    let code = rand::thread_rng().gen_range(0..1_000_000);
    let s = format!("{:06}", code);
    inner.pairing_code = Some(s.clone());
    inner.pairing_expires_at_ms = now_ms() + PAIRING_CODE_TTL_MS;
    s
}

pub fn generate_session_token(inner: &mut BridgeInner) -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    let token = hex::encode(&bytes);
    inner.session_token = Some(token.clone());
    token
}

// simple hex for token
mod hex {
    pub fn encode(bytes: &[u8]) -> String {
        const HEX: &[u8; 16] = b"0123456789abcdef";
        let mut s = String::with_capacity(bytes.len() * 2);
        for &b in bytes {
            s.push(HEX[(b >> 4) as usize] as char);
            s.push(HEX[(b & 0xf) as usize] as char);
        }
        s
    }
}

pub fn is_rate_limited(inner: &mut BridgeInner) -> bool {
    let now = now_ms();
    if now.saturating_sub(inner.rate_limit_window_start_ms) > RATE_LIMIT_WINDOW_MS {
        inner.rate_limit_attempts = 0;
        inner.rate_limit_window_start_ms = now;
    }
    inner.rate_limit_attempts >= RATE_LIMIT_MAX_ATTEMPTS
}

pub fn record_rate_limit_attempt(inner: &mut BridgeInner) {
    let now = now_ms();
    if now.saturating_sub(inner.rate_limit_window_start_ms) > RATE_LIMIT_WINDOW_MS {
        inner.rate_limit_attempts = 0;
        inner.rate_limit_window_start_ms = now;
    }
    inner.rate_limit_attempts += 1;
}

pub fn require_auth(inner: &BridgeInner, auth_header: Option<&str>) -> bool {
    let Some(auth) = auth_header else {
        return false;
    };
    let Some(rest) = auth.strip_prefix("Bearer ") else {
        return false;
    };
    let Some(tok) = &inner.session_token else {
        return false;
    };
    rest == tok
}

/// Ensure a valid pairing code exists; returns current code.
pub async fn ensure_pairing_code(state: &BridgeState) -> String {
    let mut inner = state.inner.write().await;
    let now = now_ms();
    if inner.pairing_code.is_none() || now > inner.pairing_expires_at_ms {
        return generate_pairing_code(&mut inner);
    }
    inner.pairing_code.clone().unwrap()
}

pub async fn get_pairing_code_or_empty(state: &BridgeState) -> String {
    let inner = state.inner.read().await;
    inner.pairing_code.clone().unwrap_or_default()
}

/// On successful pair: token, clear pairing, set connected, SSE event.
pub async fn complete_pairing(state: &BridgeState, code: &str) -> Result<String, PairingError> {
    let mut inner = state.inner.write().await;
    if is_rate_limited(&mut inner) {
        return Err(PairingError::RateLimited);
    }
    record_rate_limit_attempt(&mut inner);

    if code.trim().is_empty() {
        return Err(PairingError::BadRequest);
    }

    let now = now_ms();
    if now > inner.pairing_expires_at_ms {
        generate_pairing_code(&mut inner);
        return Err(PairingError::Expired);
    }

    if inner.pairing_code.as_deref() != Some(code.trim()) {
        return Err(PairingError::InvalidCode);
    }

    let token = generate_session_token(&mut inner);
    inner.pairing_code = None;
    inner.pairing_expires_at_ms = 0;
    inner.bridge_state = "connected".into();

    drop(inner);
    state.sse.push(
        "session",
        json!({ "state": "connected" }),
        None,
    );
    Ok(token)
}

#[derive(Debug)]
pub enum PairingError {
    RateLimited,
    BadRequest,
    Expired,
    InvalidCode,
}
