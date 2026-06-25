import { Account, ConnectGrantRequestAccess } from '../shared/shared.types.js'

import { removeSearchParams } from '../shared/location.util.js'
import { EvmProvider, type Narval1193Provider } from './evm-provider.js'
import { hasSession, setHasSession } from './has-session.storage.js'
import {
  ConnectionDetails,
  ContinueGrantRequestData,
  ContinueGrantResponseData,
  ErrorResponseData,
  EventType,
  GetConnectionDetailsRequestData,
  GetConnectionDetailsResponseData,
  MessageType,
  NavigateToUrlRequestData,
  RequestType,
  RestoreSessionRequestData,
  RestoreSessionResponseData,
  SendTransactionRequestData,
  SendTransactionRequestResponseData,
  StartGrantRequestData,
  StartGrantResponseData,
  UiState,
  dataSchemaParsers,
  iframeRequestSchema,
  type PostMessage
} from './iframe-message.types.js'
import { IframeWrapper } from './iframe.js'
import { WidgetError } from './widget.exception.js'
import type { IWindowWrapper } from './window-wrapper.interface.js'

export type { Narval1193Provider } from './evm-provider.js'

const PRODUCTION_WIDGET_BASE_URL = 'https://widget.narval.xyz'
const DEFAULT_STATUS_MODE_POSITION = 'bottom_right'

/**
 * The maximum number of attempts to send a handshake request to the parent
 * @type {Number}
 */
const MAX_HANDSHAKE_REQUESTS = 5

/**
 * The timeout for a handshake request
 * @type {Number}
 */
const HANDSHAKE_TIMEOUT = 10000 // 10 seconds

/**
 * The default timeout for an iframe request to post back
 * @type {Number}
 */
const DEFAULT_REQUEST_TIMEOUT = 300000 // 5 minutes

/**
 * Takes a URL and returns the origin
 * @param  {String} url The full URL being requested
 * @return {String}     The URLs origin
 */
const resolveOrigin = (url: string): string | null => {
  if (!url || url === '') return null
  try {
    const urlObj = new URL(url)

    // Only allow http/https protocols for security
    if (!['http:', 'https:'].includes(urlObj.protocol)) {
      throw new Error(`Unsupported protocol: ${urlObj.protocol}`)
    }

    return urlObj.origin
  } catch (e) {
    // Invalid URL - throw error to prevent security issues
    throw new WidgetError({
      status: 400,
      errorCode: 'invalid_url',
      message: 'Invalid URL provided',
      details: `Failed to resolve origin for URL: ${url}`
    })
  }
}

/**
 * A neutral, chain-agnostic session snapshot. The lifecycle (connect / restore /
 * deep-link / iframe-pushed account changes) produces one of these and the widget
 * emits it via `sessionChanged`. Consumers derive their chain-specific views from
 * this — the EVM `EvmProvider` facade (chainId, EIP-1193 events) and the Solana
 * Wallet Standard wallet (`change`) — and the widget core never touches
 * `eth_chainId` or any EIP-1193 emitter.
 */
export type CoreSession = { accounts: Account[] }

/**
 * Events emitted by the widget's chain-agnostic core. Exactly one neutral
 * lifecycle event (`sessionChanged`) plus a raw forwarding channel
 * (`iframeEvent`): any pushed (non-response) iframe message the core does not
 * itself own is forwarded verbatim to the facades, which interpret the ones they
 * understand (the EVM facade handles `EIP1193_*`; a future chain handles its own).
 * `iframeEvent` is a transport seam, not a chain concept — the core never inspects
 * these payloads.
 */
type CoreEventMap = {
  sessionChanged: CoreSession | null
  iframeEvent: PostMessage
}

type CoreEventListener<K extends keyof CoreEventMap> = (payload: CoreEventMap[K]) => void

export interface NarvalConnectWidgetConfig {
  clientId: string
  minimizedStyle?: 'show' | 'hide' | (string & NonNullable<unknown>)
  /**
   * When true, the widget minimizes itself after a transaction is submitted,
   * provided no other transaction is still pending user input.
   */
  minimizeAfterSubmit?: boolean
  deepLinkToken?: string | null
  debug?: boolean
  env?: 'production' | 'sandbox' | 'development' | (string & NonNullable<unknown>)
  displayMode?: 'iframe' | 'popup'
  statusMode?: {
    position: 'top_left' | 'top_right' | 'bottom_right' | 'bottom_left'
  }
  development?: {
    widgetBaseUrl?: string
  }
  access?: ConnectGrantRequestAccess[] | null | undefined
  readonlyRpcMap?: Record<number, string> | undefined
}

