/* eslint-disable no-console, @typescript-eslint/no-unused-vars */

import { createConnector, extractRpcUrls, type Connector } from '@wagmi/core'
import { SwitchChainError } from 'ox/Provider'
import { ClientChainNotConfiguredError, RpcError, UserRejectedRequestError, numberToHex, type Address } from 'viem'
import { getAddress } from 'viem/utils'
import type { ConnectionDetails } from '../lib/iframe-message.types.js'
import { resolveWidget, type WidgetInput } from '../lib/widget-resolver.js'
import { NarvalConnectWidget, type Narval1193Provider, type NarvalConnectWidgetConfig } from '../lib/widget.js'
import { NARVAL_BRAND_NAME, NARVAL_ICON } from '../shared/brand.js'

const getConnectorConfig = ({
  name,
  icon,
  iconBackground,
  type
}: {
  name?: string | undefined
  icon?: string | undefined
  iconBackground?: string | undefined
  type?: string | undefined // allow overriding the type because some wallet kits don't support custom types
} = {}) => ({
  id: `narval-${name || NARVAL_BRAND_NAME}`,
  name: name || NARVAL_BRAND_NAME,
  type: type || ('narval' as const),
  icon: icon || NARVAL_ICON,
  iconBackground: iconBackground,
  installed: true,
  extensionUrl: undefined,
  rdns: 'xyz.narval.armory'
})

export interface NarvalConnectOverrides {
  /**
   * Name for the connector instance
   */
  name?: string

  /**
   * Icon for the connector instance
   */
  icon?: string

  /**
   * Icon background for the connector instance
   */
  iconBackground?: string

  /**
   * Skip Provider selection, always use this provider for connections
   */
  provider?: string

  /**
   * If true, this connector will NOT be auto-connected if a connection deep-link is detected.
   */
  isSecondary?: boolean | undefined

  /**
   * Override the type of connector. If custom "narval" type doesn't work with a specific wallet kit, using "injected" type fixes it.
   */
  type?: string | undefined
}

/**
 * A `narval()` connector accepts the same discriminated {@link WidgetInput} as the
 * Solana entry (`@narval-xyz/connect/solana`): either raw `{ config }` (the widget
 * is built + cached) or a pre-built `{ widget }` (caller owns the lifecycle). Both
 * forms resolve through the shared {@link resolveWidget} cache, so a multichain dApp
 * that hands the SAME config (or the SAME widget) to both `narval()` and
 * `createNarvalWallet` gets ONE widget — one iframe, one session, one grant
 * covering EVM + Solana. See ai/decisions/connect-sdk-multichain.md §2.
 */
type NarvalConfig = WidgetInput & {
  overrides?: NarvalConnectOverrides
}

/**
 * Registry of resolved connector widgets. Backs the single-primary invariant (at
 * most one non-secondary connector) and the {@link getConnectionDetails} query path.
 */
type RegisteredConnector = {
  widget: NarvalConnectWidget
  overrides: NarvalConnectOverrides | undefined
  /**
   * `JSON.stringify(config)` for `{ config }` inputs; `undefined` for `{ widget }`
   * inputs (those callers already hold their own handle). Lets
   * `getConnectionDetails(config)` disambiguate by config.
   */
  configKey: string | undefined
}
const connectorInstances: RegisteredConnector[] = []

/**
 * Register a resolved connector and enforce the single-primary invariant. Deduped
 * by widget identity: the same widget registered twice (same config, or the same
 * explicit instance shared with another entry) counts once.
 */
const registerConnector = (entry: RegisteredConnector): void => {
  if (connectorInstances.some((instance) => instance.widget === entry.widget)) {
    return
  }

  // Validate the single-primary invariant on the CANDIDATE set BEFORE committing,
  // so a rejected setup never leaves a corrupt entry in the registry.
  const candidate = [...connectorInstances, entry]
  if (candidate.length > 1) {
    // ensure exactly one is NOT marked as isSecondary
    const primaryInstances = candidate.filter((instance) => !instance.overrides?.isSecondary)
    if (primaryInstances.length !== 1) {
      throw new Error('Narval wagmi connector can only have one primary instance')
    }
  }

  connectorInstances.push(entry)
}

