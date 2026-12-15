import { closeFirst, closeOpenSession, sendGuarded } from './close'
import { storedSessionOf } from './queries'
import { payments, type Payments } from './stripe'

vi.mock('./queries', () => ({ storedSessionOf: vi.fn() }))
vi.mock('./stripe', () => ({ payments: vi.fn() }))

const OPEN = 'cs_test_e2eInventedOpenSession'

/** A stand-in Stripe whose expireSession answers `answer` (or throws when it is an Error). */
function standIn(answer: 'expired' | 'complete' | 'gone' | Error): Payments & { expireSession: ReturnType<typeof vi.fn> } {
  return {
    expireSession: vi.fn(async () => {
      if (answer instanceof Error) throw answer
      return answer
    }),
    createSession: vi.fn(),
    readSession: vi.fn(),
  }
}

beforeEach(() => {
  vi.mocked(storedSessionOf).mockReset().mockResolvedValue({ sessionId: OPEN })
  vi.mocked(payments).mockReset().mockReturnValue(null)
})
afterEach(() => vi.restoreAllMocks())

test('no session stored (or no such order): none, and nothing is asked of Stripe', async () => {
  const stripe = standIn('expired')
  vi.mocked(storedSessionOf).mockResolvedValue({ sessionId: null })
  expect(await closeOpenSession('o1', stripe)).toEqual({ outcome: 'none', sessionId: null })
  vi.mocked(storedSessionOf).mockResolvedValue(null)
  expect(await closeOpenSession('o1', stripe)).toEqual({ outcome: 'none', sessionId: null })
  expect(stripe.expireSession).not.toHaveBeenCalled()
})

test('with payments off there is no session: none', async () => {
  vi.mocked(storedSessionOf).mockResolvedValue({ sessionId: null })
  expect(await closeOpenSession('o1', null)).toEqual({ outcome: 'none', sessionId: null })
})

test('a session stored with payments off cannot be closed: not connected, never none', async () => {
  expect(await closeOpenSession('o1', null)).toEqual({ outcome: 'not_connected', sessionId: OPEN })
})

test('closeFirst refuses that in its own words: the webhook can still pay that session', async () => {
  expect(await closeFirst('o1')).toEqual({ refusal: 'Payments are not connected, and this order has an open Stripe checkout.' })
})

test('the stored session is expired at Stripe: closed, with its id; one Stripe no longer has is closed too', async () => {
  for (const answer of ['expired', 'gone'] as const) {
    const stripe = standIn(answer)
    expect(await closeOpenSession('o1', stripe)).toEqual({ outcome: 'closed', sessionId: OPEN })
    expect(stripe.expireSession).toHaveBeenCalledWith(OPEN)
  }
})

test('Stripe says it is complete: paying', async () => {
  expect(await closeOpenSession('o1', standIn('complete'))).toEqual({ outcome: 'paying', sessionId: OPEN })
})

test('Stripe throws: unreachable, logged by the session id\'s last 6 characters only', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await closeOpenSession('o1', standIn(new Error(`no answer for ${OPEN}`)))).toEqual({ outcome: 'unreachable', sessionId: OPEN })
  const line = logged.mock.calls.flat().join(' ')
  expect(line).toContain('…ession')
  expect(line).not.toContain(OPEN)
})

test('closeFirst words paying and unreachable as refusals, and hands on the session closed', async () => {
  vi.mocked(payments).mockReturnValue(standIn('complete'))
  expect(await closeFirst('o1')).toEqual({ refusal: 'This order is being paid right now. Try again in a minute.' })
  vi.mocked(payments).mockReturnValue(standIn(new Error('down')))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await closeFirst('o1')).toEqual({ refusal: 'Stripe could not be reached. Try again.' })
  vi.mocked(payments).mockReturnValue(standIn('expired'))
  expect(await closeFirst('o1')).toEqual({ closed: OPEN })
  vi.mocked(storedSessionOf).mockResolvedValue({ sessionId: null })
  expect(await closeFirst('o1')).toEqual({ closed: null })
})

describe('sendGuarded', () => {
  const coded = (code: string) => Object.assign(new Error('Failed query'), { cause: Object.assign(new Error('from the database'), { code }) })

  test('the answer when the transaction went through', async () => {
    expect(await sendGuarded(async () => 'answer')).toBe('answer')
  })

  test('null when the guard stopped it: the transaction failed with division by zero, its own code', async () => {
    expect(await sendGuarded(() => Promise.reject(coded('22012')))).toBeNull()
  })

  test('any other failure is thrown on, a lost answer included (it may have committed)', async () => {
    await expect(sendGuarded(() => Promise.reject(new Error('lost')))).rejects.toThrow('lost')
    await expect(sendGuarded(() => Promise.reject(coded('40001')))).rejects.toThrow('Failed query')
    expect(storedSessionOf).not.toHaveBeenCalled()
  })
})
