import { z } from 'zod'

// https://twitter.com/mattpocockuk/status/1622730173446557697?s=20&t=NdpAcmEFXY01xkqU3KO0Mg
export type Compute<type> = { [key in keyof type]: type[key] } & unknown

export const PermissionPolicies = z
  .object({
    policies: z.array(
      z.object({
        id: z.string().optional(),
        label: z.string().optional(),
        conditions: z.array(
          z.object({
            path: z.string(),
            value: z.any(),
            operator: z.string()
          })
        )
      })
    )
  })
  .describe('Custom policies for access control')
export type PermissionPolicies = z.infer<typeof PermissionPolicies>

// EVM (eip155) branch — mirrors connect-shared Eip155AccessRequestBase
const Eip155GrantRequestAccess = z
  .object({
    type: z.literal('eip155').describe('Account/namespace type for EVM chains'),
    actions: z.array(z.string()).min(1).describe('JSON-RPC methods permitted for this access'),
    networks: z.array(z.string()).min(1).describe('Network IDs in CAIP-2 format (e.g. "eip155:1")'),
    chains: z.array(z.number()).optional().describe('EVM chains by numeric chainId'),
    protocolPreset: z.array(z.string()).optional().describe('Protocol preset(s) for this access'),
    permissions: PermissionPolicies.optional()
  })
  .superRefine((data, ctx) => {
    const hasProtocolPreset = Array.isArray(data.protocolPreset) && data.protocolPreset.length > 0
    const hasPermissions = !!data.permissions?.policies && data.permissions.policies.length > 0
    if (!hasProtocolPreset && !hasPermissions) {
      ctx.addIssue({ code: 'custom', message: 'Must have either protocolPreset or permissions.policies' })
    }
  })

// Solana branch — mirrors connect-shared SolanaAccessRequestBase
const SolanaGrantRequestAccess = z
  .object({
    type: z.literal('solana').describe('Account/namespace type for Solana'),
    actions: z.array(z.string()).min(1).describe('Methods permitted (e.g. sol_sendTransaction, sol_signMessage)'),
    networks: z
      .array(z.string())
      .min(1)
      .describe('Network IDs in CAIP-2 format, e.g. ["solana:mainnet", "solana:devnet"]'),
    protocolPreset: z.array(z.string()).optional().describe('Protocol preset(s) for this access'),
    permissions: PermissionPolicies.optional()
  })
  .superRefine((data, ctx) => {
    const hasProtocolPreset = Array.isArray(data.protocolPreset) && data.protocolPreset.length > 0
    const hasPermissions = !!data.permissions?.policies && data.permissions.policies.length > 0
    if (!hasProtocolPreset && !hasPermissions) {
      ctx.addIssue({ code: 'custom', message: 'Must have either protocolPreset or permissions.policies' })
    }
  })

/**
 * Widened discriminated union for GrantRequest access entries.
 * Admits both EVM (eip155) and Solana namespace entries.
 *
 * Mirrors connect-shared ConnectGrantRequestAccess — widened during NAR-2629
 * (M1). This SDK was missed; NAR-2655 (M2 day-one) adds the Solana branch so
 * the SDK no longer rejects Solana grant payloads emitted by the backend.
 *
 * Pattern: local mirror (not re-export) because connect-shared is an internal
 * monorepo package and is not listed as a dependency of this published SDK.
 */
export const ConnectGrantRequestAccess = z
  .discriminatedUnion('type', [Eip155GrantRequestAccess, SolanaGrantRequestAccess])
  .describe('V2 Access object in GrantRequest.accessToken.access')
export type ConnectGrantRequestAccess = z.infer<typeof ConnectGrantRequestAccess>

export const Account = z.object({
  type: z.string().optional().describe('The type of the account.'),
  // EVM accounts carry a numeric chain (derived from CAIP-2 network) for dApp
  // convenience. Solana accounts have no numeric chain analogue — `network`
  // (e.g. "solana:mainnet") is their canonical identifier. Optional so the
  // schema admits both namespaces; consumers narrow by `type` or by reading
  // `network`. Mirrors store-side SessionAccount union (widget app.store.ts).
  chain: z.number().optional().describe('Chain ID for EVM accounts (derived from network); absent for Solana'),
  address: z.string().describe('The address of the account.'),
  accountId: z.string().optional().describe('The Account ID for this access'),
  label: z.string().optional().describe('The label of the account.'),
  network: z.string().describe('Network ID in CAIP-2 format (e.g., eip155:1, solana:mainnet)')
})
export type Account = z.infer<typeof Account>
