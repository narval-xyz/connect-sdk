/**
 * Wallet Standard wallet for Narval Connect — Solana.
 *
 * `createNarvalWallet` builds a Wallet Standard-compliant wallet object and
 * `registerNarvalWallet` registers it with the discovery protocol so dApps using
 * `@solana/wallet-adapter-react` (or anything listening for the Wallet Standard
 * `register-wallet` event) auto-detect it.
 *
 * Architecture
 * ──────────────────────────────────────────────────────────────────────────
 * The Wallet Standard wallet IS the connector — there is no Narval-specific
 * provider class in between (unlike EVM, where wagmi requires an EIP-1193
 * provider object). The wallet's feature methods call the chain-agnostic
 * transport on {@link NarvalConnectWidget} directly:
 *
 *   connect()                → widget.connect({ networks: <solana clusters> })
 *   disconnect()             → widget.disconnect()
 *   signAndSendTransaction() → widget.request(SOLANA_SIGN_AND_SEND_TRANSACTION_REQUEST, …)
 *   signMessage()            → widget.request(SOLANA_SIGN_MESSAGE_REQUEST, …)
 *   (session restore)        → widget.on('sessionChanged', …) / widget.getConnectionDetails()
 *
 * It never touches the EVM `eip1193Provider` surface and never calls `eth_*`.
 *
 * Dependency-light by design
 * ──────────────────────────────────────────────────────────────────────────
 * This module imports NO Wallet Standard npm packages and NO `bs58`. The
 * feature-name constants and structural types live in `./wallet-standard.ts`
 * (the Wallet Standard is a runtime-structural protocol — the string keys and
 * object shape are what matter, not the canonical packages' type identity), and
 * byte conversions use the tiny local `./codec.ts`. So the `./solana` subpath
 * adds nothing beyond the core's `ox` + `zod`.
 *
 * Cluster mismatch
 * ──────────────────────────────────────────────────────────────────────────
 *   wallet.chains   = ['solana:mainnet', 'solana:devnet']  — advertised support
 *   account.chains  = only the cluster(s) the user authenticated for
 * If a dApp requests a transaction for a cluster the account is NOT authed for,
 * `signAndSendTransaction` throws immediately rather than routing to the wrong
 * cluster.
 *
 * signTransaction (sign-only, no broadcast) is NOT advertised: the backend has
 * no `sol_signTransaction` action. The widget reserves the postMessage type for
 * when it lands, but the wallet does not expose the capability to dApps.
 */

import {
  MessageType,
  type SolanaSignAndSendTransactionRequestData,
  type SolanaSignAndSendTransactionResponseData,
  type SolanaSignMessageRequestData,
  type SolanaSignMessageResponseData
} from '../lib/iframe-message.types.js'
import { resolveWidget, type WidgetInput } from '../lib/widget-resolver.js'
import type { CoreSession, NarvalConnectWidget } from '../lib/widget.js'
import { NARVAL_BRAND_NAME, NARVAL_ICON } from '../shared/brand.js'
import type { Account } from '../shared/shared.types.js'

import { base58Decode, bytesToBase64, bytesToHex } from './codec.js'
import {
  SOLANA_DEVNET_CHAIN,
  SOLANA_MAINNET_CHAIN,
  SOLANA_SIGN_AND_SEND_TRANSACTION,
  SOLANA_SIGN_MESSAGE,
  STANDARD_CONNECT,
  STANDARD_DISCONNECT,
  STANDARD_EVENTS,
  type SolanaChain,
  type SolanaConnectWallet,
  type SolanaSignAndSendTransactionFeature,
  type SolanaSignAndSendTransactionInput,
  type SolanaSignAndSendTransactionOutput,
  type SolanaSignMessageFeature,
  type SolanaSignMessageInput,
  type SolanaSignMessageOutput,
  type StandardConnectFeature,
  type StandardDisconnectFeature,
  type StandardEventsFeature,
  type StandardEventsListeners,
  type Wallet,
  type WalletAccount
} from './wallet-standard.js'

