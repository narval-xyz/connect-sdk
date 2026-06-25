import { z } from 'zod'
import { METHODS_REQUIRING_USER_INTERACTION } from '../shared/eip1193.types.js'
import { Account, ConnectGrantRequestAccess } from '../shared/shared.types.js'
import { Eip1193RpcRequest, transactionSubmitRequestSchema } from './types.js'

// ---------------------------------------------------------------------------
// Solana postMessage payload schemas
// ---------------------------------------------------------------------------

/**
 * Solana network identifier transmitted in Solana postMessage frames — the
 * CAIP-2 `chain` value (matches the backend's wire field). Replaces the old
 * short `cluster` form so there is one network identifier end to end.
 */
export const SolanaChainSchema = z.enum(['solana:mainnet', 'solana:devnet'])
export type SolanaChainId = z.infer<typeof SolanaChainSchema>

/**
 * A base58-encoded Solana address (ed25519 public key, 32–44 base58 chars). Used
 * for the `from` signer field carried on Solana request frames.
 */
export const SolanaBase58AddressSchema = z
  .string()
  .regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, 'from must be a base58-encoded Solana address')

/**
 * Request payload for `solana_signAndSendTransaction`.
 *
 * - `from`: base58 fee-payer / signer address. AUTHORITATIVE — the widget verifies
 *   it against the granted session accounts and signs from it; it does NOT fall
 *   back to the active account. The SDK sets this from the Wallet Standard input.
 * - `transaction`: base64-encoded full serialized Solana transaction.
 * - `chain`: CAIP-2 network id (e.g. 'solana:mainnet'). Required — the widget
 *   verifies the signer is authorised for this cluster and uses it on the wire.
 */
export const SolanaSignAndSendTransactionRequestData = z.object({
  from: SolanaBase58AddressSchema,
  transaction: z.string().min(1, 'transaction must be a non-empty base64 string'),
  chain: SolanaChainSchema
})
export type SolanaSignAndSendTransactionRequestData = z.infer<typeof SolanaSignAndSendTransactionRequestData>

/**
 * Response payload for `solana_signAndSendTransaction`.
 *
 * - `signature`: base58-encoded transaction signature returned by the backend.
 */
export const SolanaSignAndSendTransactionResponseData = z.object({
  signature: z.string().min(1)
})
export type SolanaSignAndSendTransactionResponseData = z.infer<typeof SolanaSignAndSendTransactionResponseData>

/**
 * Request payload for `solana_signMessage`. No network — message signing is
 * off-chain (mirrors the backend's `SolanaSignMessageParams = { from, message }`).
 *
 * - `from`: base58 signer address. AUTHORITATIVE — the widget verifies it against
 *   the granted session accounts before signing (no active-account fallback).
 * - `message`: hex-encoded raw bytes to sign (0x prefix optional; widget normalises).
 *
 * Wallet Standard callers hold message bytes as Uint8Array; the parent SDK
 * converts to a hex string before sending the postMessage frame.
 */
export const SolanaSignMessageRequestData = z.object({
  from: SolanaBase58AddressSchema,
  message: z
    .string()
    .min(1, 'message must be a non-empty hex string')
    .refine((v) => /^(0x)?[0-9a-fA-F]+$/.test(v), {
      message: 'message must be a hex string (with or without 0x prefix)'
    })
})
export type SolanaSignMessageRequestData = z.infer<typeof SolanaSignMessageRequestData>

/**
 * Response payload for `solana_signMessage`.
 *
 * - `signature`: base58-encoded signature bytes returned by the backend.
 */
export const SolanaSignMessageResponseData = z.object({
  signature: z.string().min(1)
})
export type SolanaSignMessageResponseData = z.infer<typeof SolanaSignMessageResponseData>

/**
 * Request payload for `solana_signTransaction`.
 *
 * IMPORTANT: The backend does not yet expose a `sol_signTransaction` action
 * (sign-only, no broadcast).  This envelope is defined for protocol
 * completeness so that both ends share the same frame shape.  The widget
 * handler for this message type currently throws `method_not_supported`.
 *
 * - `transaction`: base64-encoded full serialized Solana transaction.
 * - `chain`: optional CAIP-2 network id.
 */
export const SolanaSignTransactionRequestData = z.object({
  transaction: z.string().min(1, 'transaction must be a non-empty base64 string'),
  chain: SolanaChainSchema.optional()
})
export type SolanaSignTransactionRequestData = z.infer<typeof SolanaSignTransactionRequestData>

