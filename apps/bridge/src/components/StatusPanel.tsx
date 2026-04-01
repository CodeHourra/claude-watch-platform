import type { AppStatus } from "../lib/tauri";
import { shortBridgeId } from "../lib/format";

type IngestPref = "pty" | "hooks";

export function StatusPanel({
  status,
  busy,
  onSetIngestPreference,
}: {
  status: AppStatus | null;
  busy?: boolean;
  onSetIngestPreference?: (value: IngestPref) => void | Promise<void>;
}) {
  if (!status) {
    return (
      <div className="card">
        <p className="muted" style={{ margin: 0 }}>
          加载中…
        </p>
      </div>
    );
  }
  const connected = status.bridgeState === "connected";
  return (
    <div className="card">
      <div className="card-head">
        <h3>连接状态</h3>
        <span className={connected ? "badge dot" : "badge badge-muted"}>
          {connected ? "已连接" : "空闲"}
        </span>
      </div>
      <dl className="meta-row">
        <dt>监听端口</dt>
        <dd>{status.port}</dd>
        <dt>Bridge ID</dt>
        <dd title={status.bridgeId}>{shortBridgeId(status.bridgeId)}</dd>
        <dt>SSE 客户端</dt>
        <dd>{status.sseClients}</dd>
        <dt>待处理权限</dt>
        <dd>{status.pendingPermissions}</dd>
        <dt>数据源</dt>
        <dd style={{ margin: 0 }}>
          <div className="ingest-toggle" role="group" aria-label="数据源 PTY 或 Hooks">
            <button
              type="button"
              className={`ingest-toggle-btn${status.ingestPreference === "pty" ? " active" : ""}`}
              disabled={busy || !onSetIngestPreference}
              onClick={() => void onSetIngestPreference?.("pty")}
            >
              PTY
            </button>
            <button
              type="button"
              className={`ingest-toggle-btn${status.ingestPreference === "hooks" ? " active" : ""}`}
              disabled={busy || !onSetIngestPreference}
              onClick={() => void onSetIngestPreference?.("hooks")}
            >
              Hooks
            </button>
          </div>
          {!status.hooksInstalled && status.ingestPreference === "hooks" && (
            <span className="muted" style={{ display: "block", marginTop: 6, fontSize: 12 }}>
              Hooks 未安装，移动端可能收不到 Hook 事件
            </span>
          )}
        </dd>
      </dl>
      {status.degradedReason ? (
        <p className="muted" style={{ margin: "8px 0 0", fontSize: 13 }}>
          提示: {status.degradedReason}
        </p>
      ) : null}
    </div>
  );
}
