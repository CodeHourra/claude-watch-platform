import type { HookStatus } from "../lib/tauri";

export function HooksManager({
  hooks,
  onInstall,
  onUninstall,
  onRefresh,
  busy,
  compact,
}: {
  hooks: HookStatus | null;
  onInstall: () => void;
  onUninstall: () => void;
  onRefresh: () => void;
  busy: boolean;
  compact?: boolean;
}) {
  return (
    <div className="card">
      <h3>Hooks</h3>
      {hooks && (
        <>
          <div className="hook-line">
            <span>
              Claude <code style={{ fontSize: "0.75rem", opacity: 0.85 }}>settings.json</code>
            </span>
            <span className={hooks.claudeHooksInstalled ? "ok" : "warn"}>
              {hooks.claudeHooksInstalled ? "已安装" : "未检测到"}
            </span>
          </div>
          <div className="hook-line">
            <span>与当前 Bridge 端口一致</span>
            <span className={hooks.bridgePortMatches ? "ok" : "warn"}>
              {hooks.bridgePortMatches
                ? String(hooks.expectedPort)
                : `不一致（期望 ${hooks.expectedPort}）`}
            </span>
          </div>
        </>
      )}
      <div className="btn-row">
        <button
          type="button"
          className="btn btn-primary"
          style={{ fontSize: "0.82rem", padding: "0.45rem 0.85rem" }}
          disabled={busy}
          onClick={onInstall}
        >
          重新安装
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          style={{ fontSize: "0.82rem", padding: "0.45rem 0.85rem" }}
          disabled={busy}
          onClick={onUninstall}
        >
          卸载
        </button>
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
