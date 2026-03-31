export interface PairRequest {
  code: string
}

export interface PairResponse {
  token: string
  sessionId?: string
  bridgeId?: string
  availableAgents?: string[]
}

export interface CommandRequest {
  command?: string
  sessionId?: string
  permissionId?: string
  decision?: { behavior: 'allow' | 'deny'; message?: string }
  selectedOption?: string
  optionIndex?: number
  allowAll?: boolean
}

export interface BridgeStatus {
  state: string
  sessionId?: string
  bridgeId?: string
  hasPty: boolean
  activeAgent?: string
  availableAgents?: string[]
  sessions?: BridgeSessionInfo[]
  sseClients: number
  pendingPermissions: number
  eventBufferSize: number
}

export interface BridgeSessionInfo {
  id: string
  agent: string
  cwd: string
  folderName: string
  state: string
}

export interface BridgeError {
  error: string
}
