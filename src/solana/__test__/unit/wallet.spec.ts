/**
 * Integration tests for the Narval Connect Wallet Standard wallet.
 *
 * DoD:
 *   1. SDK registers via 'wallet-standard:register-wallet' events (order-agnostic).
 *   2. Each wallet feature method round-trips through the widget's chain-agnostic
 *      transport (`widget.connect` / `widget.disconnect` / `widget.request`).
 *   3. Cluster-mismatch → 'signAndSendTransaction' throws with a clear error.
 *   4. `solana:signTransaction` is NOT advertised (backend has no action).
 *
 * Test environment: Jest / node (jsdom-like for CustomEvent).
 */

import { MessageType } from '../../../lib/iframe-message.types'
import {
  CONNECT_SUPPORTED_CHAINS,
  SOLANA_DEVNET_CHAIN,
  SOLANA_MAINNET_CHAIN,
  createNarvalWallet,
  registerNarvalWallet,
  type SolanaConnectWallet,
  type WalletAccount
} from '../../wallet'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// A valid base58 signature string the wallet decodes to bytes (no 0/O/I/l).
const MOCK_SIG = '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLCkHxXZ'

/**
 * Build a minimal mock of NarvalConnectWidget for the Solana wallet path. The
 * wallet now drives connect/disconnect/sign through the widget's chain-agnostic
 * transport directly — there is no `SolanaProvider` facade. So the mock exposes
 * `connect`, `disconnect`, `request`, `getConnectionDetails`, and `on`.
 *
 * `accounts` configures what `widget.connect()` resolves (the session accounts
 * the wallet filters to the Solana subset).
 */
function createMockSdk(
  overrides: {
    connect?: jest.Mock
    disconnect?: jest.Mock
    request?: jest.Mock
    getConnectionDetails?: jest.Mock
    on?: jest.Mock
    accounts?: unknown[]
    signAndSendSignature?: string
    signMessageSignature?: string
  } = {}
) {
  const accounts = overrides.accounts ?? [
    {
      type: 'solana',
      address: '9noXzpXnrTVMhCBwmGKxuSnBVABVxYQJkijbkB5Nqzzd',
      network: 'solana:mainnet'
    }
  ]

  const sendSig = overrides.signAndSendSignature ?? MOCK_SIG
  const msgSig = overrides.signMessageSignature ?? MOCK_SIG

  const request =
    overrides.request ??
    jest.fn(async (type: MessageType) => {
      switch (type) {
        case MessageType.SOLANA_SIGN_AND_SEND_TRANSACTION_REQUEST:
          return { signature: sendSig }
        case MessageType.SOLANA_SIGN_MESSAGE_REQUEST:
          return { signature: msgSig }
        default:
          return undefined
      }
    })

  return {
    connect: overrides.connect ?? jest.fn().mockResolvedValue({ accounts }),
    disconnect: overrides.disconnect ?? jest.fn().mockResolvedValue(undefined),
    request,
    // The factory seeds the wallet from getConnectionDetails once on construction.
    // Default resolves to no session, so the seed is a no-op and accounts start empty.
    getConnectionDetails: overrides.getConnectionDetails ?? jest.fn().mockResolvedValue(undefined),
    // The wallet subscribes to the core's neutral `sessionChanged` for silent
    // reconnect on restore. Default stub registers nothing fireable.
    on: overrides.on ?? jest.fn(),
    off: jest.fn()
  }
}

/** Build a minimal WalletAccount for mainnet. */
function mainnetAccount(address = '9noXzpXnrTVMhCBwmGKxuSnBVABVxYQJkijbkB5Nqzzd'): WalletAccount {
  return {
    address,
    publicKey: new Uint8Array(32).fill(1),
    chains: [SOLANA_MAINNET_CHAIN],
    features: ['standard:connect', 'solana:signAndSendTransaction', 'solana:signMessage']
  }
}

