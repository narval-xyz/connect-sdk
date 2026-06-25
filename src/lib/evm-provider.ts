import { ConnectGrantRequestAccess } from '../shared/shared.types.js'

import { RpcResponse, RpcSchema, RpcTransport } from 'ox'
import { toNumber } from 'ox/Hex'
import * as Provider from 'ox/Provider'
import * as RpcRequest from 'ox/RpcRequest'
import { numberToHex } from 'viem'
import {
  EIP1193Error,
  EIP1193ErrorCode,
  READONLY_RPC_METHODS,
  type ReadonlyRpcMethod
} from '../shared/eip1193.types.js'
import {
  Eip1193AccountsChangedEventData,
  Eip1193ChainChangedEventData,
  Eip1193ConnectEventData,
  Eip1193DisconnectEventData,
  Eip1193RpcRequestData,
  Eip1193RpcResponseData,
  EventType,
  MessageType,
  type PostMessage
} from './iframe-message.types.js'
import { WidgetError } from './widget.exception.js'
import type { CoreSession, NarvalConnectWidget } from './widget.js'

type NarvalWalletConnectParam = {
  chains?: number[] | undefined
  // CAIP-2 network IDs — required for non-EVM chains (Solana), accepted from EVM too.
  networks?: string[] | undefined
  provider?: string | undefined
  access?: ConnectGrantRequestAccess[] | undefined
}

export type Narval1193Provider = Provider.Provider<{
  includeEvents: true
  schema:
    | RpcSchema.Eth
    | RpcSchema.From<{
        Request: {
          method: 'wallet_connect'
          params: {
            _narval?: NarvalWalletConnectParam
          }[]
        }
        ReturnType: string[]
      }>
}>

/**
 * `EvmProvider` — the EVM facade over a chain-agnostic {@link NarvalConnectWidget}.
 *
 * Owns the entire EVM surface that used to live inside `Widget`: the ox EIP-1193
 * `Provider` (`provider`), the ox emitter, the `request()` dispatch (readonly RPC
 * detection + the `eth_chainId` prefetch, `wallet_connect` → `core.connect`,
 * `wallet_disconnect` → `core.disconnect`, fall-through to
 * `EIP1193_RPC_REQUEST`), the readonly RPC map, and the interim bridge that
 * derives EIP-1193 lifecycle events from the core's neutral `sessionChanged` and
 * re-emits iframe-pushed EIP-1193 events. Behavior is byte-for-byte the same as
 * the pre-extraction `Widget`.
 */
export class EvmProvider {
  private readonly core: NarvalConnectWidget
  private readonlyRpcMap: Record<number, string>
  private debug: boolean

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private log(...args: any[]): void {
    if (this.debug) {
      // eslint-disable-next-line no-console
      console.log('[WidgetParent]', ...args)
    }
  }

  constructor(core: NarvalConnectWidget, options: { readonlyRpcMap?: Record<number, string>; debug?: boolean } = {}) {
    this.core = core
    this.readonlyRpcMap = options.readonlyRpcMap || {}
    this.debug = options.debug ?? false

    // The EVM bridge: derive the EIP-1193 lifecycle from the core's neutral
    // session events. `connect{chainId}` was historically emitted inside
    // initConnect/restore/deepLink; we now re-derive it here from the session.
    this.core.on('sessionChanged', (session) => this.onSessionChanged(session))
    // The core forwards every pushed iframe event verbatim via the neutral
    // `iframeEvent` channel; this facade interprets the EIP-1193 ones and
    // re-emits them on its `eip1193Emitter`, ignoring the rest.
    this.core.on('iframeEvent', (message) => this.onIframeEip1193Event(message))
  }

  /**
   * Re-derive the EVM EIP-1193 `connect{chainId}` from the neutral session. The
   * `connect` event carries an EVM chainId, which only makes sense when the
   * ACTIVE account is EVM. By convention the active account is `accounts[0]`
   * (the iframe orders the active/current account first). So:
   *   - active account is EVM → it has a numeric `chain` → emit connect{chainId};
   *   - active account is Solana → no `chain` → no connect (the EVM provider is
   *     correctly "disconnected", even if EVM accounts are ALSO authorized
   *     elsewhere in the list — the dApp's EVM provider reflects the active
   *     account, not "any granted EVM account").
   * This preserves the exact pre-refactor behavior.
   */
  private onSessionChanged(session: CoreSession | null): void {
    if (!session) {
      return
    }
    const chainId = session.accounts[0]?.chain
    if (chainId) {
      this.eip1193Emitter.emit('connect', { chainId: numberToHex(chainId) })
    }
  }

  /**
   * Re-emit an iframe-pushed EIP-1193 event on the `eip1193Emitter`. The core
   * forwards these verbatim; the EVM bridge interprets them. Behavior is
   * identical to the pre-refactor `handleMessage` switch.
   */
  private onIframeEip1193Event(message: PostMessage): void {
    switch (message.type) {
      case EventType.EIP1193_CONNECT: {
        const data = Eip1193ConnectEventData.parse(message.data)
        this.eip1193Emitter.emit('connect', { chainId: data.chainId as `0x${string}` })
        break
      }

      case EventType.EIP1193_DISCONNECT: {
        const data = Eip1193DisconnectEventData.parse(message.data)
        const error = new Provider.ProviderRpcError(data.code, data.message)
        this.eip1193Emitter.emit('disconnect', error)
        break
      }

      case EventType.EIP1193_ACCOUNTS_CHANGED: {
        const data = Eip1193AccountsChangedEventData.parse(message.data)
        this.eip1193Emitter.emit('accountsChanged', data.accounts as `0x${string}`[])
        break
      }

      case EventType.EIP1193_CHAIN_CHANGED: {
        const data = Eip1193ChainChangedEventData.parse(message.data)
        this.eip1193Emitter.emit('chainChanged', data.chainId as `0x${string}`)
        break
      }

      default:
        // Not an EVM event (a stray late response, or another chain's push) — ignore.
        this.log(`Ignoring non-EVM iframe event: ${message.type}`)
    }
  }

