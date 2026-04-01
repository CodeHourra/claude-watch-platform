import { useCallback, useEffect, useState } from "react";
import "./App.css";
import { CwManager } from "./components/CwManager";
import { EventLog } from "./components/EventLog";
import { HooksManager } from "./components/HooksManager";
import { PairingFocus } from "./components/PairingFocus";
import { SessionList } from "./components/SessionList";
import { StatusPanel } from "./components/StatusPanel";
import { api, type AppStatus, type CwInstallStatus, type HookStatus, type SessionSnapshot } from "./lib/tauri";

type TabId = "overview" | "sessions" | "hooks" | "log";

const TABS: { id: TabId; label: string }[] = [
  { id: "overview", label: "概览" },
  { id: "sessions", label: "会话" },
  { id: "hooks", label: "Hooks" },
  { id: "log", label: "日志" },
];

function App() {
  const [activeTab, setActiveTab] = useState<TabId>("overview");
  const [status, setStatus] = useState<AppStatus | null>(null);
  const [sessions, setSessions] = useState<SessionSnapshot[]>([]);
  const [hooks, setHooks] = useState<HookStatus | null>(null);
  const [cw, setCw] = useState<CwInstallStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setErr(null);
      const [st, sess, hk, cwSt] = await Promise.all([
        api.getStatus(),
        api.getSessions(),
        api.getHooksStatus(),
        api.getCwStatus(),
      ]);
      setStatus(st);
      setSessions(sess);
      setHooks(hk);
      setCw(cwSt);
    } catch (e) {
      setErr(String(e));
    }
  }, []);

  useEffect(() => {
    refresh();
    const id = window.setInterval(refresh, 2000);
    return () => window.clearInterval(id);
  }, [refresh]);

  /** 启动时确保配对码已生成（idle 下 ensure_pairing_code 幂等） */
  useEffect(() => {
    void (async () => {
      try {
        await api.getPairingCode();
        await refresh();
      } catch {
        /* 忽略 */
      }
    })();
    // 仅挂载时执行一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refreshPairing = async () => {
    setBusy(true);
    try {
      await api.getPairingCode();
      await refresh();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  const installHooks = async () => {
    setBusy(true);
    try {
      const h = await api.installHooks();
      setHooks(h);
      await refresh();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  const uninstallHooks = async () => {
    setBusy(true);
    try {
      await api.uninstallHooks();
      await refresh();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  const installCw = async () => {
    setBusy(true);
    try {
      const st = await api.installCw();
      setCw(st);
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  const uninstallCw = async () => {
    setBusy(true);
    try {
      await api.uninstallCw();
      await refresh();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  const setIngestPreference = async (value: "pty" | "hooks") => {
    setBusy(true);
    try {
      await api.setIngestPreference(value);
      await refresh();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bridge-shell">
      {err && <div className="error">{err}</div>}

      <nav className="tabs" aria-label="主区域">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`tab${activeTab === t.id ? " active" : ""}`}
            onClick={() => setActiveTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </nav>

      {activeTab === "overview" && (
        <div className="tab-panel grid-main">
          <div className="stack-col">
            <PairingFocus status={status} onRefreshPairing={refreshPairing} busy={busy} />
            <StatusPanel
              status={status}
              busy={busy}
              onSetIngestPreference={setIngestPreference}
            />
            <SessionList sessions={sessions} />
          </div>
          <div className="stack-col">
            <HooksManager
              hooks={hooks}
              onInstall={installHooks}
              onUninstall={uninstallHooks}
              onRefresh={refresh}
              busy={busy}
              compact
            />
            <CwManager
              cw={cw}
              onInstall={installCw}
              onUninstall={uninstallCw}
              onRefresh={refresh}
              busy={busy}
              compact
            />
            <EventLog status={status} />
          </div>
        </div>
      )}

      {activeTab === "sessions" && (
        <div className="tab-panel single-col">
          <SessionList sessions={sessions} />
        </div>
      )}

      {activeTab === "hooks" && (
        <div className="tab-panel single-col">
          <HooksManager
            hooks={hooks}
            onInstall={installHooks}
            onUninstall={uninstallHooks}
            onRefresh={refresh}
            busy={busy}
          />
          <CwManager
            cw={cw}
            onInstall={installCw}
            onUninstall={uninstallCw}
            onRefresh={refresh}
            busy={busy}
          />
        </div>
      )}

      {activeTab === "log" && (
        <div className="tab-panel single-col">
          <EventLog status={status} />
        </div>
      )}
    </div>
  );
}

export default App;