/**
 * Response payload for `solana_signTransaction` (reserved for future use).
 *
 * When the backend gains `sol_signTransaction`, the signed-but-unbroadcast
 * serialized transaction will be returned here as base64.
 */
export const SolanaSignTransactionResponseData = z.object({
  /**
   * Base64-encoded signed serialized transaction.
   * Reserved for when the backend `sol_signTransaction` action is implemented.
   */
  signedTransaction: z.string().min(1)
})
export type SolanaSignTransactionResponseData = z.infer<typeof SolanaSignTransactionResponseData>

export const UiState = {
  /**
   * The window is a dialog that blocks interaction with its parent until
   * dismissed.
   */
  MODAL: 'modal',
  /**
   * The window is hidden from view but still exists in memory.
   */
  MINIMIZED: 'minimized',
  /**
   * The window is in mini-mode, displayed in one of the corners of the
   * screen, and it doesn't block interaction with its parent.
   */
  STATUS: 'status'
} as const
export type UiState = (typeof UiState)[keyof typeof UiState]

/**
 * Request types for parent-to-iframe communication.
 */
export const RequestType = {
  HANDSHAKE_REQUEST: 'v1.connection.handshake.request',
  HANDSHAKE_RESPONSE: 'v1.connection.handshake.response',

  ERROR_RESPONSE: 'v1.error.response',

  // Navigation
  NAVIGATE_TO_URL_REQUEST: 'v1.connection.navigate.to.url.request',

  // Session management
  END_SESSION_REQUEST: 'v1.session.end.request',
  RESTORE_SESSION_REQUEST: 'v1.session.restore.request',
  RESTORE_SESSION_RESPONSE: 'v1.session.restore.response',

  // Connection details (read-only, public-safe view of the active session)
  GET_CONNECTION_DETAILS_REQUEST: 'v1.connection.details.get.request',
  GET_CONNECTION_DETAILS_RESPONSE: 'v1.connection.details.get.response',

  // Grant Flow
  START_GRANT_REQUEST: 'v1.grant.start.request',
  START_GRANT_RESPONSE: 'v1.grant.start.response',
  CONTINUE_GRANT_REQUEST: 'v1.grant.continue.request',
  CONTINUE_GRANT_RESPONSE: 'v1.grant.continue.response',

  // Transaction messages
  SEND_TRANSACTION_REQUEST: 'v1.send.transaction.request',
  SEND_TRANSACTION_REQUEST_RECEIVED: 'v1.send.transaction.request.received',

  EIP1193_RPC_REQUEST: 'v1.eip1193.rpc.request',
  EIP1193_RPC_RESPONSE: 'v1.eip1193.rpc.response',

  // Solana — Wallet Standard parallel pipeline (NAR-2652)
  SOLANA_SIGN_AND_SEND_TRANSACTION_REQUEST: 'v1.solana.sign_and_send_transaction.request',
  SOLANA_SIGN_AND_SEND_TRANSACTION_RESPONSE: 'v1.solana.sign_and_send_transaction.response',

  SOLANA_SIGN_MESSAGE_REQUEST: 'v1.solana.sign_message.request',
  SOLANA_SIGN_MESSAGE_RESPONSE: 'v1.solana.sign_message.response',

  // Defined for protocol completeness; handler throws method_not_supported until
  // the backend exposes sol_signTransaction (sign-only, no broadcast).
  SOLANA_SIGN_TRANSACTION_REQUEST: 'v1.solana.sign_transaction.request',
  SOLANA_SIGN_TRANSACTION_RESPONSE: 'v1.solana.sign_transaction.response',

  CLOSE_REQUEST: 'v1.widget.close.request',
  OPEN_REQUEST: 'v1.widget.open.request'
} as const
export type RequestType = (typeof RequestType)[keyof typeof RequestType]

/**
 * Event types for iframe-to-parent communication.
 */
export const EventType = {
  // Connection events emitted by the widget
  CONNECTION_EXIT: 'v1.connection.exit',

  UI_STATE_CHANGED: 'v1.widget.ui_state_changed.event',

  // EIP-1193 events emitted by the widget
  EIP1193_CONNECT: 'v1.eip1193.connect',
  EIP1193_DISCONNECT: 'v1.eip1193.disconnect',
  EIP1193_ACCOUNTS_CHANGED: 'v1.eip1193.accountsChanged',
  EIP1193_CHAIN_CHANGED: 'v1.eip1193.chainChanged'
} as const
export type EventType = (typeof EventType)[keyof typeof EventType]

