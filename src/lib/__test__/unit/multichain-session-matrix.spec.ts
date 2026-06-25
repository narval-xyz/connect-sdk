/**
 * MULTICHAIN SESSION MATRIX (Step 1 of the refactor gate) — the proof that EVM and
 * Solana work at par and ANY mix behaves correctly. See
 * ai/decisions/connect-sdk-multichain.md §5.
 *
 * Model: a session has a list of authorized `accounts` plus a single ACTIVE account
 * (by convention `accounts[0]` — the iframe orders the active account first). The
 * EVM provider's `connect{chainId}` reflects the ACTIVE account: it fires iff the
 * active account is EVM. The Solana subset of the session is exposed regardless.
 *
 * Harness: same seam as the EVM oracle — drive the real Widget (core + EvmProvider)
 * over a stubbed transport (`core.sendRequest`), no DOM. Solana goes through the
 * chain-agnostic transport the Wallet Standard wallet uses (`widget.connect` /
 * `widget.request`). We stub the iframe responses per composition and assert what
 * the EVM provider observes and what the Solana subset resolves.
 */
import { hasSession } from '../../has-session.storage'
import { MessageType } from '../../iframe-message.types'
import { NarvalConnectWidget } from '../../widget'

jest.mock('../../has-session.storage', () => ({
  hasSession: jest.fn(() => false),
  setHasSession: jest.fn(),
  clearHasSession: jest.fn()
}))
const hasSessionMock = hasSession as jest.Mock

const EVM_ACCOUNT = {
  type: 'eip155',
  chain: 1,
  address: '0x311c0d6b38cf9a544eb765ad4e1e345b3e24d0ca',
  network: 'eip155:1',
  label: 'pierre'
}
const SOLANA_ACCOUNT = {
  type: 'solana',
  address: '2bw7xPpqkDfVpmH47rjfynvtRsANv9bgWpHc7udmB4SY',
  network: 'solana:devnet',
  label: 'Sol test'
}

type Account = { type?: string; chain?: number; address: string; network: string }

/**
 * Build a Widget whose iframe transport returns the given `accounts` (in order —
 * accounts[0] is the active account) for grant + connection-details, and canned
 * results for Solana sign methods. Records EVM EIP-1193 events.
 */
function buildHarness(accounts: Account[]) {
  const widget = new NarvalConnectWidget({ clientId: 'dev-client-1', env: 'development' })
  const core = widget as unknown as {
    verifiedOrigin: string
    handshakeCompleted: boolean
    open: () => void
    sendRequest: unknown
  }
  core.verifiedOrigin = 'http://localhost:4200'
  core.handshakeCompleted = true
  core.open = () => undefined

  const sendRequest = jest.fn(async ({ type }: { type: MessageType }) => {
    switch (type) {
      case MessageType.START_GRANT_REQUEST:
        return { accounts }
      case MessageType.GET_CONNECTION_DETAILS_REQUEST:
        return { connectionId: 'sc_test', accounts }
      case MessageType.SOLANA_SIGN_AND_SEND_TRANSACTION_REQUEST:
        return { signature: 'MockBase58Sig' }
      case MessageType.SOLANA_SIGN_MESSAGE_REQUEST:
        return { signature: 'MockBase58Sig' }
      case MessageType.EIP1193_RPC_REQUEST:
        return { result: [] }
      default:
        return undefined
    }
  })
  core.sendRequest = sendRequest

  const events: Array<{ event: string; payload: unknown }> = []
  const provider = widget.eip1193Provider as unknown as { on: (ev: string, cb: (p: unknown) => void) => void }
  for (const ev of ['connect', 'disconnect', 'accountsChanged', 'chainChanged']) {
    provider.on(ev, (payload: unknown) => events.push({ event: ev, payload }))
  }

  return { widget, events }
}

const SOLANA_NETWORKS = ['solana:mainnet', 'solana:devnet']
const solanaSubset = (accts: Account[]) => accts.filter((a) => a.network.startsWith('solana:'))

describe('Multichain session matrix — EVM/Solana at par, any mix correct', () => {
  beforeEach(() => hasSessionMock.mockReturnValue(false))
  afterEach(() => jest.clearAllMocks())

  // 1 ── EVM-only session ───────────────────────────────────────────────────────
  describe('EVM-only session [evm]', () => {
    it('EVM provider connects with the active chainId; Solana subset is empty', async () => {
      const { widget, events } = buildHarness([EVM_ACCOUNT])
      const { accounts } = await widget.connect({ networks: SOLANA_NETWORKS }) // a connect populates the session
      // EVM: active is EVM → connect{chainId} fires
      expect(events.find((e) => e.event === 'connect')?.payload).toEqual({ chainId: '0x1' })
      // Solana: no solana accounts authorized
      expect(solanaSubset(accounts)).toHaveLength(0)
    })
  })

  // 2 ── Solana-only session ────────────────────────────────────────────────────
  describe('Solana-only session [solana]', () => {
    it('EVM provider stays disconnected (no connect, no throw); Solana subset has accounts + can sign', async () => {
      const { widget, events } = buildHarness([SOLANA_ACCOUNT])
      const { accounts } = await widget.connect({ networks: SOLANA_NETWORKS })
      // EVM: active is Solana → NO connect event, and crucially no eth_chainId throw
      expect(events.find((e) => e.event === 'connect')).toBeUndefined()
      // Solana: account present + sign works
      expect(solanaSubset(accounts)).toEqual([SOLANA_ACCOUNT])
      await expect(
        widget.request(MessageType.SOLANA_SIGN_AND_SEND_TRANSACTION_REQUEST, {
          from: SOLANA_ACCOUNT.address,
          transaction: 'AQAB',
          chain: 'solana:devnet'
        })
      ).resolves.toEqual({ signature: 'MockBase58Sig' })
    })
  })

  // 3 ── Mixed, active EVM [evm, solana] ─────────────────────────────────────────
  describe('Mixed session, active = EVM [evm, solana]', () => {
    it('EVM provider connects with the EVM chainId; Solana accounts are also present', async () => {
      const { widget, events } = buildHarness([EVM_ACCOUNT, SOLANA_ACCOUNT])
      const { accounts } = await widget.connect({ networks: SOLANA_NETWORKS })
      expect(events.find((e) => e.event === 'connect')?.payload).toEqual({ chainId: '0x1' })
      expect(solanaSubset(accounts)).toEqual([SOLANA_ACCOUNT])
    })
  })

  // 4 ── Mixed, active SOLANA [solana, evm] — the key active-account proof ────────
  describe('Mixed session, active = Solana [solana, evm]', () => {
    it('EVM provider stays disconnected because the ACTIVE account is Solana, even though an EVM account is granted', async () => {
      const { widget, events } = buildHarness([SOLANA_ACCOUNT, EVM_ACCOUNT])
      const { accounts } = await widget.connect({ networks: SOLANA_NETWORKS })
      // The list HAS an EVM account, but the active account (accounts[0]) is Solana
      // → the EVM provider must NOT emit a bogus connect.
      expect(events.find((e) => e.event === 'connect')).toBeUndefined()
      // Both subsets are authorized:
      expect(solanaSubset(accounts)).toEqual([SOLANA_ACCOUNT])
      expect(accounts.some((a) => a.network.startsWith('eip155:'))).toBe(true)
    })
  })
})
