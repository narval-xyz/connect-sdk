/**
 * Minimal, dependency-free Wallet Standard surface for Narval Connect — Solana.
 *
 * The Connect SDK core depends only on `ox` + `zod`. Rather than pull the
 * canonical Wallet Standard packages (`@wallet-standard/base`,
 * `@wallet-standard/features`, `@solana/wallet-standard-chains`,
 * `@solana/wallet-standard-features`) into the `./solana` subpath, we re-declare
 * the *exact string constants* and the *structural types* for the surface we
 * actually implement.
 *
 * Why this is safe: the Wallet Standard is a runtime-structural protocol — a
 * dApp's adapter reads our wallet object by its string feature keys
 * (`'standard:connect'`, `'solana:signAndSendTransaction'`, …) and calls the
 * methods on it. None of that depends on the TypeScript identity of the
 * canonical packages; it depends on the object SHAPE and the literal key
 * strings, both of which we reproduce here verbatim. The local types exist only
 * to type-check Connect's own code.
 *
 * We deliberately model ONLY the features Connect supports:
 *   standard:connect / standard:disconnect / standard:events
 *   solana:signAndSendTransaction / solana:signMessage
 * `solana:signTransaction` is intentionally absent — the backend has no
 * `sol_signTransaction` action, so we do not advertise the capability. The
 * postMessage type is reserved on the widget side for when it lands.
 */

// ---------------------------------------------------------------------------
// Feature-name + chain constants (verbatim from the Wallet Standard spec)
// ---------------------------------------------------------------------------

export const STANDARD_CONNECT = 'standard:connect'
export const STANDARD_DISCONNECT = 'standard:disconnect'
export const STANDARD_EVENTS = 'standard:events'
export const SOLANA_SIGN_MESSAGE = 'solana:signMessage'
export const SOLANA_SIGN_AND_SEND_TRANSACTION = 'solana:signAndSendTransaction'

export const SOLANA_MAINNET_CHAIN = 'solana:mainnet'
export const SOLANA_DEVNET_CHAIN = 'solana:devnet'

/** The CAIP-2 Solana clusters Connect advertises. No numeric chainId (EVM-only). */
export type SolanaChain = typeof SOLANA_MAINNET_CHAIN | typeof SOLANA_DEVNET_CHAIN

/**
 * A `data:image/...;base64,...` wallet icon. Matches the canonical Wallet
 * Standard `WalletIcon` template so adapters that read `wallet.icon` are happy.
 */
export type WalletIcon = `data:image/${'svg+xml' | 'webp' | 'png' | 'gif'};base64,${string}`

// ---------------------------------------------------------------------------
// Account
// ---------------------------------------------------------------------------

/**
 * A connected account, structurally identical to the canonical
 * `@wallet-standard/base` `WalletAccount`. `chains`/`features` are plain string
 * arrays (the spec's `IdentifierString[]`); the Solana subset narrows `chains`
 * via {@link SolanaConnectAccount}.
 */
export interface WalletAccount {
  readonly address: string
  readonly publicKey: Uint8Array
  readonly chains: readonly string[]
  readonly features: readonly string[]
  readonly label?: string
  readonly icon?: WalletIcon
}

// ---------------------------------------------------------------------------
// standard:connect / standard:disconnect / standard:events
// ---------------------------------------------------------------------------

export interface StandardConnectInput {
  readonly silent?: boolean
}
export interface StandardConnectOutput {
  readonly accounts: readonly WalletAccount[]
}
export interface StandardConnectFeature {
  readonly version: '1.0.0'
  readonly connect: (input?: StandardConnectInput) => Promise<StandardConnectOutput>
}

export interface StandardDisconnectFeature {
  readonly version: '1.0.0'
  readonly disconnect: () => Promise<void>
}

export interface StandardEventsChangeProperties {
  readonly accounts?: readonly WalletAccount[]
  readonly chains?: readonly string[]
  readonly features?: readonly string[]
}
export interface StandardEventsListeners {
  change(properties: StandardEventsChangeProperties): void
}
export interface StandardEventsFeature {
  readonly version: '1.0.0'
  readonly on: <E extends keyof StandardEventsListeners>(event: E, listener: StandardEventsListeners[E]) => () => void
}

// ---------------------------------------------------------------------------
// solana:signAndSendTransaction
// ---------------------------------------------------------------------------

export interface SolanaSignAndSendTransactionOptions {
  readonly preflightCommitment?: string
  readonly minContextSlot?: number
  readonly maxRetries?: number
  readonly skipPreflight?: boolean
}
export interface SolanaSignAndSendTransactionInput {
  readonly account: WalletAccount
  readonly transaction: Uint8Array
  readonly chain: string
  readonly options?: SolanaSignAndSendTransactionOptions
}
export interface SolanaSignAndSendTransactionOutput {
  readonly signature: Uint8Array
}
export interface SolanaSignAndSendTransactionFeature {
  readonly version: '1.0.0'
  readonly supportedTransactionVersions: readonly (0 | 'legacy')[]
  readonly signAndSendTransaction: (
    ...inputs: readonly SolanaSignAndSendTransactionInput[]
  ) => Promise<readonly SolanaSignAndSendTransactionOutput[]>
}

// ---------------------------------------------------------------------------
// solana:signMessage
// ---------------------------------------------------------------------------

export interface SolanaSignMessageInput {
  readonly account: WalletAccount
  readonly message: Uint8Array
}
export interface SolanaSignMessageOutput {
  readonly signedMessage: Uint8Array
  readonly signature: Uint8Array
}
export interface SolanaSignMessageFeature {
  readonly version: '1.0.0'
  readonly signMessage: (...inputs: readonly SolanaSignMessageInput[]) => Promise<readonly SolanaSignMessageOutput[]>
}

// ---------------------------------------------------------------------------
// The assembled wallet object
// ---------------------------------------------------------------------------

/** The exact feature set Connect's Solana wallet exposes (no signTransaction). */
export interface ConnectWalletFeatures {
  readonly [STANDARD_CONNECT]: StandardConnectFeature
  readonly [STANDARD_DISCONNECT]: StandardDisconnectFeature
  readonly [STANDARD_EVENTS]: StandardEventsFeature
  readonly [SOLANA_SIGN_AND_SEND_TRANSACTION]: SolanaSignAndSendTransactionFeature
  readonly [SOLANA_SIGN_MESSAGE]: SolanaSignMessageFeature
}

/**
 * A Narval Connect Solana wallet — structurally a Wallet Standard `Wallet`
 * carrying {@link ConnectWalletFeatures}.
 */
export interface SolanaConnectWallet {
  readonly version: '1.0.0'
  readonly name: string
  readonly icon: WalletIcon
  readonly chains: readonly SolanaChain[]
  readonly accounts: readonly WalletAccount[]
  readonly features: ConnectWalletFeatures
}

/** Structural Wallet Standard `Wallet` alias (the minimal shape registrars need). */
export type Wallet = SolanaConnectWallet