export const MessageType = { ...RequestType, ...EventType } as const
export type MessageType = (typeof MessageType)[keyof typeof MessageType]

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type PostMessage<T = any, R = MessageType> = {
  type: R
  requestId?: string
  data?: T
}

export const ErrorResponseData = z.object({
  status: z.number().describe('The HTTP status code of the error'),
  message: z.string().describe('A human-readable error message'),
  errorCode: z.string().describe('A machine-readable error code'),
  details: z.string().describe('Additional details about the error').optional()
})
export type ErrorResponseData = z.infer<typeof ErrorResponseData>

/* NAVIGATE_TO_URL */
export const NavigateToUrlRequestData = z.object({
  url: z.string()
})
export type NavigateToUrlRequestData = z.infer<typeof NavigateToUrlRequestData>

/* END_SESSION */
export const EndSessionRequestData = z.null().or(z.undefined())
export type EndSessionRequestData = z.infer<typeof EndSessionRequestData>

/* RESTORE_SESSION */
export const RestoreSessionRequestData = z.object({})
export type RestoreSessionRequestData = z.infer<typeof RestoreSessionRequestData>
export const RestoreSessionResponseData = z.object({
  accounts: z.array(Account).nullable().optional()
})
export type RestoreSessionResponseData = z.infer<typeof RestoreSessionResponseData>

/* GET_CONNECTION_DETAILS */
export const ConnectionProvider = z.object({
  providerId: z.string(),
  name: z.string().nullish(),
  logo: z.string().nullish(),
  url: z.string().nullish(),
  isSandbox: z.boolean().nullish()
})
export type ConnectionProvider = z.infer<typeof ConnectionProvider>

export const GetConnectionDetailsRequestData = z.null().or(z.undefined())
export type GetConnectionDetailsRequestData = z.infer<typeof GetConnectionDetailsRequestData>

export const ConnectionDetails = z.object({
  connectionId: z.string(),
  accounts: z.array(Account).nullish(),
  provider: ConnectionProvider.optional()
})
export type ConnectionDetails = z.infer<typeof ConnectionDetails>

export const GetConnectionDetailsResponseData = ConnectionDetails.nullable()
export type GetConnectionDetailsResponseData = z.infer<typeof GetConnectionDetailsResponseData>

/* SEND_TRANSACTION */
export const SendTransactionRequestData = transactionSubmitRequestSchema
export type SendTransactionRequestData = z.infer<typeof SendTransactionRequestData>

export const SendTransactionRequestResponseData = z
  .object({
    transactionRequestId: z.string(),
    transactionHash: z.string().optional()
  })
  .or(z.void())
export type SendTransactionRequestResponseData = z.infer<typeof SendTransactionRequestResponseData>

/* EIP1193_RPC_REQUEST */
export const Eip1193RpcRequestData = Eip1193RpcRequest
export type Eip1193RpcRequestData = z.infer<typeof Eip1193RpcRequestData>

export const Eip1193RpcResponseData = z
  .object({
    result: z.any()
  })
  .or(
    z.object({
      error: z.object({
        code: z.number(),
        message: z.string(),
        data: z.any().optional()
      })
    })
  )
  .or(z.void())
export type Eip1193RpcResponseData = z.infer<typeof Eip1193RpcResponseData>

/* START_GRANT */
export const StartGrantRequestData = z.object({
  // chains: EVM chain IDs (eg [1, 137]). For non-EVM, use `networks`.
  chains: z.array(z.number()).optional(),
  // networks: CAIP-2 network IDs (eg ["solana:mainnet"]). Used directly by
  // Solana since CAIP-2 has no integer chainId. EVM callers may use either.
  networks: z.array(z.string()).optional(),
  deepLinkToken: z.string().optional(),
  provider: z.string().optional(),
  access: z.array(ConnectGrantRequestAccess).optional()
})
export type StartGrantRequestData = z.infer<typeof StartGrantRequestData>
export const StartGrantResponseData = z.object({
  redirectUrl: z.string().optional(),
  accounts: z.array(Account).optional()
})
export type StartGrantResponseData = z.infer<typeof StartGrantResponseData>