  private requestStore = RpcRequest.createStore()

  // Instantiate a Provider Emitter.
  private eip1193Emitter = Provider.createEmitter()
  private getEip1193Provider(): Narval1193Provider {
    return Provider.from({
      ...this.eip1193Emitter,
      request: async (r) => {
        const request = this.requestStore.prepare(r as any)
        const rpcMethod = request.method as string

        // Check if this is a readonly RPC method that we can handle directly
        if (Object.values(READONLY_RPC_METHODS).includes(rpcMethod as ReadonlyRpcMethod)) {
          // TODO: get chainId without having to fetch it from the widget every time.
          const chainId = await this.getEip1193Provider().request({ method: 'eth_chainId' })
          return await this.makeReadonlyRpcCall(toNumber(chainId), rpcMethod, request.params as unknown[])
        }

        // NOTE: For provider discovery, dApps should use EIP-6963 (Multi Injected Provider Discovery)
        // instead of custom methods. EIP-6963 uses window events to announce and discover providers.
        // See: https://eips.ethereum.org/EIPS/eip-6963

        // wallet_connect is special - handle it entirely in the parent
        if (rpcMethod === 'wallet_connect') {
          try {
            const params = request.params as { _narval?: NarvalWalletConnectParam }[] | undefined
            const narvalParams = params?.find((p) => !!p._narval)
            await this.core.connect({
              chains: narvalParams?._narval?.chains,
              networks: narvalParams?._narval?.networks,
              provider: narvalParams?._narval?.provider,
              access: narvalParams?._narval?.access
            })
            // Don't return; this will fall-through to the RPC Request Handler, which will call wallet_connect in widget & return the connected accounts.
          } catch (error) {
            if (error instanceof WidgetError) {
              throw new EIP1193Error(
                error.status as EIP1193ErrorCode,
                error.message,
                error.details ? { details: error.details } : undefined
              )
            }
            throw error
          }
        }

        // All methods require widget to be ready (EIP-1193 compliance)
        if (!this.core.isHandshakeCompleted()) {
          throw EIP1193Error.disconnected(
            'Provider is disconnected from all chains. Widget must be initialized before calling this method.'
          )
        }

        const response = await this.core
          .request<Eip1193RpcResponseData>(MessageType.EIP1193_RPC_REQUEST, request as Eip1193RpcRequestData, {
            timeout: null
          })
          .catch((error) => {
            // Convert WidgetError to proper EIP-1193 error format
            if (error instanceof WidgetError) {
              // Use the status as the error code if it's an EIP-1193 code
              const isEip1193Code = Object.values(EIP1193ErrorCode).includes(error.status as EIP1193ErrorCode)
              if (isEip1193Code) {
                throw new EIP1193Error(
                  error.status as EIP1193ErrorCode,
                  error.message,
                  error.details ? { details: error.details } : undefined
                )
              } else {
                // Non-EIP-1193 errors get thrown as generic errors
                throw new Error(error.message)
              }
            }
            throw error
          })

        const rpcResponse = RpcResponse.parse(response)
        return rpcResponse
      }
    }) as Narval1193Provider
  }

  /**
   * Make a direct RPC call to a readonly RPC
   * This is for when the Narval provider doesn't support a rpc method (i.e. eth_estimateGas)
   */
  private async makeReadonlyRpcCall(chainId: number, method: string, params?: unknown[]): Promise<unknown> {
    const rpcUrl = this.readonlyRpcMap[chainId]
    if (!rpcUrl) {
      throw new Error(`No readonly RPC URL configured for chain ID ${chainId}`)
    }

    this.log(`Making direct RPC call to ${rpcUrl} for method ${method}:`, params)

    try {
      // Create an ox RPC transport from the HTTP endpoint
      const transport = RpcTransport.fromHttp(rpcUrl)

      // Create an EIP-1193 provider from the transport
      const provider = Provider.from(transport)

      // Make the RPC request using ox provider
      const result = await provider.request({
        method: method,
        params: params || []
      })

      return result
    } catch (error) {
      this.log('Direct RPC call failed:', error)

      // Handle ox provider errors and convert to EIP-1193 errors
      if (error && typeof error === 'object' && 'code' in error && 'message' in error) {
        const rpcError = error as { code?: number; message?: string; data?: unknown }

        // Validate that the error code is a valid EIP-1193 error code
        const validCodes = Object.values(EIP1193ErrorCode)
        const errorCode =
          rpcError.code && validCodes.includes(rpcError.code as EIP1193ErrorCode)
            ? (rpcError.code as EIP1193ErrorCode)
            : EIP1193ErrorCode.UNSUPPORTED_METHOD

        throw new EIP1193Error(errorCode, rpcError.message || 'RPC request failed', rpcError.data)
      }

      throw new EIP1193Error(
        EIP1193ErrorCode.UNSUPPORTED_METHOD,
        `Direct RPC call failed: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  public setReadonlyRpcMap(readonlyRpcMap: Record<number, string>): void {
    this.readonlyRpcMap = readonlyRpcMap
  }

  public provider: Narval1193Provider = this.getEip1193Provider()
}
