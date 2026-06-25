/**
 * EVM CHARACTERIZATION ("golden") suite — Step 0 of the multi-chain SDK refactor.
 *
 * See ai/decisions/connect-sdk-multichain.md §5. This pins the CURRENT EVM
 * behavior of the `Widget` core (lifecycle + EIP-1193 request dispatch + emitter
 * events) so the EvmProvider facade extraction (and the Solana surface) can
 * be proven behavior-preserving for EVM. These assertions describe what the code
 * does TODAY (warts included); they must stay green byte-for-byte through the
 * refactor.
 *
 * Harness: the `Widget` constructor is node-safe (guards `typeof window`). We drive
 * the real lifecycle/dispatch/event code and stub only the transport seam
 * (`sendRequest`, private) + force the handshake + no-op `open`, so no iframe/DOM
 * is needed. The ox EIP-1193 emitter is pure JS. `has-session.storage` is mocked so
 * construction never auto-restores (default: no session) and the restore path can
 * be driven explicitly.
 */
import { hasSession } from '../../has-session.storage'
import { EventType, MessageType } from '../../iframe-message.types'
import { NarvalConnectWidget } from '../../widget'

// Control session-existence without touching localStorage. Default: no session,
// so the constructor's asyncInstantiation restore path returns early (safe in node).
// jest.mock is hoisted above the imports, so the import above receives the mock.
jest.mock('../../has-session.storage', () => ({
  hasSession: jest.fn(() => false),
  setHasSession: jest.fn(),
  clearHasSession: jest.fn()
}))
const hasSessionMock = hasSession as jest.Mock

// An EVM session account as it flows back from the iframe (grant/restore).
const EVM_ACCOUNT = {
  type: 'eip155',
  chain: 1,
  address: '0x311c0d6b38cf9a544eb765ad4e1e345b3e24d0ca',
  network: 'eip155:1',
  label: 'pierre'
}

type CannedResponder = (type: MessageType, data: unknown) => unknown

function buildHarness(responder: CannedResponder) {
  const widget = new NarvalConnectWidget({ clientId: 'dev-client-1', env: 'development' })

  const core = widget
  ;(core as unknown as { verifiedOrigin: string }).verifiedOrigin = 'http://localhost:4200'
  ;(core as unknown as { handshakeCompleted: boolean }).handshakeCompleted = true
  ;(core as unknown as { open: (...a: unknown[]) => void }).open = () => undefined

  const sendRequest = jest.fn(async ({ type, data }: { type: MessageType; data: unknown }) => responder(type, data))
  ;(core as unknown as { sendRequest: unknown }).sendRequest = sendRequest

  // Fire-and-forget messages (e.g. the neutral END_SESSION_REQUEST disconnect) go
  // through postMessage, not sendRequest — capture them too.
  const postMessage = jest.fn()
  ;(core as unknown as { postMessage: unknown }).postMessage = postMessage

  const events: Array<{ event: string; payload: unknown }> = []
  const provider = widget.eip1193Provider as unknown as {
    on: (ev: string, cb: (payload: unknown) => void) => void
  }
  for (const ev of ['connect', 'disconnect', 'accountsChanged', 'chainChanged']) {
    provider.on(ev, (payload: unknown) => events.push({ event: ev, payload }))
  }

  return { widget, sendRequest, postMessage, events }
}

/**
 * `checkForExistingSession` early-returns unless `window`+`document` exist (it's a
 * browser-only path). The jest env is `node`, so we define empty globals only for
 * the duration of the call (the widget is already constructed via the node path, so
 * this doesn't trigger the constructor's window-listener registration). Cleaned up
 * after, so other tests keep the node path.
 */
async function withBrowserGlobals<T>(fn: () => Promise<T>): Promise<T> {
  const g = globalThis as unknown as { window?: unknown; document?: unknown }
  g.window = {}
  g.document = {}
  try {
    return await fn()
  } finally {
    delete g.window
    delete g.document
  }
}

/** Build + deliver an incoming iframe message to the real handleMessage router. */
function deliver(widget: NarvalConnectWidget, type: string, data: unknown) {
  const source = {} as Window
  ;(widget as unknown as { trustedWidgetWindow: unknown }).trustedWidgetWindow = source
  ;(widget as unknown as { handleMessage: (e: unknown) => void }).handleMessage({
    origin: 'http://localhost:4200',
    source,
    data: { type, data }
  })
}