/* CONTINUE_GRANT */
export const ContinueGrantRequestData = z.null().or(z.undefined())
export type ContinueGrantRequestData = z.infer<typeof ContinueGrantRequestData>
export const ContinueGrantResponseData = z.object({
  accounts: z.array(Account)
})
export type ContinueGrantResponseData = z.infer<typeof ContinueGrantResponseData>

export const EmptyRequestData = z.null().or(z.undefined())
export type EmptyRequestData = z.infer<typeof EmptyRequestData>

export const Eip1193ConnectEventData = z.object({
  chainId: z.string().describe('Hex-encoded chain ID (e.g., "0x1")')
})
export type Eip1193ConnectEventData = z.infer<typeof Eip1193ConnectEventData>

export const Eip1193DisconnectEventData = z.object({
  code: z.number().describe('EIP-1193 error code'),
  message: z.string().describe('Human-readable error message'),
  data: z.unknown().optional().describe('Additional error data')
})
export type Eip1193DisconnectEventData = z.infer<typeof Eip1193DisconnectEventData>

export const Eip1193AccountsChangedEventData = z.object({
  accounts: z.array(z.string()).describe('Array of account addresses')
})
export type Eip1193AccountsChangedEventData = z.infer<typeof Eip1193AccountsChangedEventData>

export const Eip1193ChainChangedEventData = z.object({
  chainId: z.string().describe('Hex-encoded chain ID (e.g., "0x1")')
})
export type Eip1193ChainChangedEventData = z.infer<typeof Eip1193ChainChangedEventData>

export const Eip1193MessageEventData = z.object({
  type: z.string().describe('Message type (e.g., "personal_sign_complete")'),
  data: z.unknown().describe('Message data')
})
export type Eip1193MessageEventData = z.infer<typeof Eip1193MessageEventData>

export const dataSchemaParsers: Partial<Record<MessageType, z.ZodType<any>>> = {
  [MessageType.ERROR_RESPONSE]: ErrorResponseData,
  [MessageType.RESTORE_SESSION_RESPONSE]: RestoreSessionResponseData,
  [MessageType.GET_CONNECTION_DETAILS_RESPONSE]: GetConnectionDetailsResponseData,
  [MessageType.START_GRANT_RESPONSE]: StartGrantResponseData,
  [MessageType.CONTINUE_GRANT_RESPONSE]: ContinueGrantResponseData,
  [MessageType.EIP1193_RPC_RESPONSE]: Eip1193RpcResponseData,

  // Solana response parsers — used by the parent SDK to deserialise widget responses.
  [MessageType.SOLANA_SIGN_AND_SEND_TRANSACTION_RESPONSE]: SolanaSignAndSendTransactionResponseData,
  [MessageType.SOLANA_SIGN_MESSAGE_RESPONSE]: SolanaSignMessageResponseData,
  [MessageType.SOLANA_SIGN_TRANSACTION_RESPONSE]: SolanaSignTransactionResponseData
}

const eip1193ShouldShowDialog = (data: Eip1193RpcRequestData | null) => {
  if (!data?.method) return false
  return METHODS_REQUIRING_USER_INTERACTION.includes(data.method)
}

/* INCOMING MESSAGE MAP */
type MessageMapType = {
  isAsync?: boolean
  showDialog?: boolean | ((event: unknown) => boolean)
  request: {
    type: MessageType
    schema: z.ZodType | null
  }
  response: {
    type: MessageType
    schema: z.ZodType | null
  } | null
}

