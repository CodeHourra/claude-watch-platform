import type { AppStatus } from "../lib/tauri";
import { PairingCode } from "./PairingCode";

export function PairingFocus({
  status,
  onRefreshPairing,
  busy,
}: {
  status: AppStatus | null;
  onRefreshPairing: () => void;
  busy: boolean;
}) {
  const idle = !status || status.bridgeState !== "connected";

  return (
    <div className="pairing-focus">
      {idle && (
        <div className="pairing-hero">
          <div className="pairing-hero-badge">
            <span className="badge dot">服务运行中</span>
          </div>
          <h2 className="pairing-hero-title">与 iPhone 配对</h2>
          <p className="pairing-hero-desc">打开 Claude Watch，选择本机 Bridge，输入下方配对码。</p>
        </div>
      )}
      {!idle && (
        <p className="pairing-done">已与手机配对，可继续在 Claude Watch 中操作。</p>
      )}
      <PairingCode
        status={status}
        onRefresh={onRefreshPairing}
        busy={busy}
        refreshLabel={idle ? "刷新" : "刷新配对码"}
      />
      {idle && (
        <div className="pairing-hint-card">
          <strong>提示</strong> · 手机与 Mac 需在同一 Wi‑Fi。若未发现设备，可在 App 中手动输入 Mac 的局域网 IP 与端口{" "}
          <strong>{status?.port ?? 7860}</strong>（若占用会自动递增）。
        </div>
      )}
    </div>
  );
}