/** Build a minimal WalletAccount for devnet. */
function devnetAccount(address = '9noXzpXnrTVMhCBwmGKxuSnBVABVxYQJkijbkB5Nqzzd'): WalletAccount {
  return {
    address,
    publicKey: new Uint8Array(32).fill(2),
    chains: [SOLANA_DEVNET_CHAIN],
    features: ['standard:connect', 'solana:signAndSendTransaction']
  }
}

/** Minimal fake window with CustomEvent + addEventListener/dispatchEvent. */
function createFakeWindow() {
  const listeners: Map<string, EventListenerOrEventListenerObject[]> = new Map()

  const win = {
    addEventListener: jest.fn((event: string, handler: EventListenerOrEventListenerObject) => {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event)!.push(handler)
    }),
    removeEventListener: jest.fn((event: string, handler: EventListenerOrEventListenerObject) => {
      const arr = listeners.get(event) ?? []
      const idx = arr.indexOf(handler)
      if (idx !== -1) arr.splice(idx, 1)
    }),
    dispatchEvent: jest.fn((event: Event): boolean => {
      const handlers = listeners.get(event.type) ?? []
      for (const handler of handlers) {
        if (typeof handler === 'function') {
          handler(event)
        } else {
          handler.handleEvent(event)
        }
      }
      return true
    }),
    navigator: {} as Navigator,
    _listeners: listeners
  }

  return win
}

// ---------------------------------------------------------------------------
// createNarvalWallet — structure
// ---------------------------------------------------------------------------

describe('createNarvalWallet — structure', () => {
  let sdk: ReturnType<typeof createMockSdk>
  let wallet: SolanaConnectWallet

  beforeEach(() => {
    sdk = createMockSdk()
    wallet = createNarvalWallet({ widget: sdk as any })
  })

  it('has version 1.0.0', () => {
    expect(wallet.version).toBe('1.0.0')
  })

  it('has name Institutional Wallets', () => {
    expect(wallet.name).toBe('Institutional Wallets')
  })

  it('has a data:image/svg+xml icon', () => {
    expect(wallet.icon).toMatch(/^data:image\/svg\+xml;base64,/)
  })

  it('advertises both mainnet and devnet in wallet.chains', () => {
    expect(wallet.chains).toContain(SOLANA_MAINNET_CHAIN)
    expect(wallet.chains).toContain(SOLANA_DEVNET_CHAIN)
    expect(wallet.chains).toHaveLength(CONNECT_SUPPORTED_CHAINS.length)
  })

  it('starts with empty accounts array', () => {
    expect(wallet.accounts).toHaveLength(0)
  })

  it('implements the supported Wallet Standard features', () => {
    expect(wallet.features['standard:connect']).toBeDefined()
    expect(wallet.features['standard:disconnect']).toBeDefined()
    expect(wallet.features['standard:events']).toBeDefined()
    expect(wallet.features['solana:signAndSendTransaction']).toBeDefined()
    expect(wallet.features['solana:signMessage']).toBeDefined()
  })

  it('does NOT advertise solana:signTransaction (backend has no action)', () => {
    expect('solana:signTransaction' in wallet.features).toBe(false)
  })

  it('signAndSendTransaction feature has correct supportedTransactionVersions', () => {
    const feature = wallet.features['solana:signAndSendTransaction']
    expect(feature.supportedTransactionVersions).toContain('legacy')
    expect(feature.supportedTransactionVersions).toContain(0)
  })
})

// ---------------------------------------------------------------------------
// signTransaction is NOT advertised on accounts either
// ---------------------------------------------------------------------------

describe('signTransaction is unadvertised end-to-end', () => {
  it('connected accounts do not list solana:signTransaction in their features', async () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    const { accounts } = await wallet.features['standard:connect'].connect()
    expect(accounts[0]!.features).not.toContain('solana:signTransaction')
    expect(accounts[0]!.features).toContain('solana:signAndSendTransaction')
  })
})

