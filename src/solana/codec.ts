/**
 * Tiny, dependency-free byte codecs for the Solana Wallet-Standard surface.
 *
 * The Connect SDK core depends only on `ox` + `zod`; the Solana subpath adds no
 * heavy deps (no `bs58`, no `@solana/web3.js`). Across the widget wire signatures
 * and public keys are base58 strings, transactions are base64 and messages are
 * hex — these helpers convert to/from the `Uint8Array`s the Wallet Standard uses.
 *
 * base58 uses the Bitcoin/Solana alphabet (no `0`, `O`, `I`, `l`) and preserves
 * leading-zero bytes as leading `'1'`s, matching `bs58` exactly.
 */

// Bitcoin/Solana base58 alphabet.
const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

/** Encode bytes to a base58 string (Solana address / signature form). */
export function base58Encode(bytes: Uint8Array): string {
  const digits: number[] = []
  for (const byte of bytes) {
    let carry = byte
    for (let j = 0; j < digits.length; j++) {
      carry += (digits[j] as number) << 8
      digits[j] = carry % 58
      carry = (carry / 58) | 0
    }
    while (carry > 0) {
      digits.push(carry % 58)
      carry = (carry / 58) | 0
    }
  }
  let out = ''
  // Preserve leading zero bytes as leading '1's.
  for (const byte of bytes) {
    if (byte !== 0) break
    out += '1'
  }
  for (let i = digits.length - 1; i >= 0; i--) {
    out += BASE58_ALPHABET[digits[i] as number]
  }
  return out
}

/** Decode a base58 string to bytes. Throws on any non-alphabet character. */
export function base58Decode(str: string): Uint8Array {
  const bytes: number[] = []
  for (const ch of str) {
    let carry = BASE58_ALPHABET.indexOf(ch)
    if (carry < 0) {
      throw new Error(`Invalid base58 character: "${ch}"`)
    }
    for (let j = 0; j < bytes.length; j++) {
      carry += (bytes[j] as number) * 58
      bytes[j] = carry & 0xff
      carry >>= 8
    }
    while (carry > 0) {
      bytes.push(carry & 0xff)
      carry >>= 8
    }
  }
  // Leading '1's map back to leading zero bytes.
  for (const ch of str) {
    if (ch !== '1') break
    bytes.push(0)
  }
  return new Uint8Array(bytes.reverse())
}

/**
 * Encode bytes to base64. Chunked through `String.fromCharCode` to avoid both
 * the arg-count limit and the spread stack-overflow on large (≥ ~1 KB) payloads.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

/** Encode bytes to a lowercase hex string (no `0x` prefix). */
export function bytesToHex(bytes: Uint8Array): string {
  let hex = ''
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}
