/**
 * Unit tests for the dependency-free Solana byte codecs.
 *
 * base58 is the highest-risk hand-rolled piece (it replaces `bs58`), so it is
 * verified against real Solana vectors and adversarial round-trips: leading-zero
 * preservation, the full 64-byte ed25519 signature range, and the alphabet's
 * excluded characters.
 */

import { base58Decode, base58Encode, bytesToBase64, bytesToHex } from '../../codec'

describe('base58 — real production vectors', () => {
  it('decodes the Wrapped SOL mint address (32-byte SPL mint pubkey)', () => {
    // Canonical Wrapped SOL mint — a well-known 32-byte public key.
    // https://solscan.io/token/So11111111111111111111111111111111111111112
    const WRAPPED_SOL_MINT = 'So11111111111111111111111111111111111111112'
    const decoded = base58Decode(WRAPPED_SOL_MINT)
    expect(decoded).toBeInstanceOf(Uint8Array)
    expect(decoded).toHaveLength(32)
    expect(decoded[0]).toBe(6)
    expect(decoded[31]).toBe(1)
    expect(base58Encode(decoded)).toBe(WRAPPED_SOL_MINT)
  })

  it('round-trips a 64-byte ed25519 signature', () => {
    const sigBytes = new Uint8Array(64)
    for (let i = 0; i < 64; i++) sigBytes[i] = (i * 7 + 13) % 256 // deterministic, non-trivial
    const encoded = base58Encode(sigBytes)
    expect(encoded.length).toBeGreaterThanOrEqual(85)
    expect(encoded.length).toBeLessThanOrEqual(88)
    expect(base58Decode(encoded)).toEqual(sigBytes)
  })

  it('round-trips a 32-byte public key (full byte range)', () => {
    const key = new Uint8Array(32)
    for (let i = 0; i < 32; i++) key[i] = (i * 37 + 251) % 256
    expect(base58Decode(base58Encode(key))).toEqual(key)
  })
})

describe('base58 — leading zeros', () => {
  it("encodes a single zero byte as '1'", () => {
    expect(base58Encode(new Uint8Array([0]))).toBe('1')
  })

  it("decodes '1' to a single zero byte", () => {
    expect(base58Decode('1')).toEqual(new Uint8Array([0]))
  })

  it('preserves multiple leading zero bytes', () => {
    const bytes = new Uint8Array([0, 0, 0, 7, 8, 9])
    const encoded = base58Encode(bytes)
    expect(encoded.startsWith('111')).toBe(true)
    expect(base58Decode(encoded)).toEqual(bytes)
  })

  it('round-trips 32 zero bytes (system program id form)', () => {
    const zeros = new Uint8Array(32)
    expect(base58Decode(base58Encode(zeros))).toEqual(zeros)
  })
})

describe('base58 — alphabet', () => {
  it('throws on excluded characters (0, O, I, l)', () => {
    expect(() => base58Decode('0')).toThrow(/Invalid base58/)
    expect(() => base58Decode('O')).toThrow(/Invalid base58/)
    expect(() => base58Decode('I')).toThrow(/Invalid base58/)
    expect(() => base58Decode('l')).toThrow(/Invalid base58/)
  })

  it('throws on whitespace / punctuation', () => {
    expect(() => base58Decode('abc def')).toThrow(/Invalid base58/)
    expect(() => base58Decode('abc!')).toThrow(/Invalid base58/)
  })
})

describe('bytesToBase64', () => {
  it('encodes small payloads identically to btoa', () => {
    const bytes = new Uint8Array([1, 2, 3, 4])
    expect(bytesToBase64(bytes)).toBe(btoa(String.fromCharCode(1, 2, 3, 4)))
  })

  it('round-trips a large (>32 KB) payload without stack overflow', () => {
    const big = new Uint8Array(40_000)
    for (let i = 0; i < big.length; i++) big[i] = i % 256
    const b64 = bytesToBase64(big)
    const decoded = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    expect(decoded).toEqual(big)
  })
})

describe('bytesToHex', () => {
  it('encodes bytes as zero-padded lowercase hex (no 0x prefix)', () => {
    expect(bytesToHex(new Uint8Array([0xde, 0xad, 0xbe, 0xef]))).toBe('deadbeef')
    expect(bytesToHex(new Uint8Array([0x00, 0x0f, 0xa0]))).toBe('000fa0')
  })

  it('returns empty string for empty input', () => {
    expect(bytesToHex(new Uint8Array([]))).toBe('')
  })
})