// ---------------------------------------------------------------------------
// standard:events
// ---------------------------------------------------------------------------

describe('standard:events', () => {
  it('registers and fires change listeners', async () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    const listener = jest.fn()
    wallet.features['standard:events'].on('change', listener)

    await wallet.features['standard:connect'].connect()

    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ accounts: expect.any(Array) }))
  })

  it('returns an unsubscribe function that removes the listener', async () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    const listener = jest.fn()
    const unsubscribe = wallet.features['standard:events'].on('change', listener)
    unsubscribe()

    await wallet.features['standard:connect'].connect()

    expect(listener).not.toHaveBeenCalled()
  })

  it('ignores unknown event types', () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    expect(() => {
      const unsub = wallet.features['standard:events'].on('unknownEvent' as any, jest.fn())
      unsub()
    }).not.toThrow()
  })
})

// ---------------------------------------------------------------------------
// session restore reflection (core sessionChanged + getConnectionDetails seed)
// ---------------------------------------------------------------------------

describe('session restore reflection', () => {
  const restoredSession = {
    accounts: [{ type: 'solana', address: '9noXzpXnrTVMhCBwmGKxuSnBVABVxYQJkijbkB5Nqzzd', network: 'solana:mainnet' }]
  }

  /** Build a mock whose `on('sessionChanged', cb)` exposes the captured cb. */
  function withCapturedSession(overrides: Parameters<typeof createMockSdk>[0] = {}) {
    let sessionCb: ((s: unknown) => void) | undefined
    const on = jest.fn((event: string, cb: (s: unknown) => void) => {
      if (event === 'sessionChanged') sessionCb = cb
    })
    const sdk = createMockSdk({ ...overrides, on })
    return { sdk, fire: (s: unknown) => sessionCb!(s) }
  }

  it('reflects the core session onto wallet.accounts and emits change when sessionChanged fires', () => {
    const { sdk, fire } = withCapturedSession()
    const wallet = createNarvalWallet({ widget: sdk as any })
    const listener = jest.fn()
    wallet.features['standard:events'].on('change', listener)

    expect(wallet.accounts).toHaveLength(0)
    fire(restoredSession)

    expect(wallet.accounts).toHaveLength(1)
    expect(wallet.accounts[0]!.address).toBe('9noXzpXnrTVMhCBwmGKxuSnBVABVxYQJkijbkB5Nqzzd')
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ accounts: expect.any(Array) }))
  })

  it('clears wallet.accounts when sessionChanged fires null (remote disconnect)', async () => {
    const { sdk, fire } = withCapturedSession()
    const wallet = createNarvalWallet({ widget: sdk as any })
    await wallet.features['standard:connect'].connect()
    expect(wallet.accounts).toHaveLength(1)

    fire(null)
    expect(wallet.accounts).toHaveLength(0)
  })

  it('seeds wallet.accounts from getConnectionDetails on construction', async () => {
    const sdk = createMockSdk({ getConnectionDetails: jest.fn().mockResolvedValue(restoredSession) })
    const wallet = createNarvalWallet({ widget: sdk as any })

    // The seed is async (a microtask off getConnectionDetails) — empty synchronously.
    expect(wallet.accounts).toHaveLength(0)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(wallet.accounts).toHaveLength(1)
    expect(wallet.accounts[0]!.address).toBe('9noXzpXnrTVMhCBwmGKxuSnBVABVxYQJkijbkB5Nqzzd')
  })

  it('does not let a stale getConnectionDetails seed clobber already-connected accounts', async () => {
    const sdk = createMockSdk({ getConnectionDetails: jest.fn().mockResolvedValue({ accounts: [] }) })
    const wallet = createNarvalWallet({ widget: sdk as any })
    await wallet.features['standard:connect'].connect()
    expect(wallet.accounts).toHaveLength(1)

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(wallet.accounts).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// standard:connect + disconnect
// ---------------------------------------------------------------------------

describe('standard:connect', () => {
  it('triggers the grant flow via widget.connect (not the EVM provider)', async () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })

    await wallet.features['standard:connect'].connect()

    // Connect goes through the chain-agnostic transport with Solana clusters —
    // never through the EVM `eip1193Provider.wallet_connect`.
    expect(sdk.connect).toHaveBeenCalledWith(
      expect.objectContaining({ networks: expect.arrayContaining(['solana:mainnet']) })
    )
  })

  it('returns WalletAccount[] for Solana accounts', async () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })

    const result = await wallet.features['standard:connect'].connect()

    expect(result.accounts).toHaveLength(1)
    const account = result.accounts[0]!
    expect(account.address).toBe('9noXzpXnrTVMhCBwmGKxuSnBVABVxYQJkijbkB5Nqzzd')
    expect(account.chains).toContain(SOLANA_MAINNET_CHAIN)
    expect(account.publicKey).toBeInstanceOf(Uint8Array)
  })

  it('updates wallet.accounts after connect', async () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })

    expect(wallet.accounts).toHaveLength(0)
    await wallet.features['standard:connect'].connect()
    expect(wallet.accounts).toHaveLength(1)
  })

  it('skips non-Solana accounts', async () => {
    const sdk = createMockSdk({
      accounts: [
        { type: 'eip155', chain: 1, address: '0xabc', network: 'eip155:1' },
        {
          type: 'solana',
          address: '9noXzpXnrTVMhCBwmGKxuSnBVABVxYQJkijbkB5Nqzzd',
          network: 'solana:mainnet'
        }
      ]
    })
    const wallet = createNarvalWallet({ widget: sdk as any })

    const result = await wallet.features['standard:connect'].connect()

    expect(result.accounts).toHaveLength(1)
    expect(result.accounts[0]!.chains).toContain(SOLANA_MAINNET_CHAIN)
  })

  it('returns empty accounts when no Solana accounts exist', async () => {
    const sdk = createMockSdk({
      accounts: [{ type: 'eip155', chain: 1, address: '0xabc', network: 'eip155:1' }]
    })
    const wallet = createNarvalWallet({ widget: sdk as any })

    const result = await wallet.features['standard:connect'].connect()
    expect(result.accounts).toHaveLength(0)
  })
})

