import { ConnectGrantRequestAccess } from '../../shared.types'

// Minimal valid EVM access entry — has networks + protocolPreset so both the
// min(1) constraint and superRefine pass.
const validEvmEntry = {
  type: 'eip155' as const,
  actions: ['eth_sendTransaction'],
  networks: ['eip155:1'],
  protocolPreset: ['morpho']
}

// Minimal valid Solana access entry.
const validSolanaEntry = {
  type: 'solana' as const,
  actions: ['sol_sendTransaction'],
  networks: ['solana:mainnet'],
  protocolPreset: ['native']
}

// A real Ed25519 Solana public key (44 base58 chars).
const VALID_SOLANA_PUBKEY = '9noXzpXnrTVMhCBwmGKxuSnBVABVxYQJkijbkB5Nqzzd'

// A well-known checksum EVM address.
const VALID_EVM_ADDRESS = '0x833589fCD6eDbF84A8BdA02913A4881e553A5B1A'

describe('ConnectGrantRequestAccess — EVM (eip155) branch', () => {
  it('accepts a minimal valid EVM entry', () => {
    expect(ConnectGrantRequestAccess.safeParse(validEvmEntry).success).toBe(true)
  })

  it('accepts an EVM entry with permissions.policies in lieu of protocolPreset', () => {
    const result = ConnectGrantRequestAccess.safeParse({
      type: 'eip155',
      actions: ['eth_sendTransaction'],
      networks: ['eip155:1'],
      permissions: {
        policies: [
          {
            conditions: [{ path: 'resource.address', value: VALID_EVM_ADDRESS, operator: 'eq' }]
          }
        ]
      }
    })
    expect(result.success).toBe(true)
  })

  it('rejects an EVM entry with missing networks field', () => {
    const result = ConnectGrantRequestAccess.safeParse({
      type: 'eip155',
      actions: ['eth_sendTransaction'],
      protocolPreset: ['morpho']
      // networks absent — EVM branch requires networks.min(1)
    })
    expect(result.success).toBe(false)
  })

  it('rejects an EVM entry with an empty networks array', () => {
    const result = ConnectGrantRequestAccess.safeParse({
      ...validEvmEntry,
      networks: []
    })
    expect(result.success).toBe(false)
  })

  it('rejects an EVM entry that has neither protocolPreset nor permissions.policies', () => {
    const result = ConnectGrantRequestAccess.safeParse({
      type: 'eip155',
      actions: ['eth_sendTransaction'],
      networks: ['eip155:1']
      // neither protocolPreset nor permissions — superRefine rejects
    })
    expect(result.success).toBe(false)
  })

  it('rejects an EVM entry with an empty actions array', () => {
    const result = ConnectGrantRequestAccess.safeParse({
      type: 'eip155',
      actions: [],
      networks: ['eip155:1'],
      protocolPreset: ['morpho']
    })
    expect(result.success).toBe(false)
  })
})

describe('ConnectGrantRequestAccess — Solana branch', () => {
  it('accepts a minimal valid Solana entry', () => {
    expect(ConnectGrantRequestAccess.safeParse(validSolanaEntry).success).toBe(true)
  })

  it('accepts a Solana entry with permissions.policies instead of protocolPreset', () => {
    const result = ConnectGrantRequestAccess.safeParse({
      type: 'solana',
      actions: ['sol_signMessage'],
      networks: ['solana:devnet'],
      permissions: {
        policies: [{ conditions: [{ path: 'resource.address', value: VALID_SOLANA_PUBKEY, operator: 'eq' }] }]
      }
    })
    expect(result.success).toBe(true)
  })

  it('rejects a Solana entry with no networks', () => {
    const result = ConnectGrantRequestAccess.safeParse({
      type: 'solana',
      actions: ['sol_sendTransaction'],
      protocolPreset: ['native']
      // networks absent — Solana branch requires networks.min(1)
    })
    expect(result.success).toBe(false)
  })

  it('rejects a Solana entry with an empty networks array', () => {
    const result = ConnectGrantRequestAccess.safeParse({
      ...validSolanaEntry,
      networks: []
    })
    expect(result.success).toBe(false)
  })

  it('rejects a Solana entry with neither protocolPreset nor permissions.policies', () => {
    const result = ConnectGrantRequestAccess.safeParse({
      type: 'solana',
      actions: ['sol_sendTransaction'],
      networks: ['solana:mainnet']
    })
    expect(result.success).toBe(false)
  })
})

describe('ConnectGrantRequestAccess — discriminator / cross-product rejections', () => {
  it('rejects an empty type field', () => {
    const result = ConnectGrantRequestAccess.safeParse({
      type: '',
      actions: ['eth_sendTransaction'],
      networks: ['eip155:1'],
      protocolPreset: ['morpho']
    })
    expect(result.success).toBe(false)
  })

  it('rejects an unknown type (e.g. "tvm")', () => {
    const result = ConnectGrantRequestAccess.safeParse({
      type: 'tvm',
      actions: ['tvm_sendTransaction'],
      networks: ['tvm:mainnet'],
      protocolPreset: ['native']
    })
    expect(result.success).toBe(false)
  })

  it('rejects an object with no type field at all', () => {
    const result = ConnectGrantRequestAccess.safeParse({
      actions: ['eth_sendTransaction'],
      networks: ['eip155:1'],
      protocolPreset: ['morpho']
    })
    expect(result.success).toBe(false)
  })
})