// ---------------------------------------------------------------------------
// Re-exports — the `@narval-xyz/connect/solana` entry and the widget/tests import
// these from this module; re-exporting keeps their import paths unchanged.
// ---------------------------------------------------------------------------

export { SOLANA_DEVNET_CHAIN, SOLANA_MAINNET_CHAIN }
export type {
  SolanaChain,
  SolanaConnectWallet,
  SolanaSignAndSendTransactionInput,
  SolanaSignAndSendTransactionOutput,
  SolanaSignMessageInput,
  SolanaSignMessageOutput,
  Wallet,
  WalletAccount
}

/** All clusters Connect advertises support for. */
export const CONNECT_SUPPORTED_CHAINS: readonly SolanaChain[] = [SOLANA_MAINNET_CHAIN, SOLANA_DEVNET_CHAIN] as const

// ---------------------------------------------------------------------------
// Public convenience type aliases (surfaced on the `./solana` entry point)
// ---------------------------------------------------------------------------

/** CAIP-2 Solana cluster id (`'solana:mainnet' | 'solana:devnet'`). */
export type SolanaChainIdentifier = SolanaChain

/**
 * Short cluster name. NOT used on any Connect wire (the SDK/widget/backend carry
 * the CAIP-2 `chain` form); exposed only as a convenience for dApp code.
 */
export type SolanaCluster = 'mainnet' | 'devnet'

/** A connected Solana account — {@link WalletAccount} with `chains` narrowed. */
export type SolanaConnectAccount = WalletAccount & {
  chains: readonly SolanaChainIdentifier[]
}

/**
 * Input to {@link createNarvalWallet}: either `{ config }` (factory builds + caches
 * the widget) or `{ widget }` (caller owns lifecycle), plus optional `name` /
 * `clusters` overrides.
 */
export type NarvalWalletConfig = WidgetInput & {
  /** Display name shown in the dApp's wallet selection UI. Default: 'Institutional Wallets'. */
  name?: string
  /** Solana clusters to advertise on the wallet. Default: mainnet + devnet. */
  clusters?: readonly SolanaChainIdentifier[]
}

// ---------------------------------------------------------------------------
// CAIP-2 chain mapping
// ---------------------------------------------------------------------------

/** Parse a CAIP-2 Solana network id from an account's `network` field. */
function networkIdToChain(networkId: string): SolanaChain | null {
  if (networkId === SOLANA_MAINNET_CHAIN) return SOLANA_MAINNET_CHAIN
  if (networkId === SOLANA_DEVNET_CHAIN) return SOLANA_DEVNET_CHAIN
  return null
}

// ---------------------------------------------------------------------------
// Core Account[] → Wallet Standard WalletAccount[] mapping
// ---------------------------------------------------------------------------

/** Wallet Standard features every Narval Solana account exposes. */
const ACCOUNT_FEATURE_NAMES = [
  STANDARD_CONNECT,
  STANDARD_DISCONNECT,
  STANDARD_EVENTS,
  SOLANA_SIGN_AND_SEND_TRANSACTION,
  SOLANA_SIGN_MESSAGE
] as const

/**
 * Map the core's chain-agnostic `Account[]` (all chain families) to the Solana
 * `WalletAccount[]`. Non-Solana accounts and accounts with unparseable addresses
 * are skipped. Shared by `connect` and the `sessionChanged` reflection path so
 * both produce identical account objects.
 */
