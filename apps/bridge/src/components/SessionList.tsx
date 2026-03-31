import type { SessionSnapshot } from "../lib/tauri";
import { sessionStateLabel } from "../lib/format";

export function SessionList({ sessions }: { sessions: SessionSnapshot[] }) {
  return (
    <div className="card">
      <h3>会话</h3>
      {sessions.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          暂无会话
        </p>
      ) : (
        sessions.map((s) => (
          <div key={s.id} className="session-item">
            <span className={`agent-pill${s.agent === "codex" ? " codex" : ""}`}>{s.agent}</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 600 }}>{s.folderName}</div>
              <div
                style={{
                  fontSize: "0.78rem",
                  color: "var(--text2)",
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
                title={s.cwd}
              >
                {s.cwd}
              </div>
            </div>
            <span
              style={{
                fontSize: "0.75rem",
                fontWeight: 600,
                color: s.state === "running" ? "var(--ok)" : "var(--text2)",
                flexShrink: 0,
              }}
            >
              {sessionStateLabel(s.state)}
            </span>
          </div>
        ))
      )}
    </div>
  );
}
