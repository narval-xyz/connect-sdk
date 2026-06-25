/**
 * Unit tests for the @narval-xyz/connect/solana entry point (NAR-2655).
 *
 * Test surface:
 * 1. Factory exists and is a function.
 * 2. Factory returns a wallet object with the expected shape.
 * 3. Config overrides (name, clusters) are honoured.
 * 4. Defaults are applied correctly.
 * 5. Type exports compile (import-only assertions — no runtime assertion needed).
 * 6. No regression: wagmi entry point exports are unaffected.
 *
 * These assert the public contract (shape & defaults) of the real
 * `createNarvalWallet` implementation — the dependency-light Wallet Standard
 * wallet that drives connect/sign through the widget transport.
 */

import * as fs from 'fs'
import * as path from 'path'

import { createNarvalWallet } from '../../solana/wallet'
// Type-only imports — verify they compile without errors.
import type {
  NarvalWalletConfig,
  SolanaChainIdentifier,
  SolanaCluster,
  SolanaConnectAccount,
  SolanaConnectWallet,
  SolanaSignAndSendTransactionInput,
  SolanaSignAndSendTransactionOutput,
  SolanaSignMessageInput,
  SolanaSignMessageOutput
} from '../../solana/wallet'

// Suppress unused-variable TS errors for type-only assertions.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
type _TypeExportsCheck = [
  NarvalWalletConfig,
  SolanaChainIdentifier,
  SolanaCluster,
  SolanaConnectAccount,
  SolanaConnectWallet,
  SolanaSignAndSendTransactionInput,
  SolanaSignAndSendTransactionOutput,
  SolanaSignMessageInput,
  SolanaSignMessageOutput
]

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const MIN_CONFIG: NarvalWalletConfig = {
  config: { clientId: 'test-client-id' }
}

// ---------------------------------------------------------------------------
// Factory existence
// ---------------------------------------------------------------------------

describe('createNarvalWallet — factory', () => {
  it('is a function', () => {
    expect(typeof createNarvalWallet).toBe('function')
  })
})

// ---------------------------------------------------------------------------
// Returned wallet shape
// ---------------------------------------------------------------------------