function toSolanaWalletAccounts(accounts: readonly Account[]): WalletAccount[] {
  // One WalletAccount per unique address: the same pubkey may be granted on more
  // than one cluster (mainnet + devnet), so merge those into a single account's
  // `chains` rather than emitting duplicate rows. Preserves first-seen order.
  const byAddress = new Map<string, { publicKey: Uint8Array; chains: SolanaChain[] }>()
  for (const account of accounts) {
    const chain = networkIdToChain(account.network)
    if (!chain) continue // Skip non-Solana accounts

    const existing = byAddress.get(account.address)
    if (existing) {
      if (!existing.chains.includes(chain)) existing.chains.push(chain)
      continue
    }

    // base58-encoded public key → Uint8Array
    let publicKey: Uint8Array
    try {
      publicKey = base58Decode(account.address)
    } catch {
      continue // Skip accounts with unparseable addresses
    }
    byAddress.set(account.address, { publicKey, chains: [chain] })
  }

  const solanaAccounts: WalletAccount[] = []
  for (const [address, { publicKey, chains }] of byAddress) {
    solanaAccounts.push({ address, publicKey, chains, features: [...ACCOUNT_FEATURE_NAMES] })
  }
  return solanaAccounts
}

/**
 * Account-set equality so reflection can skip redundant `change` emits. Compares
 * address AND the authorised cluster set — a same-address mainnet↔devnet change
 * must count as a change (an address-only check would miss it).
 */
function sameSolanaAccounts(a: readonly WalletAccount[], b: readonly WalletAccount[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.address !== b[i]!.address) return false
    const ca = a[i]!.chains
    const cb = b[i]!.chains
    if (ca.length !== cb.length || !ca.every((c) => cb.includes(c))) return false
  }
  return true
}

// ---------------------------------------------------------------------------
// createNarvalWallet — factory
// ---------------------------------------------------------------------------

/**
 * Factory that creates a Wallet Standard-compliant wallet object for Narval
 * Connect — but does NOT register it for discovery. Use this when you want to
 * hand the wallet to `<WalletProvider wallets={[wallet]}>` directly, hold a
 * reference, or register it later. To create AND register in one call, use
 * {@link registerNarvalWallet} with a config.
 *
 * The returned wallet is a live object: its `accounts` array is mutated on
 * connect / disconnect / session-restore and `standard:events` `'change'`
 * listeners are notified.
 *
 * @param input  Either a raw widget config or a pre-built widget instance, plus
 *   optional `name` and `clusters` overrides. See {@link NarvalWalletConfig}.
 */
