/**
 * resolveWidget — the shared widget cache behind BOTH SDK doors
 * (`@narval-xyz/connect/wagmi` `narval()` and `@narval-xyz/connect/solana`
 * `createNarvalWallet`). Widget identity here is exactly what lets a
 * multichain dApp run one iframe / session / grant across EVM + Solana, so the
 * cache + the robustness of the input discrimination are load-bearing.
 *
 * DOM-free: widget construction short-circuits with `hasSession` mocked false.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
import { NarvalConnectWidget } from '../../widget'
import { resolveWidget } from '../../widget-resolver'

jest.mock('../../has-session.storage', () => ({
  hasSession: jest.fn(() => false),
  setHasSession: jest.fn(),
  clearHasSession: jest.fn()
}))

describe('resolveWidget', () => {
  it('builds and caches one widget per config (same config → same instance)', () => {
    const config = { clientId: 'resolver-a', env: 'development' as const }
    const first = resolveWidget({ config })
    const second = resolveWidget({ config })
    expect(second).toBe(first)
  })

  it('returns distinct widgets for distinct configs', () => {
    const a = resolveWidget({ config: { clientId: 'resolver-b', env: 'development' } })
    const b = resolveWidget({ config: { clientId: 'resolver-c', env: 'development' } })
    expect(a).not.toBe(b)
  })

  it('returns the explicit { widget } untouched (bypasses the cache)', () => {
    const widget = new NarvalConnectWidget({ clientId: 'resolver-d', env: 'development' })
    expect(resolveWidget({ widget })).toBe(widget)
  })

  it('falls through to config when widget is undefined alongside a config', () => {
    // e.g. `{ ...base, widget: maybeWidget }` where maybeWidget is undefined.
    const config = { clientId: 'resolver-e', env: 'development' as const }
    const resolved = resolveWidget({ widget: undefined, config } as any)
    expect(resolved).toBeInstanceOf(NarvalConnectWidget)
    // …and it is the cached config widget, not a throwaway.
    expect(resolveWidget({ config })).toBe(resolved)
  })

  it('throws a clear error when neither config nor widget is usable', () => {
    expect(() => resolveWidget({} as any)).toThrow('requires either')
    expect(() => resolveWidget({ widget: undefined } as any)).toThrow('requires either')
  })
})