describe('standard:disconnect', () => {
  it('disconnects via widget.disconnect (not the EVM provider)', async () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })

    await wallet.features['standard:disconnect'].disconnect()

    expect(sdk.disconnect).toHaveBeenCalled()
  })

  it('clears wallet.accounts and emits change event', async () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })

    await wallet.features['standard:connect'].connect()
    expect(wallet.accounts).toHaveLength(1)

    const listener = jest.fn()
    wallet.features['standard:events'].on('change', listener)

    await wallet.features['standard:disconnect'].disconnect()

    expect(wallet.accounts).toHaveLength(0)
    expect(listener).toHaveBeenCalledWith({ accounts: [] })
  })
})

// ---------------------------------------------------------------------------
// solana:signAndSendTransaction — round-trip through the widget transport
// ---------------------------------------------------------------------------

describe('solana:signAndSendTransaction', () => {
  it('encodes transaction bytes as base64 and calls widget.request with the send type', async () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    const account = mainnetAccount()
    const txBytes = new Uint8Array([1, 2, 3, 4])

    const results = await wallet.features['solana:signAndSendTransaction'].signAndSendTransaction({
      account,
      chain: SOLANA_MAINNET_CHAIN,
      transaction: txBytes
    })

    expect(sdk.request).toHaveBeenCalledWith(
      MessageType.SOLANA_SIGN_AND_SEND_TRANSACTION_REQUEST,
      expect.objectContaining({
        // The requested signer is sent so the widget can verify + sign from it.
        from: account.address,
        transaction: btoa(String.fromCharCode(1, 2, 3, 4)),
        chain: 'solana:mainnet'
      })
    )
    expect(results).toHaveLength(1)
    expect(results[0]!.signature).toBeInstanceOf(Uint8Array)
  })

  it('does NOT forward minContextSlot — the backend sol_sendTransaction params do not accept it', async () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    const account = mainnetAccount()

    await wallet.features['solana:signAndSendTransaction'].signAndSendTransaction({
      account,
      chain: SOLANA_MAINNET_CHAIN,
      transaction: new Uint8Array([1]),
      options: { minContextSlot: 1000 }
    })

    expect(sdk.request).toHaveBeenCalledWith(
      MessageType.SOLANA_SIGN_AND_SEND_TRANSACTION_REQUEST,
      expect.not.objectContaining({ minContextSlot: expect.anything() })
    )
  })

  it('returns Uint8Array signatures (not strings)', async () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    const account = mainnetAccount()

    const results = await wallet.features['solana:signAndSendTransaction'].signAndSendTransaction({
      account,
      chain: SOLANA_MAINNET_CHAIN,
      transaction: new Uint8Array([1])
    })

    expect(results[0]!.signature).toBeInstanceOf(Uint8Array)
    expect(typeof results[0]!.signature).not.toBe('string')
  })

  it('processes multiple inputs in a single call', async () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    const account = mainnetAccount()

    const results = await wallet.features['solana:signAndSendTransaction'].signAndSendTransaction(
      { account, chain: SOLANA_MAINNET_CHAIN, transaction: new Uint8Array([1]) },
      { account, chain: SOLANA_MAINNET_CHAIN, transaction: new Uint8Array([2]) }
    )

    expect(results).toHaveLength(2)
    expect(sdk.request).toHaveBeenCalledTimes(2)
  })
})