/**
 * `NarvalConnectWidget` — the chain-agnostic host of the Connect SDK.
 *
 * Owns the iframe/window lifecycle (`open`/`destroy`/handshake), the postMessage
 * transport (`sendRequest` + request/response correlation), and the session
 * lifecycle (`connect`/`restore`/`deep-link`/grant flow + `getConnectionDetails`).
 *
 * The core has **zero chain concepts**: it never calls `eth_chainId`, never emits
 * an EIP-1193 event, and never enumerates chain-specific message types. Whenever
 * the session changes it emits the single neutral event
 * `sessionChanged(session | null)`; any other pushed iframe event is forwarded
 * verbatim via `iframeEvent` for the facades to interpret.
 *
 * The chain surface lives on top of the core, not in it: the EVM surface (the ox
 * EIP-1193 `eip1193Provider`, its emitter, the `request()` dispatch, readonly RPC)
 * is the {@link EvmProvider}; the Solana surface is the Wallet Standard wallet
 * (`@narval-xyz/connect/solana`'s `createNarvalWallet`), which calls the
 * core's chain-agnostic `connect`/`disconnect`/`request` directly — there is no
 * Solana provider class. See ai/decisions/connect-sdk-multichain.md §2.
 */
export class NarvalConnectWidget {
  debug = false
  private config: Required<NarvalConnectWidgetConfig>
  private windowWrapper: IWindowWrapper | null = null
  private handshakeCompleted = false
  private verifiedOrigin: string | null = null
  private trustedWidgetWindow: Window | null = null

  private listeners: { [K in keyof CoreEventMap]: Set<CoreEventListener<K>> } = {
    sessionChanged: new Set(),
    iframeEvent: new Set()
  }

  /**
   * The EVM facade over this widget core. Owns the ox EIP-1193 provider, the
   * emitter, the `request()` dispatch, the readonly RPC map, and the bridge from
   * the core's neutral `sessionChanged`/`iframeEvent` to the EVM emitter.
   */
  private evm: EvmProvider

  public eip1193Provider: Narval1193Provider

  constructorPromise: Promise<void> | null = null

  // Map to track pending requests
  private pendingRequests = new Map<string, { resolve: (value: any) => void; reject: (reason?: any) => void }>()

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private log(...args: any[]): void {
    if (this.config.debug) {
      // eslint-disable-next-line no-console
      console.log('[WidgetParent]', ...args)
    }
  }

  constructor(config: NarvalConnectWidgetConfig) {
    this.config = {
      env: 'production',
      development: {},
      minimizedStyle: 'show',
      minimizeAfterSubmit: false,
      debug: false,
      displayMode: 'iframe',
      access: null,
      deepLinkToken: null,
      statusMode: {
        position: DEFAULT_STATUS_MODE_POSITION
      },
      readonlyRpcMap: {},
      ...config
    }
    this.debug = this.config.debug
    this.handleMessage = this.handleMessage.bind(this)

    // The EVM facade wires the bridge (sessionChanged → connect{chainId},
    // iframe-pushed EIP-1193 events → emitter) and the disconnect handler over
    // this core. The core itself never touches the EVM surface.
    this.evm = new EvmProvider(this, {
      readonlyRpcMap: this.config.readonlyRpcMap || {},
      debug: this.config.debug
    })
    this.eip1193Provider = this.evm.provider

    // Security warning when debug mode is enabled
    if (this.config.debug && typeof window !== 'undefined' && typeof console !== 'undefined') {
      // eslint-disable-next-line no-console
      console.warn(
        '%c⚠️ NARVAL CONNECT DEBUG MODE ENABLED ⚠️',
        'color: #ff6b6b; font-size: 16px; font-weight: bold; padding: 4px;'
      )
    }

    if (typeof window === 'undefined' || typeof document === 'undefined') {
      this.log('Not in a browser')
      return
    }

    // NOTE: Solana wallet-standard registration is the *consumer's*
    // responsibility — see `@narval-xyz/connect/solana`'s
    // `registerNarvalWallet({ widget })`. Auto-registering
    // here would force EVM-only dApps to pull `@solana/wallet-standard-chains`,
    // `@wallet-standard/*`, and `bs58` into their bundle just by importing the
    // core widget — defeating the per-subpath tree-shaking the SDK is designed
    // around. EVM injection (EIP-1193 / EIP-6963) is unaffected.

    this.constructorPromise = this.start()
  }

  // ---------------------------------------------------------------------------
  // Neutral event emitter
  // ---------------------------------------------------------------------------

  public on<K extends keyof CoreEventMap>(event: K, listener: CoreEventListener<K>): void {
    this.listeners[event].add(listener)
  }

  public off<K extends keyof CoreEventMap>(event: K, listener: CoreEventListener<K>): void {
    this.listeners[event].delete(listener)
  }

