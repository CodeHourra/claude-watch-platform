//! Async helper: read live session + hooks state for narrative SSE gating.

use crate::hooks;
use crate::ingest_router::{IngestSource, narrative_sse_allowed};
use crate::state::BridgeState;
use std::sync::Arc;
use uuid::Uuid;

pub async fn allow_narrative_sse(
    bridge: &Arc<BridgeState>,
    session_id: Uuid,
    source: IngestSource,
) -> bool {
    let (pref, hooks_installed, pty_capable) = {
        let inner = bridge.inner.read().await;
        let pref = inner.ingest_preference;
        let hooks_installed = hooks::get_hooks_status(inner.bound_port).claude_hooks_installed;
        let pty_capable = inner
            .sessions
            .get(&session_id)
            .map(|s| s.pty.is_some() || s.cw.is_some())
            .unwrap_or(false);
        (pref, hooks_installed, pty_capable)
    };
    narrative_sse_allowed(pref, hooks_installed, pty_capable, source)
}
