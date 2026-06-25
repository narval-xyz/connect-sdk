/**
 * wagmi `narval()` connector — widget resolution / multichain sharing.
 *
 * Regression for the bug that left the SDK unable to serve a true EVM+Solana
 * dApp: the wagmi connector used to keep its OWN widget cache and reject the
 * `{ widget }` form, so EVM (wagmi) and Solana (wallet-standard) could not share
 * one widget → two iframes / sessions / grants. The connector now resolves
 * through the SAME `resolveWidget` cache the `/solana` entry uses.
 *
 * Harness: drive the real connector with real `NarvalConnectWidget`s. Widget
 * construction is DOM-free here — `core.start()` short-circuits with `hasSession`
 * mocked false — and we spy each widget's `getConnectionDetails` directly, so no
 * iframe/transport is involved. `jest.resetModules()` per test gives the
 * module-scoped `connectorInstances` + resolver cache a clean slate (otherwise
 * two non-secondary connectors across tests would trip the single-primary guard).
 */

jest.mock('../../../lib/has-session.storage', () => ({
  hasSession: jest.fn(() => false),
  setHasSession: jest.fn(),
  clearHasSession: jest.fn()
}))

// `@wagmi/core` ships ESM that this package's jest transform doesn't process
// (the reason there was no wagmi connector spec before). These tests exercise
// `narval()`'s widget RESOLUTION + registration, which runs before the wagmi
// `createConnector` callback is ever invoked — so a thin stub is sufficient and
// keeps the test off the un-transformed dependency.
jest.mock('@wagmi/core', () => ({
  createConnector: (creator: unknown) => creator,
  extractRpcUrls: () => []
}))

/* eslint-disable @typescript-eslint/no-explicit-any */
type ConnectorModule = typeof import('../../narval-connector')
type ResolverModule = typeof import('../../../lib/widget-resolver')
type WidgetModule = typeof import('../../../lib/widget')

let narval: ConnectorModule['narval']
let getConnectionDetails: ConnectorModule['getConnectionDetails']
let resolveWidget: ResolverModule['resolveWidget']
let NarvalConnectWidget: WidgetModule['NarvalConnectWidget']

const CONFIG = { clientId: 'dev-client-1', env: 'development' as const }
const DETAILS = { connectionId: 'c1', provider: 'litewallet', accounts: [] } as any

beforeEach(() => {
  jest.resetModules()
  ;({ narval, getConnectionDetails } = require('../../narval-connector'))
  ;({ resolveWidget } = require('../../../lib/widget-resolver'))
  ;({ NarvalConnectWidget } = require('../../../lib/widget'))
})

describe('narval() widget resolution', () => {
  it('accepts the { widget } form (previously threw "Narval config is required")', () => {
    const widget = new NarvalConnectWidget(CONFIG)
    expect(() => narval({ widget })).not.toThrow()
  })

  it('registers the explicit { widget } as the primary for getConnectionDetails()', async () => {
    const widget = new NarvalConnectWidget(CONFIG)
    jest.spyOn(widget, 'getConnectionDetails').mockResolvedValue(DETAILS)

    narval({ widget })

    // No-arg query resolves to the primary (only) connector's widget.
    await expect(getConnectionDetails()).resolves.toEqual(DETAILS)
  })

  it('still accepts the { config } form', () => {
    expect(() => narval({ config: CONFIG })).not.toThrow()
  })

  it('resolves { config } through the SHARED resolver cache the Solana entry uses', async () => {
    // The exact instance `createNarvalWallet({ config })` would resolve for
    // this config. If the connector routes through the shared cache, narval() must
    // reuse THIS widget rather than building its own.
    const shared = resolveWidget({ config: CONFIG })
    jest.spyOn(shared, 'getConnectionDetails').mockResolvedValue(DETAILS)

    narval({ config: CONFIG })

    // Querying by config hits the connector's registered widget — proving it IS
    // the shared resolver instance (one widget across both SDK doors).
    await expect(getConnectionDetails(CONFIG)).resolves.toEqual(DETAILS)
  })

  it('enforces a single primary; a rejected setup does not corrupt the registry', async () => {
    const a = new NarvalConnectWidget(CONFIG)
    const b = new NarvalConnectWidget({ clientId: 'dev-client-2', env: 'development' })
    jest.spyOn(a, 'getConnectionDetails').mockResolvedValue(DETAILS)

    narval({ widget: a })
    // Second non-secondary connector over a DIFFERENT widget → rejected.
    expect(() => narval({ widget: b })).toThrow('one primary instance')

    // The rejected `b` must NOT have been registered: the primary is still `a`.
    // (Guards the validate-before-push fix — pushing then throwing would leave a
    // corrupt entry and make the next assertion pass for the wrong reason.)
    await expect(getConnectionDetails()).resolves.toEqual(DETAILS)

    // A secondary alongside the primary is accepted — and because `b` was NOT
    // left in the registry, this exercises the real path, not a dedup short-circuit.
    expect(() => narval({ widget: b, overrides: { isSecondary: true } })).not.toThrow()
  })

  it('falls through to the config widget when widget is undefined alongside a config', () => {
    // `{ ...base, widget: maybeWidget }` with maybeWidget === undefined must not
    // resolve to `undefined` (which would crash on widget.debug / getProvider).
    expect(() => narval({ widget: undefined, config: CONFIG } as any)).not.toThrow()
  })

  it('counts the same widget once (no false single-primary trip on reuse)', () => {
    const widget = new NarvalConnectWidget(CONFIG)
    narval({ widget })
    expect(() => narval({ widget })).not.toThrow()
  })
})