  private emit<K extends keyof CoreEventMap>(event: K, payload: CoreEventMap[K]): void {
    for (const listener of this.listeners[event]) {
      listener(payload)
    }
  }

  // ---------------------------------------------------------------------------
  // Bootstrap
  // ---------------------------------------------------------------------------

  /**
   * Kicks off the async instantiation (deep-link then restore). Returns the
   * promise so callers can await readiness (`constructorPromise`).
   */
  public start(): Promise<void> {
    return this.asyncInstantiation()
  }

  private async asyncInstantiation(): Promise<void> {
    // Check for deep link token in the URL; if we have it, we'll run it.
    const result = await this.checkForDeepLinkToken()

    // Only restore a session if we don't have a deepLink to make a new connection.
    if (!result) {
      // Check for a persisted existing session; if we have it, we'll restore it.
      await this.checkForExistingSession()
    }
  }

  private async checkForDeepLinkToken(): Promise<void | CoreSession> {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      this.log('Not in a browser')
      return
    }

    const deepLinkToken = new URLSearchParams(window.location.search).get('deepLink')
    if (!deepLinkToken) {
      return
    }

    if (deepLinkToken) {
      // Remove the deep link token from the URL right away to minimize leakage.
      removeSearchParams('deepLink')
      const result = await this.deepLink({ deepLinkToken, access: this.config.access || undefined }).then((res) => {
        return res
      })
      return result
    }
  }

  // ---------------------------------------------------------------------------
  // Session lifecycle
  // ---------------------------------------------------------------------------

  public async hasExistingSession(): Promise<boolean> {
    await this.constructorPromise
    return hasSession(this.config.clientId)
  }

  /**
   * Returns the public-safe details of the active connection (provider,
   * connectionId, accounts), or `undefined` if no session is active.
   *
   * This queries the iframe widget's session store via postMessage. Sensitive
   * fields (access tokens, private keys, manage tokens) are never exposed.
   *
   * Public callers wait on the startup deep-link/restore (`constructorPromise`)
   * before querying; internal lifecycle callers use {@link fetchConnectionDetails}
   * directly to preserve their original (pre-merge) timing.
   */
  public async getConnectionDetails(): Promise<ConnectionDetails | undefined> {
    await this.constructorPromise
    return this.fetchConnectionDetails()
  }

  private async fetchConnectionDetails(): Promise<ConnectionDetails | undefined> {
    if (!hasSession(this.config.clientId)) {
      return undefined
    }

    await this.waitForHandshake()

    const response = await this.sendRequest<GetConnectionDetailsRequestData, GetConnectionDetailsResponseData>({
      type: MessageType.GET_CONNECTION_DETAILS_REQUEST,
      data: undefined
    })

    return response ?? undefined
  }

  public async checkForExistingSession(): Promise<void> {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      this.log('Not in a browser')
      return
    }

    const existingSession = hasSession(this.config.clientId)
    if (existingSession) {
      this.log('Found existing session, initializing container')

      const widgetBaseUrl = this.getWidgetBaseUrl()
      const clientConnectUrl = `${widgetBaseUrl}`

      // Open the widget
      this.open(clientConnectUrl, UiState.MINIMIZED) // Open in minimized state

      // Wait for the widget to be ready and handshake to complete
      await this.waitForHandshake()

      this.log('Sending restore session request')
      const response = await this.sendRequest<RestoreSessionRequestData, RestoreSessionResponseData>({
        type: MessageType.RESTORE_SESSION_REQUEST,
        data: {}
      })
      this.log('Restore session response received', response)

      if (response?.accounts && response.accounts.length > 0) {
        this.log('Found existing valid session, skipping grant flow')
        // The session changed — emit the neutral event. The EVM bridge derives
        // the EIP-1193 `connect{chainId}` from the restored accounts (EVM
        // accounts carry a numeric `chain`; Solana accounts don't), rather than
        // calling the EVM-only `eth_chainId`, which throws when the active account
        // is Solana.
        this.emit('sessionChanged', { accounts: response.accounts })
      } else {
        // Ensure we are disconnected since we can't get any accounts.
        // This sends Widget the disconnect request, which clears internal state,
        // and then emits back to the parent (here) to clear the hasSession state.
        await this.disconnect()
      }
    }
  }

  /**
   * Public connect entrypoint. Restores an existing session if one is already
   * active, otherwise runs the grant flow (`initConnect`).
   *
   * The reuse branch matters because the widget restores a persisted session on
   * startup (`checkForExistingSession`); calling `initConnect` while that restore
   * is in flight would `open()` a SECOND iframe at `/connect` and start a second
   * handshake that races it ("Handshake failed: maximum attempts reached").
   * Reading the restored session via `fetchConnectionDetails()` waits on the
   * in-flight handshake instead — no race, no grant prompt. The guard lives here
   * in the core so every surface (the wagmi connector, the Solana Wallet Standard
   * wallet) is safe. Behaviour-preserving for EVM: the wagmi connector's `isAuthorized`
   * reconnect path reads accounts rather than calling `connect` on a live session.
   */
  public async connect(opts: {
    chains?: number[] | undefined
    networks?: string[] | undefined
    provider?: string | undefined
    access?: ConnectGrantRequestAccess[] | undefined
  }): Promise<CoreSession> {
    if (hasSession(this.config.clientId)) {
      const details = await this.fetchConnectionDetails()
      if (details?.accounts && details.accounts.length > 0) {
        // Reuse the restored session. Do NOT re-emit `sessionChanged` — the
        // startup restore already emitted it; just hand the accounts back.
        return { accounts: details.accounts }
      }
      // Session flag set but no accounts (expired/cleared) — fall through to grant.
    }
    return this.initConnect(opts)
  }

  private async initConnect({
    chains,
    networks,
    provider,
    access
  }: {
    chains?: number[] | undefined
    networks?: string[] | undefined
    provider?: string | undefined
    access?: ConnectGrantRequestAccess[] | undefined
  }): Promise<CoreSession> {
    const widgetBaseUrl = this.getWidgetBaseUrl()
    const clientConnectUrl = `${widgetBaseUrl}/connect`

    // Open the widget
    this.open(clientConnectUrl)

    // Wait for the widget to be ready and handshake to complete
    await this.waitForHandshake()

    const accessRequest = access || this.config.access || undefined

    // The grant request's top-level `networks` MUST be a superset of every
    // network named across `access[].networks` — the backend rejects the grant
    // otherwise (apps/armory access-network-mapper.util.ts). A shared widget
    // carries a COMBINED `access` (e.g. one EVM entry + one Solana entry) while
    // each surface's connect() only passes its own chain's networks (the Solana
    // wallet passes Solana clusters, the wagmi connector passes EVM nets). Fold
    // the access networks into the request set so the two stay consistent and a
    // SINGLE grant can cover every requested chain.
    const accessNetworks = accessRequest?.flatMap((a) => a.networks ?? []) ?? []
    const networksUnion = Array.from(new Set([...(networks ?? []), ...accessNetworks]))
    const requestNetworks = networksUnion.length > 0 ? networksUnion : networks

    const { accounts } = await this.grantFlow({ chains, networks: requestNetworks, provider, access: accessRequest })

    setHasSession(true, this.config.clientId)
    this.emit('sessionChanged', { accounts })
    return { accounts }
  }

  private async deepLink({
    deepLinkToken,
    access
  }: {
    deepLinkToken: string
    access?: ConnectGrantRequestAccess[] | undefined
  }): Promise<CoreSession> {
    this.log('Starting deep link')

    const widgetBaseUrl = this.getWidgetBaseUrl()
    const clientConnectUrl = `${widgetBaseUrl}/deep-link`

    // Open the widget
    this.open(clientConnectUrl)

    // Wait for the widget to be ready and handshake to complete
    await this.waitForHandshake()

    const { accounts } = await this.grantFlow({ deepLinkToken, access })

    setHasSession(true, this.config.clientId)

    // The session changed — emit the neutral event. The EVM bridge derives the
    // EIP-1193 `connect` chainId from the granted accounts (EVM accounts carry a
    // numeric `chain`; Solana accounts don't) instead of the EVM-only
    // `eth_chainId`, which throws on a Solana session.
    this.emit('sessionChanged', { accounts })
    return { accounts }
  }

  private async grantFlow({
    chains,
    networks,
    provider,
    access,
    deepLinkToken
  }: {
    deepLinkToken?: string | undefined
    chains?: number[] | undefined
    networks?: string[] | undefined
    provider?: string | undefined
    access?: ConnectGrantRequestAccess[] | undefined
  }): Promise<CoreSession> {
    this.log('Starting grant flow')

    const { redirectUrl, accounts } = await this.startGrant({ chains, networks, provider, access, deepLinkToken })

    if (redirectUrl && !this.isRedirectUrlAllowed(redirectUrl)) {
      this.log('Blocked redirect URL for environment', { redirectUrl, env: this.config.env })
      throw new WidgetError({
        status: 400,
        errorCode: 'invalid_redirect_url',
        message: 'Redirect URL is not allowed for the current environment.'
      })
    }

    if (redirectUrl) {
      const newWindow = window.open(redirectUrl || 'about:blank', '_blank')

      if (!newWindow || newWindow.closed || typeof newWindow.closed === 'undefined') {
        this.log('Popup was blocked by browser')
        throw new WidgetError({
          status: 500,
          errorCode: 'popup_blocked',
          message: 'Popup blocked. Please allow popups for this site.'
        })
      }
      // Prevent the popup from accessing the parent window
      newWindow.opener = null

      const { accounts } = await this.continueGrant()

      return { accounts }
    }

    if (accounts) {
      return { accounts }
    }

    this.log('No redirect URL or accounts received from grant flow')

    return { accounts: [] }
  }

  private async startGrant({
    chains,
    networks,
    provider,
    access,
    deepLinkToken
  }: {
    deepLinkToken?: string | undefined
    chains?: number[] | undefined
    networks?: string[] | undefined
    provider?: string | undefined
    access?: ConnectGrantRequestAccess[] | undefined
  }): Promise<StartGrantResponseData> {
    this.log('Sending start grant request', this.pendingRequests)

    return this.sendRequest<StartGrantRequestData, StartGrantResponseData>({
      type: MessageType.START_GRANT_REQUEST,
      data: { deepLinkToken, chains, networks, provider, access }
    })
  }

  private isRedirectUrlAllowed(redirectUrl?: string | null): boolean {
    if (!redirectUrl) {
      return false
    }

    if (this.config.env === 'development') {
      return true
    }

    const allowedBase = this.config.env === 'sandbox' ? SANDBOX_REDIRECT_BASE_URL : PRODUCTION_REDIRECT_BASE_URL

    try {
      const origin = resolveOrigin(redirectUrl)
      return origin === allowedBase
    } catch (error) {
      this.log('Failed to validate redirect URL', { redirectUrl, error })
      return false
    }
  }

  private async continueGrant(): Promise<ContinueGrantResponseData> {
    return this.sendRequest<ContinueGrantRequestData, ContinueGrantResponseData>({
      type: MessageType.CONTINUE_GRANT_REQUEST,
      data: undefined
    })
  }

  /**
   * Disconnect the active session via the neutral `END_SESSION_REQUEST` — a
   * fire-and-forget message (it has no response by design). The iframe's handler
   * runs its full teardown, which emits `CONNECTION_EXIT`; the core handles that
   * (`sessionChanged(null)` + clears `hasSession` + destroys the iframe), and the
   * EVM facade derives its disconnect from the same teardown's pushed events. The
   * core no longer routes disconnect through the EVM `wallet_disconnect` RPC.
   */
  public async disconnect(): Promise<void> {
    await this.waitForHandshake()
    this.postMessage({
      type: MessageType.END_SESSION_REQUEST,
      requestId: this.generateRequestId(),
      data: undefined
    })
  }

  /**
   * Low-level transport entrypoint for facades. Sends a typed request to the
   * iframe and returns the (schema-parsed) response. Pass `{ timeout: null }` for
   * requests that must not time out (e.g. EVM RPC); defaults to a finite timeout.
   * The core stays ignorant of message semantics — the caller owns the policy.
   */
  public async request<Q>(type: MessageType, data: unknown, opts: { timeout?: number | null } = {}): Promise<Q> {
    const timeout = opts.timeout !== undefined ? opts.timeout : DEFAULT_REQUEST_TIMEOUT
    return this.sendRequest<unknown, Q>({ type, data, timeout })
  }

  /**
   * Send a transaction to the iframe
   * @param transaction - The transaction to send
   * @returns Promise that resolves with the transactionId
   */
  public async sendTransaction(transaction: SendTransactionRequestData): Promise<SendTransactionRequestResponseData> {
    return this.request<SendTransactionRequestResponseData>(MessageType.SEND_TRANSACTION_REQUEST, transaction)
  }

  public setReadonlyRpcMap(readonlyRpcMap: Record<number, string>): void {
    this.evm.setReadonlyRpcMap(readonlyRpcMap)
  }

  // ---------------------------------------------------------------------------
  // Window / iframe lifecycle
  // ---------------------------------------------------------------------------

  public getWidgetBaseUrl(): string {
    const override = this.config.development?.widgetBaseUrl
    if (this.config.env === 'development' && override) {
      return this.sanitizeWidgetBaseUrl(override)
    }

    if (override && this.config.env !== 'development') {
      this.log('Ignoring development.widgetBaseUrl override outside development env')
    }

    return PRODUCTION_WIDGET_BASE_URL
  }

  /**
   * Checks if the widget is mounted & ready to be used.
   * This means we have the widget container on the dom & the iframe is loaded & handshake complete.
   * @returns True if the widget is ready to be used
   */
  public isHandshakeCompleted(): boolean {
    return this.handshakeCompleted
  }

  private initializeContainer(): void {
    if (this.windowWrapper) {
      this.log('Already initialized')
      return
    }

    // Create the appropriate wrapper based on displayMode config
    if (this.config.displayMode === 'popup') {
      // this.windowWrapper = new PopupWrapper({
      //   debug: this.debug,
      //   onCloseRequest: this.handleCloseRequest.bind(this),
      //   statusMode: this.config.statusMode
      // })
      throw new Error('Popup mode is not implemented')
    } else {
      this.windowWrapper = new IframeWrapper({
        debug: this.debug,
        onCloseRequest: this.handleCloseRequest.bind(this),
        statusMode: this.config.statusMode,
        minimizedStyle: this.config.minimizedStyle
      })
    }

    window.addEventListener('message', this.handleMessage)
  }

  private open(url: string, uiState: UiState = UiState.MODAL): void {
    if (!this.windowWrapper) {
      this.log('Window Container not initialized, initializing now.')
      this.initializeContainer()
    }
    // initializeContainer() sets the value, so check again to make typescript happy.
    if (!this.windowWrapper) {
      this.log('Error: Window Container not initialized')
      return
    }

    const windowSrc = this.windowWrapper.getWindowSrc()

    // if the url is for the window's existing src & the origin is verified, soft-route.
    // Check the url's origin and the window.src origin
    if (url && resolveOrigin(url) === resolveOrigin(windowSrc || '') && this.verifiedOrigin === resolveOrigin(url)) {
      this.log('Soft-routing to existing URL', url)
      this.postMessage<NavigateToUrlRequestData, typeof MessageType.NAVIGATE_TO_URL_REQUEST>({
        type: MessageType.NAVIGATE_TO_URL_REQUEST,
        requestId: this.generateRequestId(),
        data: { url }
      })
    } else {
      this.verifiedOrigin = null
      this.trustedWidgetWindow = null
      // Add clientId as query param when hard-routing
      const urlWithParams = new URL(url)
      urlWithParams.searchParams.set('clientId', this.config.clientId)

      if (this.config.env === 'sandbox' || this.config.env === 'production') {
        urlWithParams.searchParams.set('env', this.config.env)
      }
      if (this.config.debug) {
        urlWithParams.searchParams.set('enableNarvalDebug', 'true')
      }
      if (this.config.minimizeAfterSubmit) {
        urlWithParams.searchParams.set('minimizeAfterSubmit', 'true')
      }
      // If we want to open the widget in a specific UI state, add it as a query param
      if (uiState) {
        urlWithParams.searchParams.set('initialUiState', uiState)
      }

      url = urlWithParams.toString()
      this.windowWrapper.open(url, uiState, this.sendHandshake.bind(this))
    }

    this.log('Opened with URL:', url)
  }

  public destroy(): void {
    this.handshakeCompleted = false
    if (this.windowWrapper) {
      this.windowWrapper.destroy()
      this.windowWrapper = null
      // Remove the event listener AFTER tick completes, otherwise it causes a race condition a bit.
      // Since this is called from within a `handleMessage` request, it's weird to change it's behavior while executing.
      setTimeout(() => {
        window.removeEventListener('message', this.handleMessage)
        this.trustedWidgetWindow = null // Clear it after the tick b/c the RPC request has to return to fully emit the disconnect event.
      }, 0)
    }
  }

  private handleCloseRequest(): void {
    // Send cancel pending requests message to iframe before minimizing.
    this.postMessage({
      type: RequestType.CLOSE_REQUEST,
      requestId: this.generateRequestId(),
      data: undefined
    })
  }

  /**
   * Begins the handshake strategy
   * @param  {String} url The URL to send a handshake request to
   * @return {Promise}     Promise that resolves when the handshake is complete
   */
  private sendHandshake(url: string): Promise<void> {
    const childOrigin = resolveOrigin(url)
    if (!childOrigin) {
      this.log('Error: Invalid URL for handshake', { url })
      return Promise.reject(
        new WidgetError({
          status: 500,
          errorCode: 'invalid_url',
          message: 'Invalid URL provided'
        })
      )
    }
    let attempt = 0
    let responseInterval: ReturnType<typeof setInterval>
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearInterval(responseInterval)
        window.removeEventListener('message', reply, false)
      }

      const reply = (e: MessageEvent<PostMessage>) => {
        if (e.data.type === MessageType.HANDSHAKE_REQUEST && e.origin === childOrigin) return
        if (!this.isWidgetMessageSource(e.source)) {
          this.log(`Ignoring message from non-allowed source: ${e.source}`, {
            verifiedOrigin: this.verifiedOrigin,
            data: e.data
          })
          return
        }
        if (e.data.type === MessageType.HANDSHAKE_RESPONSE && e.origin === childOrigin && !this.verifiedOrigin) {
          cleanup()
          this.log('Parent: Received handshake reply from Child')
          this.verifiedOrigin = e.origin
          this.trustedWidgetWindow = this.windowWrapper?.getContentWindow() ?? (e.source as Window | null)
          this.log('Parent: Saving Child origin', this.verifiedOrigin)
          // We completed the handshake, we're now "ready".
          this.handshakeCompleted = true
          return resolve()
        }
        // ignore other non-Narval messages
        return
      }

      window.addEventListener('message', reply, false)

      const doSend = () => {
        attempt++
        this.log(`Parent: Sending handshake attempt ${attempt}`, { childOrigin })
        this.postMessage<null | undefined, typeof MessageType.HANDSHAKE_REQUEST>(
          {
            type: MessageType.HANDSHAKE_REQUEST,
            requestId: this.generateRequestId()
          },
          childOrigin
        )

        if (attempt >= MAX_HANDSHAKE_REQUESTS) {
          cleanup()
          reject(
            new WidgetError({
              status: 500,
              errorCode: 'handshake_failed',
              message: 'Handshake failed: maximum attempts reached'
            })
          )
        }
      }

      doSend()
      responseInterval = setInterval(doSend, 500)

      this.log('Parent: Loading frame', { url })
    })
  }

  /**
   * Wait for the handshake to complete
   * @returns Promise that resolves when handshake is complete
   */
  private async waitForHandshake(): Promise<void> {
    if (this.verifiedOrigin) {
      return
    }

    this.log('Waiting for handshake')
    return new Promise((resolve, reject) => {
      let timeoutId: ReturnType<typeof setTimeout> | null = null
      const checkInterval = setInterval(() => {
        if (this.verifiedOrigin) {
          clearInterval(checkInterval)
          if (timeoutId) {
            clearTimeout(timeoutId)
          }
          this.log('Handshake complete, continuing')
          resolve()
        }
      }, 100)

      // Timeout after 10 seconds
      timeoutId = setTimeout(() => {
        clearInterval(checkInterval)
        this.log('Handshake timed out')
        reject(
          new WidgetError({
            status: 500,
            errorCode: 'handshake_timed_out',
            message: 'Handshake timed out'
          })
        )
      }, HANDSHAKE_TIMEOUT)
    })
  }

  private postMessage<T, R extends MessageType>(message: PostMessage<T, R>, targetOrigin?: string): void {
    if (!this.windowWrapper) {
      this.log('Error: Cannot send message, window wrapper not available')

      return
    }

    const origin = targetOrigin || this.verifiedOrigin
    if (!origin) {
      this.log('Error: Cannot send message, null verified origin', { message })

      return
    }

    this.log(`Sending message to widget window: ${message.type}`, message)

    this.windowWrapper.postMessage(message, origin)
  }

  // ---------------------------------------------------------------------------
  // Transport / incoming-message router
  // ---------------------------------------------------------------------------

  private async handleMessage(event: MessageEvent<PostMessage>): Promise<void> {
    if ((event as any).data?.target === 'metamask-inpage') return
    this.log(`Received message from origin ${event.origin}`, event)

    try {
      if (event.data?.type === MessageType.HANDSHAKE_RESPONSE || event.data?.type === MessageType.HANDSHAKE_REQUEST) {
        // Ignore the handshake response, it's handled by a separate listener.
        return
      }

      if (event.origin !== this.verifiedOrigin) {
        // this.log(`Ignoring message from non-allowed origin: ${event.origin}`, {
        //   verifiedOrigin: this.verifiedOrigin,
        //   data: event.data
        // })

        return
      }

      if (!this.isWidgetMessageSource(event.source)) {
        this.log(`Ignoring message from non-allowed source: ${event.source}`, {
          verifiedOrigin: this.verifiedOrigin,
          data: event.data
        })
        return
      }

      const message = event.data as PostMessage
      if (!message || typeof message !== 'object' || !message.type) {
        this.log(`Skip handler because message is invalid`, message)

        return
      }

      // Handle response from pending requests
      if (message?.requestId && this.pendingRequests.has(message.requestId)) {
        await this.handlePendingResponse(message)
        return
      }

      switch (message.type) {
        case EventType.CONNECTION_EXIT: {
          this.destroy()
          setHasSession(false, this.config.clientId)
          // The session ended — emit the neutral event so facades clear their view.
          this.emit('sessionChanged', null)
          break
        }

        case EventType.UI_STATE_CHANGED:
          this.log(`Widget UI state changed to ${message.data.state}`)
          this.windowWrapper?.handleUIStateChange(message.data.state)
          break

        default:
          // Any other pushed (non-response) event is chain-specific and not a
          // core concern. Forward it verbatim; the facades pick the ones they
          // understand (the EVM facade interprets EIP1193_*). The core never
          // enumerates chain-specific message types.
          this.emit('iframeEvent', message)
      }
    } catch (error) {
      this.log('Error handling message', { error, event })
      return
    }
  }

  private async sendRequest<T, Q>({
    type,
    data,
    timeout = DEFAULT_REQUEST_TIMEOUT
  }: {
    type: MessageType
    data: T
    timeout?: number | null
  }): Promise<Q> {
    await this.waitForHandshake()

    const requestId = this.generateRequestId()
    const reqSchema = iframeRequestSchema[type]
    if (!reqSchema) {
      throw new WidgetError({
        status: 500,
        errorCode: 'invalid_data',
        message: 'Invalid data in request',
        details: `[${type}]: ${requestId}`
      })
    }

    return new Promise((resolve, reject) => {
      let parsedData: unknown = undefined
      try {
        parsedData = data !== undefined ? reqSchema?.request.schema?.parse(data) : undefined
      } catch (error) {
        this.log('Error parsing data', { type, data, error })
        return reject(
          new WidgetError({
            status: 500,
            errorCode: 'invalid_data',
            message: 'Invalid data in request',
            details: `[${type}]: ${requestId}`
          })
        )
      }
      // Store the promise handlers
      this.pendingRequests.set(requestId, { resolve, reject })

      // Send the request
      this.postMessage({
        type: reqSchema?.request.type,
        requestId,
        data: parsedData
      })

      if (timeout !== null) {
        // Set a timeout
        setTimeout(() => {
          if (this.pendingRequests.has(requestId)) {
            this.pendingRequests.delete(requestId)
            reject(
              new WidgetError({
                status: 500,
                errorCode: 'request_timeout',
                message: 'Request timed out waiting for response',
                details: `[${type}]: ${requestId}`
              })
            )
          }
        }, timeout || DEFAULT_REQUEST_TIMEOUT)
      }
    })
  }

  // Handle the response to a pending request; the pending request should be initiated with `sendRequest`
  private async handlePendingResponse(message: PostMessage): Promise<void> {
    if (!message?.requestId || !this.pendingRequests.has(message.requestId)) {
      this.log('Error: No requestId or pendingRequests.has(requestId) is false', { message })
      return
    }

    const dataSchema = dataSchemaParsers[message.type]
    if (!dataSchema) {
      this.log(`Unknown message type: ${message.type}`, { message })
      return
    }

    const { resolve, reject } = this.pendingRequests.get(message.requestId) || {}
    if (!resolve || !reject) {
      this.log('Error: No resolve or reject function found for requestId', { message })
      return
    }
    // Remove the pending request so we don't try to handle it again.
    this.pendingRequests.delete(message.requestId)

    if (message.type === MessageType.ERROR_RESPONSE) {
      this.log('Error response received', { message })
      return reject(new WidgetError(message.data as ErrorResponseData))
    }

    try {
      const parsedData = dataSchema.parse(message.data)
      return resolve(parsedData)
    } catch (error) {
      this.log('Error parsing data', { error, message })
      return reject(
        new WidgetError({
          status: 500,
          errorCode: 'invalid_data',
          message: 'Invalid data in response',
          details: `[${message.type}]: ${message.requestId}`
        })
      )
    }
  }

  /**
   * Generate a unique request ID
   */
  private generateRequestId(): string {
    return `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`
  }

  private getWidgetWindow(): Window | null {
    return this.windowWrapper?.getContentWindow() ?? this.trustedWidgetWindow
  }

  private isWidgetMessageSource(source: MessageEvent['source']): source is Window {
    const widgetWindow = this.getWidgetWindow()
    if (!widgetWindow) {
      this.log('Ignoring message because widget window reference is unavailable', { source })
      return false
    }
    if (source !== widgetWindow) {
      this.log('Ignoring message from unexpected window source', { source })
      return false
    }
    return true
  }

  private sanitizeWidgetBaseUrl(url: string): string {
    try {
      const candidate = new URL(url)
      const hostname = candidate.hostname.toLowerCase()
      const isLocalOverride = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(hostname)
      if (candidate.protocol !== 'https:' && !(isLocalOverride && candidate.protocol === 'http:')) {
        throw new Error('Widget base URL must use https or http://localhost for development.')
      }
      const normalizedPath = candidate.pathname.replace(/\/+$/, '')
      return `${candidate.origin}${normalizedPath === '/' ? '' : normalizedPath}`
    } catch (error) {
      throw new WidgetError({
        status: 400,
        errorCode: 'invalid_widget_base_url',
        message: 'Invalid development.widgetBaseUrl. Use https://... or http://localhost.',
        details: error instanceof Error ? error.message : undefined
      })
    }
  }
}

const PRODUCTION_REDIRECT_BASE_URL = 'https://api.narval.xyz'
const SANDBOX_REDIRECT_BASE_URL = 'https://api-staging.narval.xyz'