describe('Widget EVM characterization (golden — current behavior)', () => {
  beforeEach(() => hasSessionMock.mockReturnValue(false))
  afterEach(() => jest.clearAllMocks())

  // ── connect ────────────────────────────────────────────────────────────────
  describe('wallet_connect (grant → connect event → accounts)', () => {
    it('emits connect{chainId} derived from the granted EVM account and returns its address', async () => {
      const { widget, events } = buildHarness((type) => {
        if (type === MessageType.START_GRANT_REQUEST) return { accounts: [EVM_ACCOUNT] }
        if (type === MessageType.EIP1193_RPC_REQUEST) return { result: [EVM_ACCOUNT.address] }
        return undefined
      })

      const result = await widget.eip1193Provider.request({
        method: 'wallet_connect',
        params: [{ _narval: { chains: [1] } }]
      } as never)

      expect(events.find((e) => e.event === 'connect')?.payload).toEqual({ chainId: '0x1' })
      expect(result).toEqual([EVM_ACCOUNT.address])
    })
  })

  // ── restore ──────────────────────────────────────────────────────────────────
  describe('restore (checkForExistingSession)', () => {
    it('an EVM session restores and emits connect{chainId} from the restored account', async () => {
      const { widget, events } = buildHarness((type) => {
        if (type === MessageType.RESTORE_SESSION_REQUEST) return { accounts: [EVM_ACCOUNT] }
        return undefined
      })
      hasSessionMock.mockReturnValue(true)

      await withBrowserGlobals(() =>
        (widget as unknown as { checkForExistingSession: () => Promise<void> }).checkForExistingSession()
      )

      expect(events.find((e) => e.event === 'connect')?.payload).toEqual({ chainId: '0x1' })
    })

    it('an empty restore tears down via END_SESSION_REQUEST (no connect event)', async () => {
      const { widget, events, postMessage } = buildHarness((type) => {
        if (type === MessageType.RESTORE_SESSION_REQUEST) return { accounts: [] }
        return undefined
      })
      hasSessionMock.mockReturnValue(true)

      await withBrowserGlobals(() =>
        (widget as unknown as { checkForExistingSession: () => Promise<void> }).checkForExistingSession()
      )

      expect(events.find((e) => e.event === 'connect')).toBeUndefined()
      // L2: the core tears down via the neutral, fire-and-forget END_SESSION_REQUEST,
      // not the EVM wallet_disconnect RPC. The iframe's handler runs the same
      // destroySession() teardown, so the EVM-observable behavior is unchanged.
      const endSession = postMessage.mock.calls.find(
        ([msg]) => (msg as { type?: string })?.type === MessageType.END_SESSION_REQUEST
      )
      expect(endSession).toBeDefined()
    })
  })

  // ── readonly prefetch ────────────────────────────────────────────────────────
  describe('readonly RPC prefetch', () => {
    it('fetches eth_chainId before a readonly call (eth_getBalance)', async () => {
      const { widget, sendRequest } = buildHarness((type, data) => {
        if (type === MessageType.EIP1193_RPC_REQUEST) {
          const method = (data as { method?: string })?.method
          if (method === 'eth_chainId') return { result: '0x1' }
        }
        return { result: '0x0' }
      })
      widget.setReadonlyRpcMap({ 1: 'http://localhost:9/rpc' })

      await widget.eip1193Provider
        .request({ method: 'eth_getBalance', params: [EVM_ACCOUNT.address, 'latest'] } as never)
        .catch(() => undefined) // HTTP call fails; we only assert the eth_chainId prefetch

      const chainIdCall = sendRequest.mock.calls.find(
        ([arg]) => (arg?.data as { method?: string })?.method === 'eth_chainId'
      )
      expect(chainIdCall).toBeDefined()
    })
  })

  // ── request dispatch (forwarded to iframe as EIP1193_RPC_REQUEST) ─────────────
  describe('EIP-1193 method dispatch → iframe', () => {
    it.each(['eth_sendTransaction', 'personal_sign', 'eth_signTypedData_v4', 'eth_chainId', 'wallet_disconnect'])(
      'forwards %s as an EIP1193_RPC_REQUEST and returns its result',
      async (method) => {
        const { widget, sendRequest } = buildHarness((type) => {
          if (type === MessageType.EIP1193_RPC_REQUEST) return { result: '0xresult' }
          return undefined
        })

        const result = await widget.eip1193Provider.request({ method, params: [] } as never)

        expect(result).toBe('0xresult')
        const rpcCall = sendRequest.mock.calls.find(([arg]) => arg?.type === MessageType.EIP1193_RPC_REQUEST)
        expect((rpcCall?.[0].data as { method?: string })?.method).toBe(method)
      }
    )
  })

  // ── iframe-pushed events re-emitted on the provider ──────────────────────────
  describe('iframe-pushed events', () => {
    it('re-emits accountsChanged and chainChanged', async () => {
      const { widget, events } = buildHarness(() => undefined)
      deliver(widget, EventType.EIP1193_CHAIN_CHANGED, { chainId: '0x2105' })
      deliver(widget, EventType.EIP1193_ACCOUNTS_CHANGED, { accounts: [EVM_ACCOUNT.address] })

      expect(events.find((e) => e.event === 'chainChanged')?.payload).toBe('0x2105')
      expect(events.find((e) => e.event === 'accountsChanged')?.payload).toEqual([EVM_ACCOUNT.address])
    })

    it('re-emits connect and disconnect', async () => {
      const { widget, events } = buildHarness(() => undefined)
      deliver(widget, EventType.EIP1193_CONNECT, { chainId: '0x1' })
      deliver(widget, EventType.EIP1193_DISCONNECT, { code: 4900, message: 'Disconnected' })

      expect(events.find((e) => e.event === 'connect')?.payload).toEqual({ chainId: '0x1' })
      expect(events.find((e) => e.event === 'disconnect')).toBeDefined()
    })
  })
})