export const iframeRequestSchema: Record<string, MessageMapType | undefined> = {
  [RequestType.NAVIGATE_TO_URL_REQUEST]: {
    request: {
      type: RequestType.NAVIGATE_TO_URL_REQUEST,
      schema: NavigateToUrlRequestData
    },
    response: null,
    showDialog: true
  },
  [RequestType.END_SESSION_REQUEST]: {
    request: {
      type: RequestType.END_SESSION_REQUEST,
      schema: EndSessionRequestData
    },
    response: null
  },

  [RequestType.RESTORE_SESSION_REQUEST]: {
    request: {
      type: RequestType.RESTORE_SESSION_REQUEST,
      schema: RestoreSessionRequestData
    },
    response: {
      type: RequestType.RESTORE_SESSION_RESPONSE,
      schema: RestoreSessionResponseData
    }
  },
  [RequestType.GET_CONNECTION_DETAILS_REQUEST]: {
    request: {
      type: RequestType.GET_CONNECTION_DETAILS_REQUEST,
      schema: GetConnectionDetailsRequestData
    },
    response: {
      type: RequestType.GET_CONNECTION_DETAILS_RESPONSE,
      schema: GetConnectionDetailsResponseData
    }
  },
  [RequestType.SEND_TRANSACTION_REQUEST]: {
    isAsync: true,
    request: {
      type: RequestType.SEND_TRANSACTION_REQUEST,
      schema: SendTransactionRequestData
    },
    response: {
      type: RequestType.SEND_TRANSACTION_REQUEST_RECEIVED,
      schema: SendTransactionRequestResponseData
    },
    showDialog: true
  },

  [RequestType.START_GRANT_REQUEST]: {
    request: {
      type: RequestType.START_GRANT_REQUEST,
      schema: StartGrantRequestData
    },
    response: {
      type: RequestType.START_GRANT_RESPONSE,
      schema: StartGrantResponseData
    },
    showDialog: true
  },
  [RequestType.CONTINUE_GRANT_REQUEST]: {
    request: {
      type: RequestType.CONTINUE_GRANT_REQUEST,
      schema: ContinueGrantRequestData
    },
    response: {
      type: RequestType.CONTINUE_GRANT_RESPONSE,
      schema: ContinueGrantResponseData
    }
  },
  [RequestType.EIP1193_RPC_REQUEST]: {
    isAsync: true,
    request: {
      type: RequestType.EIP1193_RPC_REQUEST,
      schema: Eip1193RpcRequestData
    },
    response: {
      type: RequestType.EIP1193_RPC_RESPONSE,
      schema: Eip1193RpcResponseData
    },
    showDialog: eip1193ShouldShowDialog as (event: unknown) => boolean
  },
  [RequestType.OPEN_REQUEST]: {
    request: {
      type: RequestType.OPEN_REQUEST,
      schema: EmptyRequestData
    },
    response: null
  },
  [RequestType.CLOSE_REQUEST]: {
    request: {
      type: RequestType.CLOSE_REQUEST,
      schema: EmptyRequestData
    },
    response: null
  },

  // ---------------------------------------------------------------------------
  // Solana — Wallet Standard parallel pipeline (NAR-2652)
  //
  // All three methods are async: the widget shows a confirmation dialog,
  // the user approves/rejects, and only then does the response frame arrive.
  // They all trigger the MODAL dialog so the user can review the operation.
  // ---------------------------------------------------------------------------

  [RequestType.SOLANA_SIGN_AND_SEND_TRANSACTION_REQUEST]: {
    isAsync: true,
    showDialog: true,
    request: {
      type: RequestType.SOLANA_SIGN_AND_SEND_TRANSACTION_REQUEST,
      schema: SolanaSignAndSendTransactionRequestData
    },
    response: {
      type: RequestType.SOLANA_SIGN_AND_SEND_TRANSACTION_RESPONSE,
      schema: SolanaSignAndSendTransactionResponseData
    }
  },

  [RequestType.SOLANA_SIGN_MESSAGE_REQUEST]: {
    isAsync: true,
    showDialog: true,
    request: {
      type: RequestType.SOLANA_SIGN_MESSAGE_REQUEST,
      schema: SolanaSignMessageRequestData
    },
    response: {
      type: RequestType.SOLANA_SIGN_MESSAGE_RESPONSE,
      schema: SolanaSignMessageResponseData
    }
  },

  /**
   * solana_signTransaction: defined for protocol completeness.
   *
   * The widget handler (NAR-2651) currently throws `method_not_supported`
   * because the backend has no `sol_signTransaction` action (sign-only, no
   * broadcast).  The response schema is declared here so that when the backend
   * gains this capability the SDK side is already wired up — only the handler
   * needs to be un-stubbed.
   */
  [RequestType.SOLANA_SIGN_TRANSACTION_REQUEST]: {
    isAsync: true,
    showDialog: true,
    request: {
      type: RequestType.SOLANA_SIGN_TRANSACTION_REQUEST,
      schema: SolanaSignTransactionRequestData
    },
    response: {
      type: RequestType.SOLANA_SIGN_TRANSACTION_RESPONSE,
      schema: SolanaSignTransactionResponseData
    }
  }
}
