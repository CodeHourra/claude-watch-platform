import type { AppStatus } from "../lib/tauri";
import { shortBridgeId } from "../lib/format";

export function StatusPanel({ status }: { status: AppStatus | null }) {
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
      </dl>
    </div>
  );
}