export function createNarvalWallet(input: NarvalWalletConfig): SolanaConnectWallet {
  const widget: NarvalConnectWidget = resolveWidget(input)
  const displayName = input.name ?? NARVAL_BRAND_NAME
  const advertisedChains: readonly SolanaChain[] = (input.clusters ??
    CONNECT_SUPPORTED_CHAINS) as readonly SolanaChain[]

  // ---- mutable state -------------------------------------------------------
  let _accounts: WalletAccount[] = []

  // ---- event emitter -------------------------------------------------------
  type ChangeListener = StandardEventsListeners['change']
  const changeListeners = new Set<ChangeListener>()

  function emitChange(accounts: readonly WalletAccount[]) {
    changeListeners.forEach((listener) => {
      try {
        listener({ accounts })
      } catch (_) {
        // Swallow errors from external listeners; they must not crash the wallet.
      }
    })
  }

  /**
   * Reflect the core's current account set onto the wallet object and notify
   * `change` listeners. The single funnel for every account mutation — explicit
   * `connect`/`disconnect` AND the widget's own session restore
   * (`sessionChanged`). Idempotent: a no-op when the account set is unchanged.
   */
  function reflectAccounts(accounts: readonly Account[] | null | undefined): WalletAccount[] {
    const next = toSolanaWalletAccounts(accounts ?? [])
    if (sameSolanaAccounts(next, _accounts)) return _accounts
    _accounts = next
    ;(wallet as unknown as { accounts: WalletAccount[] }).accounts = _accounts
    emitChange(_accounts)
    return _accounts
  }

  /**
   * Assert that `account` is authorised for `chain`. Throws on mismatch.
   */
  function assertChainAuthorized(account: WalletAccount, chain: SolanaChain): void {
    if (!account.chains.includes(chain)) {
      const authorized = Array.from(account.chains).join(', ')
      throw new Error(
        `Cluster mismatch: account ${account.address} is authorised for [${authorized}] ` +
          `but the dApp requested ${chain}. ` +
          `Re-connect requesting the correct cluster.`
      )
    }
  }

  // ---- Wallet Standard features --------------------------------------------

  const connectFeature: StandardConnectFeature = {
    version: '1.0.0',
    connect: async (input) => {
      // Silent connect (wallet adapters' auto-connect): only restore/read an
      // existing session — NEVER open the grant flow. Returns whatever the
      // persisted session yields, possibly an empty set.
      if (input?.silent) {
        const details = await widget.getConnectionDetails()
        return { accounts: reflectAccounts(details?.accounts) }
      }
      // Interactive connect: trigger the Connect grant flow (or restore a live
      // session) for the advertised Solana clusters via the chain-agnostic
      // transport — NOT the EVM provider surface. `widget.connect` restores a live
      // session (avoiding a second-iframe handshake race) or runs the grant flow.
      // The EVM-style `chains: number[]` field can't express non-EVM clusters, so
      // we pass the Solana CAIP-2 networks.
      const session = await widget.connect({ networks: [...advertisedChains] })
      // Prefer the connect result; fall back to a details read so a restored or
      // soft-routed session still yields accounts.
      const accounts =
        session.accounts.length > 0 ? session.accounts : ((await widget.getConnectionDetails())?.accounts ?? [])
      return { accounts: reflectAccounts(accounts) }
    }
  }

  const disconnectFeature: StandardDisconnectFeature = {
    version: '1.0.0',
    disconnect: async () => {
      await widget.disconnect()
      reflectAccounts([])
    }
  }

  const eventsFeature: StandardEventsFeature = {
    version: '1.0.0',
    on: (event, listener) => {
      if (event === 'change') {
        changeListeners.add(listener as ChangeListener)
        return () => changeListeners.delete(listener as ChangeListener)
      }
      // Unknown event type — return a no-op unsubscribe
      // eslint-disable-next-line @typescript-eslint/no-empty-function
      return () => {}
    }
  }

  const signAndSendTransactionFeature: SolanaSignAndSendTransactionFeature = {
    version: '1.0.0',
    supportedTransactionVersions: ['legacy', 0],
    signAndSendTransaction: async (
      ...inputs: readonly SolanaSignAndSendTransactionInput[]
    ): Promise<readonly SolanaSignAndSendTransactionOutput[]> => {
      const results: SolanaSignAndSendTransactionOutput[] = []

      for (const input of inputs) {
        // The Wallet Standard input.chain is an arbitrary `namespace:reference`
        // string; we narrow to SolanaChain. This wallet only advertises mainnet
        // and devnet, so a conforming dApp can only pass those; anything else
        // fails the cluster-mismatch check immediately.
        assertChainAuthorized(input.account, input.chain as SolanaChain)

        // Serialize transaction bytes to base64 for the postMessage envelope.
        const transaction = bytesToBase64(input.transaction)

        // NOTE: input.options?.minContextSlot is intentionally NOT forwarded — the
        // backend's sol_sendTransaction params (solanaTransactionParamsSchema) do
        // not accept it, so it would be silently dropped. Plumb it end-to-end
        // (widget envelope + backend schema + RPC call) before honoring it.
        const requestData: SolanaSignAndSendTransactionRequestData = {
          // The requested signer is authoritative — the widget verifies it against
          // the granted session before signing (it does not infer the active account).
          from: input.account.address,
          transaction,
          chain: input.chain as 'solana:mainnet' | 'solana:devnet'
        }
        const response = await widget.request<SolanaSignAndSendTransactionResponseData>(
          MessageType.SOLANA_SIGN_AND_SEND_TRANSACTION_REQUEST,
          requestData
        )

        // base58 signature string → Uint8Array (Wallet Standard contract)
        results.push({ signature: base58Decode(response.signature) })
      }

      return results
    }
  }

  const signMessageFeature: SolanaSignMessageFeature = {
    version: '1.0.0',
    signMessage: async (...inputs: readonly SolanaSignMessageInput[]): Promise<readonly SolanaSignMessageOutput[]> => {
      const results: SolanaSignMessageOutput[] = []

      for (const input of inputs) {
        // signMessage carries no chain in the Wallet Standard input; require the
        // account to have at least one authorized Solana cluster.
        const chain = input.account.chains[0] as SolanaChain | undefined
        if (!chain) {
          throw new Error(`Account ${input.account.address} has no authorized Solana chains. Connect first.`)
        }

        // Encode message bytes as hex for the postMessage envelope. sol_signMessage
        // is off-chain — no network on the wire.
        const requestData: SolanaSignMessageRequestData = {
          // Authoritative signer — verified widget-side against the granted session.
          from: input.account.address,
          message: '0x' + bytesToHex(input.message)
        }
        const response = await widget.request<SolanaSignMessageResponseData>(
          MessageType.SOLANA_SIGN_MESSAGE_REQUEST,
          requestData
        )

        // SolanaSignMessageOutput requires `signedMessage` (the bytes that were
        // signed; Connect does no prefixing, so it's the raw input) and the
        // base58 signature decoded to bytes. The widget converts the backend's
        // hex signature to base58 before responding.
        results.push({ signedMessage: input.message, signature: base58Decode(response.signature) })
      }

      return results
    }
  }

  // ---- Assemble the wallet object ------------------------------------------

  const wallet: SolanaConnectWallet = {
    version: '1.0.0',
    name: displayName,
    icon: NARVAL_ICON,
    // wallet.chains advertises every cluster Connect supports; account.chains is
    // narrowed to the cluster(s) the user actually authenticated for.
    chains: advertisedChains,
    accounts: _accounts,
    features: {
      [STANDARD_CONNECT]: connectFeature,
      [STANDARD_DISCONNECT]: disconnectFeature,
      [STANDARD_EVENTS]: eventsFeature,
      [SOLANA_SIGN_AND_SEND_TRANSACTION]: signAndSendTransactionFeature,
      [SOLANA_SIGN_MESSAGE]: signMessageFeature
    }
  }

  // ---- Reflect the widget's own session lifecycle --------------------------
  //
  // The widget auto-restores a persisted session on startup and broadcasts it via
  // the core's neutral `sessionChanged` event (the same event the EVM facade
  // bridges to its EIP-1193 emitter). Subscribing here reflects the restored
  // session onto the wallet with no extra connect and no iframe-handshake race —
  // the Solana analogue of the EVM bridge.
  const reflectSession = (session: CoreSession | null): void => {
    reflectAccounts(session?.accounts)
  }
  widget.on('sessionChanged', reflectSession)

  // `widget.start()` is already in flight when this factory runs, so the initial
  // restore's `sessionChanged` may fire before the listener attaches above. Seed
  // once from the settled session to close that gap (`getConnectionDetails` awaits
  // the core's constructor promise). Reflection is idempotent, so if the listener
  // already caught the event this is a no-op; the `_accounts.length === 0` guard
  // also prevents a late empty read from clobbering already-connected accounts.
  void widget
    .getConnectionDetails()
    .then((details) => {
      if (_accounts.length === 0) reflectAccounts(details?.accounts)
    })
    .catch(() => {
      // A failed details read must not crash wallet construction; the live
      // `sessionChanged` subscription remains the source of truth.
    })

  return wallet
}

