import { useCallback, useState } from "react";
import type { AppStatus } from "../lib/tauri";

export function PairingCode({
  status,
  onRefresh,
  busy,
  refreshLabel = "刷新配对码",
}: {
  status: AppStatus | null;
  onRefresh: () => void;
  busy: boolean;
  refreshLabel?: string;
}) {
  const [copied, setCopied] = useState(false);
  const [copiedIpIdx, setCopiedIpIdx] = useState<number | null>(null);
  const raw = status?.pairingCode?.trim();
  const code = !status ? "······" : raw && raw.length >= 4 ? raw : "— — —";
  const ips = status?.lanIps ?? (status?.lanIp ? [status.lanIp] : []);

  const copyCode = useCallback(async () => {
    if (!status?.pairingCode || status.pairingCode.length < 4) return;
    try {
      await navigator.clipboard.writeText(status.pairingCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }, [status?.pairingCode]);

  const copyIp = useCallback(async (ip: string, idx: number) => {
    try {
      await navigator.clipboard.writeText(ip);
      setCopiedIpIdx(idx);
      window.setTimeout(() => setCopiedIpIdx(null), 2000);
    } catch { /* ignore */ }
  }, []);

  return (
    <div className="card">
      <h3>配对</h3>
      <p className="muted">在 iOS 上输入下方 6 位码（约 5 分钟内有效）</p>
      <div className="pairing-code">{code}</div>
      <div className="btn-row">
        <button type="button" className="btn btn-primary" onClick={copyCode} disabled={busy}>
          {copied ? "已复制" : "复制配对码"}
        </button>
        {ips.map((ip, i) => (
          <button
            key={ip}
            type="button"
            className="btn btn-ghost"
            onClick={() => copyIp(ip, i)}
            disabled={busy}
          >
            {copiedIpIdx === i ? "已复制" : `复制 ${ip}`}
          </button>
        ))}
        <button type="button" className="btn btn-ghost" onClick={onRefresh} disabled={busy}>
          {refreshLabel}
        </button>
      </div>
    </div>
  );
}
