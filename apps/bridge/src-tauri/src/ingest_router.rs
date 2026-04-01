//! Narrative SSE gating: single- vs dual-capability (see spec §3.1).

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum IngestPreference {
    #[default]
    Pty,
    Hooks,
}

impl IngestPreference {
    pub fn from_str(s: &str) -> Option<Self> {
        match s.to_ascii_lowercase().as_str() {
            "pty" => Some(Self::Pty),
            "hooks" => Some(Self::Hooks),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pty => "pty",
            Self::Hooks => "hooks",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum IngestSource {
    Hook,
    PtyOrCw,
}

/// When both PTY/cw and HTTP hooks are **capable** for the session, only the preferred source
/// may emit narrative SSE. Otherwise all narrative events from the only capable side are allowed.
pub fn narrative_sse_allowed(
    pref: IngestPreference,
    hooks_installed: bool,
    pty_path_capable: bool,
    source: IngestSource,
) -> bool {
    let dual_capability = pty_path_capable && hooks_installed;
    if !dual_capability {
        return true;
    }
    matches!(
        (pref, source),
        (IngestPreference::Pty, IngestSource::PtyOrCw)
            | (IngestPreference::Hooks, IngestSource::Hook)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn single_capability_always_allows() {
        for pref in [IngestPreference::Pty, IngestPreference::Hooks] {
            for src in [IngestSource::Hook, IngestSource::PtyOrCw] {
                assert!(narrative_sse_allowed(pref, false, true, src));
                assert!(narrative_sse_allowed(pref, true, false, src));
                assert!(narrative_sse_allowed(pref, false, false, src));
            }
        }
    }

    #[test]
    fn dual_pref_pty_allows_only_pty_source() {
        assert!(narrative_sse_allowed(
            IngestPreference::Pty,
            true,
            true,
            IngestSource::PtyOrCw
        ));
        assert!(!narrative_sse_allowed(
            IngestPreference::Pty,
            true,
            true,
            IngestSource::Hook
        ));
    }

    #[test]
    fn dual_pref_hooks_allows_only_hook_source() {
        assert!(narrative_sse_allowed(
            IngestPreference::Hooks,
            true,
            true,
            IngestSource::Hook
        ));
        assert!(!narrative_sse_allowed(
            IngestPreference::Hooks,
            true,
            true,
            IngestSource::PtyOrCw
        ));
    }
}