// ---------------------------------------------------------------------------
// Cluster mismatch → throws clear error
// ---------------------------------------------------------------------------

describe('cluster mismatch', () => {
  it('signAndSendTransaction throws when account.chains does not include the requested chain', async () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    const mainnetOnlyAccount = mainnetAccount() // chains = ['solana:mainnet']

    await expect(
      wallet.features['solana:signAndSendTransaction'].signAndSendTransaction({
        account: mainnetOnlyAccount,
        chain: SOLANA_DEVNET_CHAIN,
        transaction: new Uint8Array([1, 2, 3])
      })
    ).rejects.toThrow(/Cluster mismatch/)
  })

  it('error message names the account address and authorized chains', async () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    const mainnetOnlyAccount = mainnetAccount()

    let error: Error | undefined
    try {
      await wallet.features['solana:signAndSendTransaction'].signAndSendTransaction({
        account: mainnetOnlyAccount,
        chain: SOLANA_DEVNET_CHAIN,
        transaction: new Uint8Array([1])
      })
    } catch (e) {
      error = e as Error
    }

    expect(error).toBeDefined()
    expect(error!.message).toContain(mainnetOnlyAccount.address)
    expect(error!.message).toContain(SOLANA_MAINNET_CHAIN)
    expect(error!.message).toContain(SOLANA_DEVNET_CHAIN)
  })

  it('signAndSendTransaction succeeds when account is devnet and chain is devnet', async () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    const devnet = devnetAccount()

    await expect(
      wallet.features['solana:signAndSendTransaction'].signAndSendTransaction({
        account: devnet,
        chain: SOLANA_DEVNET_CHAIN,
        transaction: new Uint8Array([1])
      })
    ).resolves.toHaveLength(1)
  })

  it('widget.request is NOT called on cluster mismatch', async () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    const mainnetOnly = mainnetAccount()

    try {
      await wallet.features['solana:signAndSendTransaction'].signAndSendTransaction({
        account: mainnetOnly,
        chain: SOLANA_DEVNET_CHAIN,
        transaction: new Uint8Array([1])
      })
    } catch (_) {
      // expected
    }

    expect(sdk.request).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// solana:signMessage — round-trip
// ---------------------------------------------------------------------------

describe('solana:signMessage', () => {
  it('converts message Uint8Array to hex and calls widget.request with the signMessage type', async () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    const account = mainnetAccount()
    const messageBytes = new Uint8Array([0xde, 0xad, 0xbe, 0xef])

    await wallet.features['solana:signMessage'].signMessage({ account, message: messageBytes })

    expect(sdk.request).toHaveBeenCalledWith(
      MessageType.SOLANA_SIGN_MESSAGE_REQUEST,
      expect.objectContaining({ from: account.address, message: '0xdeadbeef' })
    )
  })

  it('returns bytes decoded from the backend base58 signature', async () => {
    const sdk = createMockSdk({ signMessageSignature: MOCK_SIG })
    const wallet = createNarvalWallet({ widget: sdk as any })
    const account = mainnetAccount()

    const results = await wallet.features['solana:signMessage'].signMessage({
      account,
      message: new Uint8Array([1, 2])
    })

    expect(results[0]!.signature).toBeInstanceOf(Uint8Array)
    // 64-byte ed25519 signature decoded from the base58 string above.
    expect(results[0]!.signature.length).toBeGreaterThan(0)
  })

  it('returns both signature and signedMessage fields (Wallet Standard SolanaSignMessageOutput)', async () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    const account = mainnetAccount()
    const messageBytes = new Uint8Array([1, 2])

    const results = await wallet.features['solana:signMessage'].signMessage({
      account,
      message: messageBytes
    })

    expect(results[0]!.signedMessage).toBeInstanceOf(Uint8Array)
    expect(results[0]!.signedMessage).toEqual(messageBytes)
    expect(results[0]!.signature).toBeInstanceOf(Uint8Array)
  })

  it('throws when account has no chains', async () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    const accountNoChains: WalletAccount = {
      address: '9noXzpXnrTVMhCBwmGKxuSnBVABVxYQJkijbkB5Nqzzd',
      publicKey: new Uint8Array(32),
      chains: [],
      features: []
    }

    await expect(
      wallet.features['solana:signMessage'].signMessage({
        account: accountNoChains,
        message: new Uint8Array([1])
      })
    ).rejects.toThrow(/no authorized Solana chains/)
  })
})