// ---------------------------------------------------------------------------
// Registration — Wallet Standard discovery protocol
//
// `registerNarvalWallet` is the public entry (overloaded: create+register from a
// config, or register an already-built wallet). `registerWalletStandard` is the
// shared internal that performs the spec handshake.
// ---------------------------------------------------------------------------

/**
 * The order-agnostic, events-based registration from the Wallet Standard spec
 * (https://github.com/wallet-standard/wallet-standard), implemented inline so the
 * `./solana` subpath takes no dependency on `@wallet-standard/wallet`. A faithful
 * mirror of that package's `registerWallet`:
 *
 * 1. Dispatch `'wallet-standard:register-wallet'` immediately (for dApps already
 *    listening when the SDK loads).
 * 2. Listen for `'wallet-standard:app-ready'` and re-register (for dApps that load
 *    AFTER the SDK — order-agnostic).
 *
 * @returns an `unregister` function that removes the `app-ready` listener.
 */
function registerWalletStandard(wallet: SolanaConnectWallet, win?: Window | undefined): () => void {
  const resolvedWin = win ?? (typeof window !== 'undefined' ? window : undefined)

  if (!resolvedWin) {
    // Non-browser environment (SSR, Node). Skip silently.
    // eslint-disable-next-line @typescript-eslint/no-empty-function
    return () => {}
  }

  const register = (registrar: { register: (...wallets: Wallet[]) => void }) => {
    registrar.register(wallet)
  }

  // 1. Dispatch immediately for already-listening dApps.
  resolvedWin.dispatchEvent(
    new CustomEvent('wallet-standard:register-wallet', {
      bubbles: false,
      cancelable: false,
      composed: false,
      detail: register
    })
  )

  // 2. Listen for late-arriving dApps.
  const handleAppReady = (event: Event) => {
    const customEvent = event as CustomEvent<{ register: (...wallets: Wallet[]) => void }>
    try {
      customEvent.detail.register(wallet)
    } catch (_) {
      // Swallow — a dApp's register throwing must not crash the SDK.
    }
  }
  resolvedWin.addEventListener('wallet-standard:app-ready', handleAppReady)

  return () => {
    resolvedWin.removeEventListener('wallet-standard:app-ready', handleAppReady)
  }
}

