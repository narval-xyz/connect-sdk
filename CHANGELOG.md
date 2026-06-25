# Changelog

All notable changes to `@narval-xyz/connect` are recorded here. Newest first. Keep entries short — one line per change is fine.

Format per release:

```
## vX.Y.Z — YYYY-MM-DD
- Short bullet describing the change.
- Another bullet.
```

## Unreleased

- _add upcoming changes here; move to a versioned section when cutting the release._

## v1.1.0-rc.0 — 2026-06-25

- Add Solana support via a new `@narval-xyz/connect/solana` entrypoint exporting `createNarvalWallet` and `registerNarvalWallet` (Solana Wallet Standard registration).
- Make the core SDK chain-agnostic so a single widget instance and session can back both EVM and Solana in a multichain dApp.
- Export `resolveWidget` / `WidgetInput` from the package root for chain-specific entrypoints.

## v1.0.2 — 2026-06-19

- Add optional `minimizeAfterSubmit` config to auto-minimize the widget after a transaction is submitted, when no other transaction is pending user input (default: false).

## v1.0.1 — 2026-05-28

- Allow overriding `connector.type` via `NarvalConnectOverrides.type` for wallet kits that don't support the custom `narval` type.

## v1.0.0 — 2026-05-28

- Initial release.