// ---------------------------------------------------------------------------
// registerNarvalWallet — Wallet Standard discovery events
// ---------------------------------------------------------------------------

describe('registerNarvalWallet — register an existing wallet', () => {
  it('dispatches wallet-standard:register-wallet immediately on load (sync dispatch)', () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    const fakeWindow = createFakeWindow()

    registerNarvalWallet(wallet, fakeWindow as any)

    expect(fakeWindow.dispatchEvent).toHaveBeenCalled()
    const dispatchedEvent = (fakeWindow.dispatchEvent as jest.Mock).mock.calls[0]![0] as CustomEvent
    expect(dispatchedEvent.type).toBe('wallet-standard:register-wallet')
  })

  it('register-wallet event detail is a function that calls register with the wallet', () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    const fakeWindow = createFakeWindow()

    registerNarvalWallet(wallet, fakeWindow as any)

    const event = (fakeWindow.dispatchEvent as jest.Mock).mock.calls[0]![0] as CustomEvent
    const registerMock = jest.fn()
    event.detail({ register: registerMock })
    expect(registerMock).toHaveBeenCalledWith(wallet)
  })

  it('listens for wallet-standard:app-ready to handle late dApp loads', () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    const fakeWindow = createFakeWindow()

    registerNarvalWallet(wallet, fakeWindow as any)

    expect(fakeWindow.addEventListener).toHaveBeenCalledWith('wallet-standard:app-ready', expect.any(Function))
  })

  it('responds to wallet-standard:app-ready by calling register (order-agnostic)', () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    const fakeWindow = createFakeWindow()

    registerNarvalWallet(wallet, fakeWindow as any)

    const registerMock = jest.fn()
    const appReadyEvent = new CustomEvent('wallet-standard:app-ready', {
      detail: { register: registerMock }
    })
    fakeWindow.dispatchEvent(appReadyEvent)

    expect(registerMock).toHaveBeenCalledWith(wallet)
  })

  it('returns { wallet, unregister } echoing the same wallet instance back', () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    const fakeWindow = createFakeWindow()

    const result = registerNarvalWallet(wallet, fakeWindow as any)

    expect(result.wallet).toBe(wallet)
    expect(typeof result.unregister).toBe('function')
  })

  it('unregister() removes the app-ready listener', () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    const fakeWindow = createFakeWindow()

    const { unregister } = registerNarvalWallet(wallet, fakeWindow as any)
    unregister()

    expect(fakeWindow.removeEventListener).toHaveBeenCalledWith('wallet-standard:app-ready', expect.any(Function))
  })

  it('handles undefined window gracefully (SSR / Node)', () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    expect(() => registerNarvalWallet(wallet, undefined as any)).not.toThrow()
  })
})

