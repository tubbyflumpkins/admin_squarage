// @vitest-environment node
import { revalidatePath } from 'next/cache'
import { stillConfirming } from './confirming'
import { getPayView } from './queries'
import type { PayView } from './view'

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('./queries', () => ({ getPayView: vi.fn() }))

const TOKEN = 'e2eInventedPayTokenAAA'
const open: PayView = { state: 'open', number: 1042, lines: [], shippingCents: 0, taxCents: 0, totalCents: 45_000, sessionStored: true }
const reads = (view: PayView) => vi.mocked(getPayView).mockResolvedValue(view)

afterEach(() => vi.clearAllMocks())

test('still confirming (unpaid, a session stored): true, and nothing is drawn again', async () => {
  reads(open)
  expect(await stillConfirming(TOKEN)).toBe(true)
  expect(getPayView).toHaveBeenCalledWith(TOKEN)
  expect(revalidatePath).not.toHaveBeenCalled()
})

test.each<[string, PayView]>([
  ['paid', { state: 'paid', number: 1042 }],
  ['a bank payment clearing', { state: 'clearing', number: 1042 }],
  ['refunded', { state: 'refunded', number: 1042 }],
  ['closed', { state: 'closed' }],
  ['open with no session (it expired unpaid, or the bank payment failed)', { ...open, sessionStored: false }],
])('%s: false, and the page is drawn again in the same answer, by the pattern and never the token', async (_, view) => {
  reads(view)
  expect(await stillConfirming(TOKEN)).toBe(false)
  expect(vi.mocked(revalidatePath).mock.calls).toEqual([['/pay/[token]', 'page']])
})

test('a failed read throws its fixed words and draws nothing again: the page stays as it is', async () => {
  vi.mocked(getPayView).mockRejectedValue(new Error('The payment link could not be read.'))
  await expect(stillConfirming(TOKEN)).rejects.toThrow('The payment link could not be read.')
  expect(revalidatePath).not.toHaveBeenCalled()
})

test('anything but a string from the browser is read as no token at all', async () => {
  reads({ state: 'closed' })
  expect(await stillConfirming({ token: TOKEN } as unknown as string)).toBe(false)
  expect(getPayView).toHaveBeenCalledWith('')
})
