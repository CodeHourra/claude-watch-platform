import { useEffect, useState } from "react";
import type { AppStatus } from "../lib/tauri";

const MAX = 80;

export function EventLog({ status }: { status: AppStatus | null }) {
  const [lines, setLines] = useState<string[]>([]);

  useEffect(() => {
    if (!status) return;
    const ts = new Date().toISOString().slice(11, 19);
    const line = `[${ts}] port=${status.port} sse=${status.sseClients} buf=${status.eventBufferSize} perm=${status.pendingPermissions} state=${status.bridgeState}`;
    setLines((prev) => [...prev.slice(-(MAX - 1)), line]);
  }, [status]);

  return (
    <div className="card card-flex">
      <h3>活动</h3>
      <p className="muted">轮询摘要（非完整 SSE）</p>
      <pre className="log-preview">{lines.join("\n") || "—"}</pre>
    </div>
  );
}