describe('registerNarvalWallet — create + register from a config', () => {
  it('builds a wallet from the config and registers it', () => {
    const sdk = createMockSdk()
    const fakeWindow = createFakeWindow()

    const { wallet } = registerNarvalWallet({ widget: sdk as any }, fakeWindow as any)

    // A real wallet object was created...
    expect(wallet.version).toBe('1.0.0')
    expect('standard:connect' in wallet.features).toBe(true)
    // ...and the same instance was announced via register-wallet.
    const event = (fakeWindow.dispatchEvent as jest.Mock).mock.calls[0]![0] as CustomEvent
    const registerMock = jest.fn()
    event.detail({ register: registerMock })
    expect(registerMock).toHaveBeenCalledWith(wallet)
  })

  it('honours name / clusters overrides on the config', () => {
    const sdk = createMockSdk()
    const fakeWindow = createFakeWindow()

    const { wallet } = registerNarvalWallet(
      { widget: sdk as any, name: 'My Wallet', clusters: [SOLANA_DEVNET_CHAIN] },
      fakeWindow as any
    )

    expect(wallet.name).toBe('My Wallet')
    expect(wallet.chains).toEqual([SOLANA_DEVNET_CHAIN])
  })
})

// ---------------------------------------------------------------------------
// wallet.chains vs account.chains semantics
// ---------------------------------------------------------------------------

describe('wallet.chains vs account.chains', () => {
  it('wallet.chains includes mainnet AND devnet regardless of session', () => {
    const sdk = createMockSdk()
    const wallet = createNarvalWallet({ widget: sdk as any })
    expect(wallet.chains).toContain(SOLANA_MAINNET_CHAIN)
    expect(wallet.chains).toContain(SOLANA_DEVNET_CHAIN)
  })

  it('account.chains reflects only the auth-ed cluster (mainnet only)', async () => {
    const sdk = createMockSdk({
      accounts: [
        {
          type: 'solana',
          address: '9noXzpXnrTVMhCBwmGKxuSnBVABVxYQJkijbkB5Nqzzd',
          network: 'solana:mainnet'
        }
      ]
    })
    const wallet = createNarvalWallet({ widget: sdk as any })
    const { accounts } = await wallet.features['standard:connect'].connect()

    expect(accounts).toHaveLength(1)
    expect(accounts[0]!.chains).toContain(SOLANA_MAINNET_CHAIN)
    expect(accounts[0]!.chains).not.toContain(SOLANA_DEVNET_CHAIN)
  })

  it('account.chains reflects only devnet when user auth-ed devnet only', async () => {
    const sdk = createMockSdk({
      accounts: [
        {
          type: 'solana',
          address: '9noXzpXnrTVMhCBwmGKxuSnBVABVxYQJkijbkB5Nqzzd',
          network: 'solana:devnet'
        }
      ]
    })
    const wallet = createNarvalWallet({ widget: sdk as any })
    const { accounts } = await wallet.features['standard:connect'].connect()

    expect(accounts[0]!.chains).toContain(SOLANA_DEVNET_CHAIN)
    expect(accounts[0]!.chains).not.toContain(SOLANA_MAINNET_CHAIN)
  })
})

