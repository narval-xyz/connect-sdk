# Narval Connect SDK

A React SDK and Wagmi connector for connecting to institutional wallets.

## Installation

```bash
npm install @narval-xyz/connect
```

or

```bash
yarn add @narval-xyz/connect
```

or

```bash
pnpm add @narval-xyz/connect
```

## Peer Dependencies

This package requires the following peer dependencies:

- `react` >= 18.0.0
- `wagmi` >= 2.0.0
- `@wagmi/core` >= 2.0.0
- `@tanstack/react-query` >= 5.0.0
- `viem` >= 2.16.2

## Usage

### Wagmi Integration (EVM)

```typescript
import { narval } from '@narval-xyz/connect/wagmi'
import { createConfig } from 'wagmi'

const narvalConnector = narval({
  config: {
    clientId: 'YOUR_CLIENT_ID',
    minimizedStyle: 'show'
  }
})

const wagmiConfig = createConfig({
  connectors: [narvalConnector]
})
```

### Configuration Options

- `clientId` (string, required): Your Narval client ID
- `minimizedStyle` (string): Control the minimized widget style ('show' | 'hide')
- `minimizeAfterSubmit` (boolean): Minimize the widget after a transaction is submitted, when no other transaction is pending user input (default: false)
- `debug` show debug logging (default: false)
- `env` 'sandbox' | 'production' (default: production)

---

## Solana Integration

Solana is exposed through the [Wallet Standard](https://github.com/wallet-standard/wallet-standard).
`registerNarvalWallet({ config })` builds a Wallet Standard wallet over the Narval
widget **and** registers it for discovery in one call — `@solana/wallet-adapter-react`
(and anything else listening for the Wallet Standard `register-wallet` event) then
picks it up automatically, with no `wallets={[...]}` prop. No extra dependencies;
the `./solana` entry ships in the same package.

```tsx
import { registerNarvalWallet } from '@narval-xyz/connect/solana'
import { ConnectionProvider, WalletProvider } from '@solana/wallet-adapter-react'

// Create + register at module init, so the wallet is announced before WalletProvider mounts.
registerNarvalWallet({ config: { clientId: 'YOUR_CLIENT_ID' } })

function App() {
  return (
    <ConnectionProvider endpoint="https://api.mainnet-beta.solana.com">
      {/* No `wallets` prop needed — auto-discovered via the Wallet Standard. */}
      <WalletProvider autoConnect>
        <YourDApp />
      </WalletProvider>
    </ConnectionProvider>
  )
}
```

`registerNarvalWallet` returns `{ wallet, unregister }` — grab `wallet` if you need
the object directly, or call `unregister()` to tear the registration down.

### Configuration options

| Option     | Type                        | Default                               | Description                                                        |
| ---------- | --------------------------- | ------------------------------------- | ------------------------------------------------------------------ |
| `config`   | `NarvalConnectWidgetConfig` | required                              | Narval widget config (same as EVM entry). `clientId` is mandatory. Use `{ widget }` instead to share a pre-built widget. |
| `name`     | `string`                    | `'Institutional Wallets'`             | Display name shown in wallet selection UI.                         |
| `clusters` | `('solana:mainnet' \| 'solana:devnet')[]` | `['solana:mainnet', 'solana:devnet']` | Solana clusters to advertise.                                      |

### Supported features

| Wallet Standard feature                                        | Status                                     |
| -------------------------------------------------------------- | ------------------------------------------ |
| `standard:connect` / `standard:disconnect` / `standard:events` | Available                                  |
| `solana:signAndSendTransaction`                                | Available (signs + broadcasts in one call) |
| `solana:signMessage`                                           | Available                                  |

> `solana:signTransaction` (sign-only, no broadcast) is **not** advertised: the
> backend has no `sol_signTransaction` action yet. The postMessage type is
> reserved on the widget side for when it lands.

### Advanced

`createNarvalWallet(config)` returns the same wallet object **without** registering
it — use it to pass the wallet explicitly to `<WalletProvider wallets={[wallet]}>`,
to hold a reference, or to register it later with `registerNarvalWallet(wallet)`
(the direct analogue of the Wallet Standard's `registerWallet`). The `clusters`
option restricts which clusters the wallet advertises (e.g. `['solana:devnet']`).

```ts
import { createNarvalWallet, registerNarvalWallet } from '@narval-xyz/connect/solana'

const wallet = createNarvalWallet({ config: { clientId: 'YOUR_CLIENT_ID', env: 'sandbox' }, clusters: ['solana:devnet'] })
registerNarvalWallet(wallet) // optional — only for Wallet Standard auto-discovery
```

**Multichain (one connection across EVM + Solana).** Pass the same `{ config }` (or
the same `{ widget }`) to both `narval()` (wagmi) and `registerNarvalWallet` — both
resolve through one shared widget, so it's a single iframe, session, and grant
across EVM + Solana.

### TypeScript types

The entry exports only the two types that are Narval's own — the config you pass
in and the result you get back:

```ts
import type { NarvalWalletConfig, RegisterNarvalWalletResult } from '@narval-xyz/connect/solana'
```

Everything else a dApp touches — the wallet object, accounts, CAIP-2 chain ids,
and the `signMessage` / `signAndSendTransaction` payloads — is the [Wallet
Standard](https://github.com/wallet-standard/wallet-standard)'s own shape. Rely on
inference (the wallet returned by `registerNarvalWallet`/`createNarvalWallet` is
fully typed), or import those names from `@solana/wallet-standard-chains`,
`@solana/wallet-standard-features`, and `@wallet-standard/base` if you need to
annotate them explicitly.