/** The handle returned by {@link registerNarvalWallet}. */
export interface RegisterNarvalWalletResult {
  /**
   * The registered wallet object. Also usable directly — hand it to
   * `<WalletProvider wallets={[wallet]}>` or call its features.
   */
  wallet: SolanaConnectWallet
  /** Remove the Wallet Standard `app-ready` listener installed at registration. */
  unregister: () => void
}

/** Narrow the overload arg to an already-built wallet (vs. a {@link NarvalWalletConfig}). */
function isSolanaConnectWallet(input: NarvalWalletConfig | SolanaConnectWallet): input is SolanaConnectWallet {
  return 'features' in input && 'version' in input && 'accounts' in input
}

/**
 * Register a Narval Connect Solana wallet with the Wallet Standard discovery
 * protocol so adapter-based dApps (e.g. `@solana/wallet-adapter-react`) auto-detect
 * it. Overloaded:
 *
 * - `registerNarvalWallet(config)` — build a wallet from the config (via
 *   {@link createNarvalWallet}) AND register it. The one-call convenience.
 * - `registerNarvalWallet(wallet)` — register an already-built wallet (the direct
 *   analogue of `@wallet-standard/wallet`'s `registerWallet`). Use when you created
 *   the wallet earlier — e.g. to also pass it to `<WalletProvider wallets={[…]}>`,
 *   or to defer registration.
 *
 * @returns `{ wallet, unregister }` — the wallet object and a cleanup that removes
 *   the `app-ready` listener.
 */
export function registerNarvalWallet(wallet: SolanaConnectWallet, win?: Window | undefined): RegisterNarvalWalletResult
export function registerNarvalWallet(config: NarvalWalletConfig, win?: Window | undefined): RegisterNarvalWalletResult
export function registerNarvalWallet(
  input: NarvalWalletConfig | SolanaConnectWallet,
  win?: Window | undefined
): RegisterNarvalWalletResult {
  const wallet = isSolanaConnectWallet(input) ? input : createNarvalWallet(input)
  const unregister = registerWalletStandard(wallet, win)
  return { wallet, unregister }
}