// ---------------------------------------------------------------------------
// standard:connect — silent (auto-connect): restore only, never grant
// ---------------------------------------------------------------------------

describe('standard:connect — silent', () => {
  it('does NOT open the grant flow; only reads the existing session', async () => {
    const sdk = createMockSdk({
      getConnectionDetails: jest.fn().mockResolvedValue({
        accounts: [
          { type: 'solana', address: '9noXzpXnrTVMhCBwmGKxuSnBVABVxYQJkijbkB5Nqzzd', network: 'solana:mainnet' }
        ]
      })
    })
    const wallet = createNarvalWallet({ widget: sdk as any })

    const result = await wallet.features['standard:connect'].connect({ silent: true })

    expect(sdk.connect).not.toHaveBeenCalled()
    expect(sdk.getConnectionDetails).toHaveBeenCalled()
    expect(result.accounts).toHaveLength(1)
  })

  it('returns empty accounts (no grant flow) when there is no existing session', async () => {
    const sdk = createMockSdk() // getConnectionDetails resolves undefined
    const wallet = createNarvalWallet({ widget: sdk as any })

    const result = await wallet.features['standard:connect'].connect({ silent: true })

    expect(sdk.connect).not.toHaveBeenCalled()
    expect(result.accounts).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// Account mapping — one WalletAccount per address, chains merged + compared
// ---------------------------------------------------------------------------

describe('account mapping — chains merged per address', () => {
  const ADDR = '9noXzpXnrTVMhCBwmGKxuSnBVABVxYQJkijbkB5Nqzzd'

  it('merges the same pubkey on mainnet+devnet into one account with both chains', async () => {
    const sdk = createMockSdk({
      accounts: [
        { type: 'solana', address: ADDR, network: 'solana:mainnet' },
        { type: 'solana', address: ADDR, network: 'solana:devnet' }
      ]
    })
    const wallet = createNarvalWallet({ widget: sdk as any })
    const { accounts } = await wallet.features['standard:connect'].connect()

    expect(accounts).toHaveLength(1)
    expect(accounts[0]!.chains).toEqual(expect.arrayContaining([SOLANA_MAINNET_CHAIN, SOLANA_DEVNET_CHAIN]))
    expect(accounts[0]!.chains).toHaveLength(2)
  })

  it('emits change when the same address switches cluster (chains compared, not just address)', () => {
    let sessionCb: ((s: unknown) => void) | undefined
    const sdk = createMockSdk({
      on: jest.fn((event: string, cb: (s: unknown) => void) => {
        if (event === 'sessionChanged') sessionCb = cb
      })
    })
    const wallet = createNarvalWallet({ widget: sdk as any })

    sessionCb!({ accounts: [{ type: 'solana', address: ADDR, network: 'solana:mainnet' }] })
    expect(wallet.accounts[0]!.chains).toEqual([SOLANA_MAINNET_CHAIN])

    const listener = jest.fn()
    wallet.features['standard:events'].on('change', listener)

    // Same address, different cluster — an address-only equality check would miss this.
    sessionCb!({ accounts: [{ type: 'solana', address: ADDR, network: 'solana:devnet' }] })
    expect(listener).toHaveBeenCalled()
    expect(wallet.accounts[0]!.chains).toEqual([SOLANA_DEVNET_CHAIN])
  })
})