/**
 * Resolve the widget instance to query for connection details.
 * Prefers the widget matching the provided config; otherwise falls back to the
 * primary (non-secondary) registered instance.
 */
const resolveWidgetForQuery = (config?: NarvalConnectWidgetConfig): NarvalConnectWidget | undefined => {
  if (config) {
    const key = JSON.stringify(config)
    return connectorInstances.find((instance) => instance.configKey === key)?.widget
  }
  const primary = connectorInstances.find((instance) => !instance.overrides?.isSecondary) ?? connectorInstances[0]
  return primary?.widget
}

/**
 * Returns the details of the active widget connection — provider,
 * connectionId, and accounts. Returns `undefined` when there is no active
 * session yet (or when the widget has not been initialized).
 *
 * If multiple `narval()` connectors are registered, pass the same `config` used
 * to register the connector to disambiguate; otherwise the primary instance is
 * used.
 */
export async function getConnectionDetails(config?: NarvalConnectWidgetConfig): Promise<ConnectionDetails | undefined> {
  const widget = resolveWidgetForQuery(config)
  if (!widget) {
    return undefined
  }
  return widget.getConnectionDetails()
}

export function narval(config: NarvalConfig) {
  const hasConfig = 'config' in config && !!config.config
  const hasWidget = 'widget' in config && !!config.widget
  if (!hasConfig && !hasWidget) {
    console.error('❌ Narval widget not initialized')
    throw new Error('Invalid configuration, must provide `widget` or `config`')
  }

  // Resolve through the SHARED widget cache (the same one `@narval-xyz/connect/solana`
  // uses via `resolveWidget`). `{ config }` builds + caches the widget keyed by
  // JSON.stringify(config); `{ widget }` returns the explicit instance untouched.
  // Either way, passing the same config (or the same widget) to both `narval()` and
  // `createNarvalWallet` yields ONE widget — one iframe/session/grant across
  // EVM + Solana.
  const widget = resolveWidget(config)

  // Track the resolved widget for the single-primary invariant and the
  // getConnectionDetails() query path. Deduped by widget identity, so reusing the
  // same config/widget (incl. sharing it with the Solana entry) counts once.
  registerConnector({
    widget,
    overrides: config.overrides,
    configKey: 'config' in config && config.config ? JSON.stringify(config.config) : undefined
  })

  const log = (...args: any[]): void => {
    if (widget.debug) {
      // eslint-disable-next-line no-console
      console.log(`[WAGMI - ${config.overrides?.name || 'Narval'}]`, ...args)
    }
  }

  // Docs: https://wagmi.sh/dev/creating-connectors
  return createConnector<Narval1193Provider>((wagmiConfig) => {
    const connectorConfig = getConnectorConfig(config.overrides)
    log('🔧 Connector config:', {
      connectorConfig,
      wagmiConfig
    })
    const overrides = config.overrides || {}

    let accountsChanged: Connector['onAccountsChanged'] | undefined
    let chainChanged: Connector['onChainChanged'] | undefined
    let connect: Connector['onConnect'] | undefined
    let disconnect: Connector['onDisconnect'] | undefined

    const wagmiChains = wagmiConfig.chains ?? []
    // Extract RPC URLs from wagmi transports for readonly operations
    // We set this into the widget so we can fallback to it for things like `eth_estimateGas
    const readonlyRpcMap: Record<number, string> = {}
    for (const chain of wagmiChains) {
      const rpcUrls = extractRpcUrls({
        chain,
        transports: wagmiConfig.transports
      })
      if (rpcUrls && rpcUrls[0]) {
        readonlyRpcMap[chain.id] = rpcUrls[0]
      }
    }
    widget.setReadonlyRpcMap(readonlyRpcMap)

    return {
      id: connectorConfig.id,
      name: connectorConfig.name,
      type: connectorConfig.type,
      icon: connectorConfig.icon,
      iconBackground: connectorConfig.iconBackground,
      installed: connectorConfig.installed,

      // ✅ Mark connector as ready/available
      ready: true,
      supportsSimulation: false, // Narval handles simulation server-side
      supportsCapabilities: false, // Narval doesn't expose EIP-5792 capabilities yet

      // ✅ Additional properties to help ConnectKit recognize this as "installed"
      rdns: connectorConfig.rdns,

      async connect<withCapabilities extends boolean = false>({
        chainId,
        isReconnecting,
        withCapabilities,
        ...rest
      }: {
        chainId?: number | undefined
        isReconnecting?: boolean | undefined
        withCapabilities?: withCapabilities | boolean | undefined
      } = {}) {
        log('🔗 CONNECT METHOD CALLED!', { chainId, parameters: overrides })

        try {
          let accounts: readonly Address[] | undefined = []
          if (isReconnecting) {
            log('🔗 Reconnecting, getting accounts')
            accounts = await this.getAccounts().catch((e) => {
              log('🔴 Error getting accounts during reconnect:', e)
              return []
            })
          }
          const provider = (await this.getProvider()) as Narval1193Provider

          const targetChainId = chainId
          const optionalChains = wagmiChains
            .filter((chain) => chain.id !== targetChainId)
            .map((optionalChain) => optionalChain.id)
          const chains = targetChainId ? [targetChainId, ...optionalChains] : optionalChains // ensure targetChain is first.
          if (chains.length === 0) {
            log('🔴 No chains found on connector.')
            throw new Error('No chains found on connector.')
          }

          if (!isReconnecting) {
            const res = await provider.request({
              method: 'wallet_connect',
              params: [
                // Use a custom Narval value, so we're overloading eip-7846 without breaking it.
                {
                  _narval: {
                    chains: chains,
                    provider: overrides.provider
                  }
                }
              ]
            })
            accounts = res.map((x) => getAddress(x))
          }

          // Manage EIP-1193 event listeners
          // https://eips.ethereum.org/EIPS/eip-1193#events
          if (connect) {
            provider.removeListener?.('connect', connect)
            connect = undefined
          }
          if (!accountsChanged) {
            accountsChanged = this.onAccountsChanged.bind(this)
            provider.on?.('accountsChanged', accountsChanged as never)
          }
          if (!chainChanged) {
            chainChanged = this.onChainChanged.bind(this)
            provider.on?.('chainChanged', chainChanged)
          }
          if (!disconnect) {
            disconnect = this.onDisconnect.bind(this)
            provider.on?.('disconnect', disconnect)
          }

          // Switch to chain if provided
          let currentChainId = await this.getChainId()
          if (chainId && currentChainId !== chainId) {
            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
            const chain = await this.switchChain!({ chainId }).catch((error) => {
              if (error.code === UserRejectedRequestError.code) throw error
              return { id: currentChainId }
            })
            currentChainId = chain?.id ?? currentChainId
          }

          // TypeScript can't narrow the conditional type, but at runtime we know
          // Narval doesn't support capabilities, so we always return simple addresses
          return { accounts, chainId: currentChainId } as {
            accounts: withCapabilities extends true
              ? readonly {
                  address: Address
                  capabilities: Record<string, unknown>
                }[]
              : readonly Address[]
            chainId: number
          }
        } catch (err) {
          const error = err as RpcError
          if (error.code === UserRejectedRequestError.code) throw new UserRejectedRequestError(error)
          throw error
        }
      },

      async disconnect() {
        log('🔴 disconnect called')
        const provider = (await this.getProvider()) as Narval1193Provider
        if (chainChanged) {
          provider.removeListener?.('chainChanged', chainChanged)
          chainChanged = undefined
        }
        if (disconnect) {
          provider.removeListener?.('disconnect', disconnect)
          disconnect = undefined
        }

        if (!connect) {
          // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
          connect = this.onConnect!.bind(this)
          provider.on?.('connect', connect)
        }
        await provider.request({ method: 'wallet_disconnect' })

        wagmiConfig.emitter.emit('disconnect')
      },

      async getAccounts() {
        log('🔍 getAccounts called')

        const provider = (await this.getProvider()) as Narval1193Provider
        const accounts = await provider.request({ method: 'eth_accounts' })
        return accounts.map((a) => getAddress(a))
      },

      async getChainId() {
        log('🔍 getChainId called')
        try {
          const provider = (await this.getProvider()) as Narval1193Provider

          const hexChainId = await provider.request({ method: 'eth_chainId' })
          return Number(hexChainId)
        } catch (error) {
          // If we don't have a Provider yet, return 1 (mainnet)
          return 1
        }
      },

      async getProvider({ chainId }: { chainId?: number } = {}): Promise<Narval1193Provider> {
        log('🎯 getProvider called')

        // Create EIP-1193 provider
        if (!widget) {
          console.error('❌ Narval widget not initialized')

          throw new Error('Narval widget not initialized')
        }
        return widget.eip1193Provider
      },

      /**
       * Function that returns whether the connector has connected previously and is still authorized.
       */
      async isAuthorized() {
        // You MUST await this; if the widget has an existing session, this will ensure it's reconnected internally first.
        // If isAuthorized returns true, then it will call `connect` with `isReconnecting: true`
        const hasExistingSession = await widget.hasExistingSession()

        log('🔐 isAuthorized called', { hasExistingSession })

        // Always return false because the Widget will reconnect & broadcast it's connection if it exists.
        return hasExistingSession
      },

      /**
       * Optional function for running when the connector is first created.
       */
      async setup() {
        log('⚙️ Setup method called')

        // We set up the onConnect listener, because in a deep-link the Provider will emit the connect event.
        // We MUST only do it on one connector otherwise it will be handled by both.
        if (!connect && !overrides.isSecondary) {
          const provider = (await this.getProvider()) as Narval1193Provider
          // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
          connect = this.onConnect!.bind(this)
          provider.on?.('connect', connect)
        }
        // Setup complete - Narval widget can be initialized dynamically
      },

      onAccountsChanged(accounts: string[]) {
        log('🔍 onAccountsChanged called', accounts)

        wagmiConfig.emitter.emit('change', {
          accounts: accounts.map((a) => getAddress(a))
        })
      },

      onChainChanged(newChainId: string | number) {
        log('🔍 onChainChanged called', newChainId)
        const id = Number(newChainId)
        wagmiConfig.emitter.emit('change', { chainId: id })
      },

      async onConnect(details) {
        log('🔗 onConnect called', details)
        const accounts = await this.getAccounts()
        if (accounts.length === 0) return

        const chainId = Number(details.chainId)

        wagmiConfig.emitter.emit('connect', { accounts, chainId })

        // Manage EIP-1193 event listeners
        const provider = (await this.getProvider()) as Narval1193Provider
        if (provider) {
          if (connect) {
            provider.removeListener?.('connect', connect)
            connect = undefined
          }
          if (!accountsChanged) {
            accountsChanged = this.onAccountsChanged.bind(this)
            provider.on?.('accountsChanged', accountsChanged as never)
          }
          if (!chainChanged) {
            chainChanged = this.onChainChanged.bind(this)
            provider.on?.('chainChanged', chainChanged)
          }
          if (!disconnect) {
            disconnect = this.onDisconnect.bind(this)
            provider.on?.('disconnect', disconnect)
          }
        }
      },

      async onDisconnect(error?: Error) {
        log('🔴 onDisconnect called', error)
        const provider = (await this.getProvider()) as Narval1193Provider
        wagmiConfig.emitter.emit('disconnect')

        // Manage EIP-1193 event listeners
        if (provider) {
          if (chainChanged) {
            provider.removeListener?.('chainChanged', chainChanged)
            chainChanged = undefined
          }
          if (disconnect) {
            provider.removeListener?.('disconnect', disconnect)
            disconnect = undefined
          }
          if (!connect) {
            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
            connect = this.onConnect!.bind(this)
            provider.on?.('connect', connect)
          }
        }
      },

      async switchChain({ chainId }) {
        log('🔄 switchChain called with chainId:', chainId)
        const chain = wagmiChains.find((x) => x.id === chainId)
        if (!chain) throw new SwitchChainError(new ClientChainNotConfiguredError())

        const provider = (await this.getProvider()) as Narval1193Provider
        try {
          await provider.request({
            method: 'wallet_switchEthereumChain',
            params: [{ chainId: numberToHex(chainId) }]
          })
        } catch (error) {
          log('🔴 Error in switchChain', error)
          throw new SwitchChainError(error || new ClientChainNotConfiguredError())
        }

        return chain
      }
    }
  })
}
