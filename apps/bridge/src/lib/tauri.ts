import { invoke } from "@tauri-apps/api/core";

export type AppStatus = {
  bridgeId: string;
  port: number;
  lanIp: string;
  lanIps: string[];
  pairingCode: string;
  bridgeState: string;
  sseClients: number;
  eventBufferSize: number;
  pendingPermissions: number;
  ingestPreference: "pty" | "hooks";
  hooksInstalled: boolean;
  degradedReason: string | null;
};

export type SessionSnapshot = {
  id: string;
  agent: string;
  cwd: string;
  folderName: string;
  state: string;
  createdAt: number;
};

export type HookStatus = {
  claudeHooksInstalled: boolean;
  bridgePortMatches: boolean;
  expectedPort: number;
};

export type CwInstallStatus = {
  installed: boolean;
  path: string | null;
  versionMatch: boolean;
};

export const api = {
  getStatus: () => invoke<AppStatus>("get_status"),
  getSessions: () => invoke<SessionSnapshot[]>("get_sessions"),
  getPairingCode: () => invoke<string>("get_pairing_code"),
  installHooks: () => invoke<HookStatus>("install_hooks_cmd"),
  uninstallHooks: () => invoke<void>("uninstall_hooks_cmd"),
  getHooksStatus: () => invoke<HookStatus>("get_hooks_status_cmd"),
  installCw: () => invoke<CwInstallStatus>("install_cw_cmd"),
  uninstallCw: () => invoke<void>("uninstall_cw_cmd"),
  getCwStatus: () => invoke<CwInstallStatus>("get_cw_status_cmd"),
  getIngestPreference: () => invoke<string>("get_ingest_preference_cmd"),
  setIngestPreference: (value: "pty" | "hooks") =>
    invoke<void>("set_ingest_preference_cmd", { value }),
};
