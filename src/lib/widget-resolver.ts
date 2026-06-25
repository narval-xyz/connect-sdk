/**
 * Widget resolution + caching for chain-specific SDK entry points.
 *
 * Each chain entry (`@narval-xyz/connect/solana`, `@narval-xyz/connect/cosmos`,
 * etc.) accepts a discriminated `WidgetInput` — either a raw widget config or
 * a pre-built `NarvalConnectWidget` instance. This module exposes the two
 * pieces a chain entry needs to honour that contract:
 *
 * - `WidgetInput`  — the public union type.
 * - `resolveWidget` — converts the input into a `NarvalConnectWidget`, using
 *   a module-scoped cache keyed by `JSON.stringify(config)` so that a dApp
 *   passing the same config to multiple chain entries (e.g. Solana + EVM)
 *   gets the same widget instance under the hood.
 *
 * Explicit `{ widget }` callers bypass the cache entirely and own the widget
 * lifecycle themselves — useful when a dApp manages many chain integrations
 * and wants a single, explicit widget reference.
 *
 * Both SDK doors resolve through this module: the Solana entry
 * (`createNarvalWallet`) and the wagmi entry (`wagmi/narval-connector.ts`,
 * via `narval()`). So a multichain dApp that passes the SAME `{ config }` — or the
 * SAME `{ widget }` — to both gets one widget instance: one iframe, one session,
 * one grant across EVM + Solana. The wagmi connector keeps its own primary/secondary
 * connector bookkeeping on top of the shared widget this resolver returns.
 */

import { NarvalConnectWidget, type NarvalConnectWidgetConfig } from './widget.js'

/**
 * Either pass raw widget config (factory will build + cache the widget) or
 * a pre-built widget instance (caller owns lifecycle).
 */
export type WidgetInput = { config: NarvalConnectWidgetConfig } | { widget: NarvalConnectWidget }

// Module-scoped cache. Two factory calls with identical config get the same
// widget. Keys are JSON-stringified config; identity of the input object
// doesn't matter.
const widgetCache: Record<string, NarvalConnectWidget> = {}

function getOrCreateWidget(config: NarvalConnectWidgetConfig): NarvalConnectWidget {
  const key = JSON.stringify(config)
  if (!widgetCache[key]) {
    widgetCache[key] = new NarvalConnectWidget(config)
  }
  return widgetCache[key]!
}

/**
 * Resolve a `WidgetInput` to a `NarvalConnectWidget`. Returns the explicit
 * widget if provided, otherwise builds (or returns the cached) widget from
 * the config.
 */
export function resolveWidget(input: WidgetInput): NarvalConnectWidget {
  // Truthy check (not just `'widget' in input`): an object carrying a
  // `widget: undefined` key alongside a real `config` — e.g. from object spread
  // `{ ...base, widget: maybeWidget }` — must fall through to the config branch
  // rather than returning `undefined`.
  if ('widget' in input && input.widget) return input.widget
  if ('config' in input && input.config) return getOrCreateWidget(input.config)
  throw new Error('resolveWidget requires either a `config` or a pre-built `widget`')
}
