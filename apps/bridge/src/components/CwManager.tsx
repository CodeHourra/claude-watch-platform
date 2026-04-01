import type { CwInstallStatus } from "../lib/tauri";

export function CwManager({
  cw,
  onInstall,
  onUninstall,
  onRefresh,
  busy,
  compact,
}: {
  cw: CwInstallStatus | null;
  onInstall: () => void;
  onUninstall: () => void;
  onRefresh: () => void;
  busy: boolean;
  compact?: boolean;
}) {
  return (
    <div className="card">
      <h3>CW Proxy</h3>
      {cw && (
        <>
          <div className="hook-line">
            <span>安装状态</span>
            <span className={cw.installed ? "ok" : "warn"}>
              {cw.installed ? "已安装" : "未安装"}
            </span>
          </div>
          {cw.installed && cw.path && (
            <div className="hook-line">
              <span>路径</span>
              <code style={{ fontSize: "0.75rem", opacity: 0.85 }}>{cw.path}</code>
            </div>
          )}
        </>
      )}
      <p style={{ fontSize: "0.78rem", opacity: 0.7, margin: "0.4rem 0" }}>
        <code>cw</code> 是 PTY 代理，用于在终端中运行 <code>cw claude</code>、<code>cw codex</code> 或 <code>cw gemini</code>，使 Bridge 能远程注入输入并转发终端输出。
      </p>
      <div className="btn-row">
        <button
          type="button"
          className="btn btn-primary"
          style={{ fontSize: "0.82rem", padding: "0.45rem 0.85rem" }}
          disabled={busy}
          onClick={onInstall}
        >
          {cw?.installed ? "重新安装" : "安装"}
        </button>
        {cw?.installed && (
          <button
            type="button"
            className="btn btn-ghost"
            style={{ fontSize: "0.82rem", padding: "0.45rem 0.85rem" }}
            disabled={busy}
            onClick={onUninstall}
          >
            卸载
          </button>
        )}
        {!compact && (
          <button
            type="button"
            className="btn btn-ghost"
            style={{ fontSize: "0.82rem", padding: "0.45rem 0.85rem" }}
            disabled={busy}
            onClick={onRefresh}
          >
            刷新状态
          </button>
        )}
      </div>
    </div>
  );
}
