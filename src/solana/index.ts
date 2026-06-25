/**
 * @narval-xyz/connect/solana
 *
 * Narval Connect SDK entry point for Solana.
 *
 * ## Usage
 *
 * ```ts
 * import { registerNarvalWallet } from '@narval-xyz/connect/solana'
 * ```
 *
 * See README.md for full integration examples.
 */

// The public Solana surface is just what's ours: the two functions, the config
// they take, and the result they return. Everything else a dApp touches — the
// wallet object, accounts, CAIP-2 chain ids, sign payloads — is the Wallet
// Standard's own shape. Rely on inference, or import those names from the
// `@solana/wallet-standard-*` / `@wallet-standard/base` packages.
export { createNarvalWallet, registerNarvalWallet } from './wallet.js'
export type { NarvalWalletConfig, RegisterNarvalWalletResult } from './wallet.js'