describe('createNarvalWallet — returned wallet shape', () => {
  it('returns an object with the required Wallet Standard top-level properties', () => {
    const wallet = createNarvalWallet(MIN_CONFIG)

    expect(wallet).toBeDefined()
    expect(typeof wallet).toBe('object')
    expect(typeof wallet.name).toBe('string')
    expect(typeof wallet.icon).toBe('string')
    expect(wallet.version).toBe('1.0.0')
    expect(Array.isArray(wallet.accounts)).toBe(true)
    expect(Array.isArray(wallet.chains)).toBe(true)
    expect(typeof wallet.features).toBe('object')
  })

  it('has an empty accounts array on creation (not yet connected)', () => {
    const wallet = createNarvalWallet(MIN_CONFIG)
    expect(wallet.accounts).toHaveLength(0)
  })

  it('icon is a base64 data URI', () => {
    const wallet = createNarvalWallet(MIN_CONFIG)
    expect(wallet.icon.startsWith('data:image/')).toBe(true)
    expect(wallet.icon).toContain('base64,')
  })

  it('exposes the supported feature keys', () => {
    const wallet = createNarvalWallet(MIN_CONFIG)
    expect('standard:connect' in wallet.features).toBe(true)
    expect('standard:disconnect' in wallet.features).toBe(true)
    expect('standard:events' in wallet.features).toBe(true)
    expect('solana:signAndSendTransaction' in wallet.features).toBe(true)
    expect('solana:signMessage' in wallet.features).toBe(true)
  })

  it('does NOT advertise solana:signTransaction (backend has no action)', () => {
    const wallet = createNarvalWallet(MIN_CONFIG)
    expect('solana:signTransaction' in wallet.features).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

describe('createNarvalWallet — defaults', () => {
  it('defaults name to "Institutional Wallets"', () => {
    const wallet = createNarvalWallet(MIN_CONFIG)
    expect(wallet.name).toBe('Institutional Wallets')
  })

  it('defaults chains to both mainnet and devnet', () => {
    const wallet = createNarvalWallet(MIN_CONFIG)
    expect(wallet.chains).toContain('solana:mainnet')
    expect(wallet.chains).toContain('solana:devnet')
  })
})

// ---------------------------------------------------------------------------
// Config overrides
// ---------------------------------------------------------------------------

describe('createNarvalWallet — config overrides', () => {
  it('uses a custom name when provided', () => {
    const wallet = createNarvalWallet({ ...MIN_CONFIG, name: 'My Institutional Wallet' })
    expect(wallet.name).toBe('My Institutional Wallet')
  })

  it('restricts chains when clusters override is provided', () => {
    const clusters: readonly SolanaChainIdentifier[] = ['solana:mainnet']
    const wallet = createNarvalWallet({ ...MIN_CONFIG, clusters })
    expect(wallet.chains).toEqual(['solana:mainnet'])
    expect(wallet.chains).not.toContain('solana:devnet')
  })

  it('supports devnet-only cluster config', () => {
    const wallet = createNarvalWallet({ ...MIN_CONFIG, clusters: ['solana:devnet'] })
    expect(wallet.chains).toEqual(['solana:devnet'])
    expect(wallet.chains).not.toContain('solana:mainnet')
  })
})

// ---------------------------------------------------------------------------
// Idempotency — multiple calls return independent objects
// ---------------------------------------------------------------------------

describe('createNarvalWallet — multiple instances', () => {
  it('returns a fresh object on each call (not a singleton)', () => {
    const a = createNarvalWallet(MIN_CONFIG)
    const b = createNarvalWallet(MIN_CONFIG)
    expect(a).not.toBe(b)
  })
})

// ---------------------------------------------------------------------------
// No-regression: wagmi entry point source files still exist and are structured
// as expected.  We do NOT dynamically import them here because @wagmi/core and
// viem are peer-dep-only ESM modules that cannot be loaded in the Jest/CommonJS
// test environment.  The type-level check is sufficient; the full wagmi
// integration test lives in the wagmi connector's own test suite.
// ---------------------------------------------------------------------------

describe('wagmi entry point regression — source structure', () => {
  it('wagmi/index.ts exports file exists at expected path', () => {
    const wagmiIndexPath = path.resolve(__dirname, '../../wagmi/index.ts')
    expect(fs.existsSync(wagmiIndexPath)).toBe(true)
  })

  it('wagmi/narval-connector.ts exists at expected path', () => {
    const connectorPath = path.resolve(__dirname, '../../wagmi/narval-connector.ts')
    expect(fs.existsSync(connectorPath)).toBe(true)
  })

  it('wagmi/index.ts exports narval and getConnectionDetails by name', () => {
    const source: string = fs.readFileSync(path.resolve(__dirname, '../../wagmi/index.ts'), 'utf-8')
    expect(source).toContain('narval')
    expect(source).toContain('getConnectionDetails')
  })

  it('solana entry point does NOT re-export from wagmi (isolation preserved)', () => {
    const source: string = fs.readFileSync(path.resolve(__dirname, '../../solana/index.ts'), 'utf-8')
    expect(source).not.toContain('wagmi')
  })
})

// ---------------------------------------------------------------------------
// Package manifest: the ./solana subpath must be published from BOTH the
// in-repo package.json and the standalone publish manifest, and the SDK must
// stay dependency-light (no Wallet Standard packages, no bs58).
// ---------------------------------------------------------------------------

describe('package manifest — ./solana subpath + dependency-light', () => {
  const readPkg = (file: string) =>
    JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../', file), 'utf-8')) as {
      exports?: Record<string, unknown>
      typesVersions?: { '*'?: Record<string, unknown> }
      dependencies?: Record<string, string>
    }

  for (const file of ['package.json', 'package.standalone.json']) {
    it(`${file} exposes the ./solana export + typesVersions entry`, () => {
      const pkg = readPkg(file)
      expect(pkg.exports?.['./solana']).toBeDefined()
      expect(pkg.typesVersions?.['*']?.['solana']).toBeDefined()
    })

    it(`${file} declares no Wallet Standard / bs58 dependencies`, () => {
      const deps = readPkg(file).dependencies ?? {}
      expect(deps['bs58']).toBeUndefined()
      expect(deps['@wallet-standard/base']).toBeUndefined()
      expect(deps['@wallet-standard/features']).toBeUndefined()
      expect(deps['@solana/wallet-standard-chains']).toBeUndefined()
      expect(deps['@solana/wallet-standard-features']).toBeUndefined()
    })
  }
})
