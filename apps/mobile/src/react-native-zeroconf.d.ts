declare module 'react-native-zeroconf' {
  export interface ZeroconfResolvedService {
    name: string
    addresses?: string[]
    port: number
  }

  export default class Zeroconf {
    scan(type: string, protocol: string, domain?: string, implType?: string): void
    stop(implType?: string): void
    on(event: 'resolved', listener: (service: ZeroconfResolvedService) => void): this
    on(event: 'error', listener: (err: unknown) => void): this
    removeAllListeners(event?: string | symbol): this
  }
}
