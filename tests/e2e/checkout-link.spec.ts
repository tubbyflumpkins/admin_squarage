import { expect, test, type APIRequestContext } from '@playwright/test'
import { E2E_STORE_API_SECRET, E2E_STORE_SITE_URL, E2E_TEST_FLAT_RATE_CENTS } from '../../scripts/e2eEnv'
import { e2eDatabase as database } from './database'
import { fakeStripe, formOf } from './fakeStripe'
import { deleteLinks, fingerprintOf, insertOption, newToken } from './links'

// A custom link's checkout, through the run's server on the tests' own database, Stripe stood in by the run's fake:
// the start call (src/store/start.ts) and the shipping call (shipping.ts) for `source: { kind: 'link', token, option }`.
// The labs link rows (`shared_designs`) are invented here on the tests' database only, customer "E2E checklink: …"
// (deleted by their tokens after each test). The main server has the flat test rate as its rate source, so a
// calculated link with no "Ships like" variant is priced by it (dev only); fixed and free links need no source.

const PREFIX = 'E2E checklink: '
const TEXAS = { name: `${PREFIX}Invented Customer`, phone: '512-555-0100', address: { line1: '12 Invented Street', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } }
const tokens: string[] = []

test.afterEach(async () => {
  await deleteLinks(PREFIX, tokens.splice(0))
})
test.beforeEach(async () => {
  await fakeStripe.reset()
})

const headers = () => ({ Authorization: `Bearer ${E2E_STORE_API_SECRET}`, 'x-forwarded-for': `e2e-${crypto.randomUUID()}` })
type Started = { checkoutId: string; statusToken: string; clientSecret: string; delivery: string; lines: Record<string, unknown>[]; subtotalCents: number; changes: unknown[]; shipping: { mode: string; amountCents?: number }; shipTo: unknown; options: { id: string; kind: string; label: string; amountCents: number }[]; problem?: string; publishableKey?: string }

async function start(request: APIRequestContext, token: string, over: { option?: number; checkoutId?: string; delivery?: string; contact?: unknown } = {}) {
  const response = await request.post('/api/store/checkout', { headers: headers(), data: { ...(over.checkoutId ? { checkoutId: over.checkoutId } : {}), source: { kind: 'link', token, option: over.option ?? 1 }, delivery: over.delivery ?? 'ship', ...(over.contact ? { contact: over.contact } : {}) } })
  return { status: response.status(), body: (await response.json()) as Started }
}
async function address(request: APIRequestContext, checkoutId: string) {
  const response = await request.post(`/api/store/checkout/${checkoutId}/shipping`, { headers: headers(), data: TEXAS })
  return { status: response.status(), body: (await response.json()) as Started & { options: Started['options']; selectedId?: string; totals?: Record<string, number> } }
}
const rowOf = async (id: string) =>
  (await database()`select kind, status, share_token, share_option, share_fingerprint, stripe_session_id as session, lines, subtotal_cents, delivery, customer_name, customer_email, offers, ship_to from checkouts where id = ${id}`)[0]
const writes = async () => (await fakeStripe.calls()).filter((call) => call.method === 'POST').map((call) => [call.path === '/v1/checkout/sessions' ? 'create' : call.path.endsWith('/expire') ? 'expire' : 'update', formOf(call), call.path] as const)

async function link(over: Omit<Parameters<typeof insertOption>[0], 'prefix' | 'token'> & { token?: string } = {}) {
  const token = over.token ?? newToken()
  tokens.push(token)
  await insertOption({ prefix: PREFIX, ...over, token })
  return token
}

test('an unknown token, a revoked link and an option that does not exist are refused in one body; no session is made', async ({ request }) => {
  const revoked = await link({ status: 'revoked' })
  const live = await link()
  const answers = [await start(request, newToken()), await start(request, revoked), await start(request, live, { option: 9 })]
  for (const answer of answers) expect(answer).toEqual({ status: 404, body: { problem: 'not_found' } })
  expect(await fakeStripe.calls()).toEqual([])
  expect((await database()`select count(*)::int as n from checkouts where share_token = any(${[revoked, live]}::text[])`)[0].n).toBe(0)
})

test('a link is frozen as it is: one line at the price, the row\'s token, option and fingerprint, the link\'s customer as the contact, a session of that one line', async ({ request }) => {
  const token = await link({ option: 2, priceCents: 90_000 })
  const first = await start(request, token, { option: 2, contact: { phone: '512-555-0100' } })
  expect(first.status).toBe(200)
  expect(first.body).toMatchObject({ delivery: 'ship', subtotalCents: 90_000, shipping: { mode: 'calculated' }, shipTo: null, options: [], changes: [], lines: [{ variantId: null, title: 'Warped Console', variantTitle: 'Console / Walnut', quantity: 1, unitCents: 90_000, lineCents: 90_000, imageSrc: null }] })
  expect(first.body.publishableKey).toMatch(/^pk_test_/)
  const row = await rowOf(first.body.checkoutId)
  expect(row).toMatchObject({ kind: 'link', status: 'open', share_token: token, share_option: 2, share_fingerprint: await fingerprintOf(token, 2), subtotal_cents: 90_000, delivery: 'ship', customer_name: `${PREFIX}Link Customer`, customer_email: 'invented.link.customer@example.com' })
  expect(row.lines).toEqual([{ variantId: null, productId: null, title: 'Warped Console', variantTitle: 'Console / Walnut', collection: 'Warped', quantity: 1, unitCents: 90_000, fromStock: false, imageSrc: null, officeTitle: `${PREFIX}Tall Wave, Console / Walnut` }])
  const calls = await writes()
  expect(calls.map(([what]) => what)).toEqual(['create'])
  expect(calls[0][1]).toMatchObject({ 'line_items[0][price_data][unit_amount]': '90000', 'line_items[0][quantity]': '1', 'line_items[0][price_data][product_data][name]': 'Warped Console, Console / Walnut', return_url: `${E2E_STORE_SITE_URL}/checkout/done?t=${first.body.statusToken}` })
  expect(JSON.stringify(calls)).not.toContain(token)
  // the same checkout again: the same session, nothing changed at Stripe
  const again = await start(request, token, { option: 2, checkoutId: first.body.checkoutId })
  expect(again.body).toMatchObject({ checkoutId: first.body.checkoutId, clientSecret: first.body.clientSecret })
  expect((await writes()).map(([what]) => what)).toEqual(['create'])
})

test('another option, then another browser: one open checkout per link, the earlier one and its session ended', async ({ request }) => {
  const token = await link()
  await insertOption({ prefix: PREFIX, token, option: 2, priceCents: 90_000 })
  const first = await start(request, token, { option: 1 })
  const second = await start(request, token, { option: 2, checkoutId: first.body.checkoutId })
  expect(second.body.checkoutId).not.toBe(first.body.checkoutId)
  expect(await rowOf(first.body.checkoutId)).toMatchObject({ status: 'expired' })
  const third = await start(request, token, { option: 2 })
  expect(await rowOf(second.body.checkoutId)).toMatchObject({ status: 'expired' })
  expect(await rowOf(third.body.checkoutId)).toMatchObject({ status: 'open' })
  const open = (await database()`select count(*)::int as n from checkouts where share_token = ${token} and status = 'open'`)[0].n
  expect(open).toBe(1)
  expect((await writes()).map(([what]) => what)).toEqual(['create', 'expire', 'create', 'expire', 'create'])
  expect((await fakeStripe.sessions()).filter((one) => one.status === 'open')).toHaveLength(1)
})

test('a link re-priced since: not reused, the old session expired, a new checkout at the new price, and the answer says the price moved', async ({ request }) => {
  const token = await link()
  const first = await start(request, token)
  await database()`update shared_designs set price_cents = 110000 where token = ${token}`
  const next = await start(request, token, { checkoutId: first.body.checkoutId })
  expect(next.body.checkoutId).not.toBe(first.body.checkoutId)
  expect(next.body).toMatchObject({ subtotalCents: 110_000, changes: [{ variantId: null, reason: 'price' }] })
  expect(await rowOf(first.body.checkoutId)).toMatchObject({ status: 'expired' })
  expect(await rowOf(next.body.checkoutId)).toMatchObject({ status: 'open', subtotal_cents: 110_000, share_fingerprint: await fingerprintOf(token) })
  // revoked: refused, and its checkout ended
  await database()`update shared_designs set status = 'revoked', revoked_at = now() where token = ${token}`
  expect(await start(request, token, { checkoutId: next.body.checkoutId })).toEqual({ status: 404, body: { problem: 'not_found' } })
  expect(await rowOf(next.body.checkoutId)).toMatchObject({ status: 'expired' })
  expect((await fakeStripe.sessions()).filter((one) => one.status === 'open')).toEqual([])
})

test('a paid link is closed: the status token only for the checkout that was paid', async ({ request }) => {
  const token = await link()
  const first = await start(request, token)
  const [order, project] = [crypto.randomUUID(), crypto.randomUUID()]
  await database()`insert into projects (id, name) values (${project}, ${`${PREFIX}project`})`
  await database()`insert into orders (id, source, customer_name, placed_day, project_id, share_token, share_option, checkout_id, status_token, paid_day, due_day, paid_via)
    values (${order}, 'custom_link', ${`${PREFIX}Paid`}, '2026-12-01', ${project}, ${token}, 1, ${first.body.checkoutId}, ${first.body.statusToken}, '2026-12-01', '2026-12-20', 'stripe')`
  expect(await start(request, token, { checkoutId: first.body.checkoutId })).toEqual({ status: 409, body: { problem: 'closed', statusToken: first.body.statusToken } })
  expect(await start(request, token)).toEqual({ status: 409, body: { problem: 'closed' } })
  expect(await start(request, token, { checkoutId: crypto.randomUUID() })).toEqual({ status: 409, body: { problem: 'closed' } })
  expect(await start(request, token, { option: 3 })).toEqual({ status: 409, body: { problem: 'closed' } })
})

test('delivery: a shelf link is never a pickup; an invoice with delivery none is the pickup shape, whatever the request names', async ({ request }) => {
  const shelf = await link()
  expect(await start(request, shelf, { delivery: 'pickup' })).toEqual({ status: 422, body: { problem: 'invalid' } })
  expect(await writes()).toEqual([])
  const invoice = await link({ variant: 'materials' })
  const picked = await start(request, invoice, { delivery: 'ship' })
  expect(picked.status).toBe(200)
  expect(picked.body).toMatchObject({ delivery: 'pickup', shipping: { mode: 'pickup' }, subtotalCents: 25_000, lines: [{ title: `${PREFIX}Sheet`, quantity: 5, unitCents: 5_000 }] })
  expect(await rowOf(picked.body.checkoutId)).toMatchObject({ delivery: 'pickup', lines: [expect.objectContaining({ fromStock: true, variantId: null })] })
  const [made] = await writes()
  expect(Object.keys(made[1]).filter((key) => key.startsWith('shipping_address_collection'))).toEqual([])
  expect(made[1]).toMatchObject({ 'shipping_options[0][shipping_rate_data][display_name]': 'Pickup' })
  // an address for a pickup is refused as it is for a cart's
  expect((await address(request, picked.body.checkoutId)).body).toEqual({ problem: 'pickup' })
})

test('the shipping call: a fixed link has one offer at the link\'s amount, a free one one offer at 0, a calculated one with no "Ships like" is priced by the dev flat rate; all in ONE update with the address', async ({ request }) => {
  const fixed = await link({ shippingCents: 1_850 })
  const f = await start(request, fixed)
  expect(f.body.shipping).toEqual({ mode: 'fixed', amountCents: 1_850 })
  const fixedOffer = await address(request, f.body.checkoutId)
  expect(fixedOffer.status).toBe(200)
  expect(fixedOffer.body.options).toEqual([{ id: expect.stringMatching(/^shr_/), kind: 'fixed', label: 'Shipping', amountCents: 1_850 }])
  expect(fixedOffer.body.totals).toEqual({ subtotalCents: 120_000, discountCents: 0, shippingCents: 1_850, taxCents: 0, totalCents: 121_850 })
  expect((await rowOf(f.body.checkoutId)).offers).toMatchObject({ options: [expect.objectContaining({ kind: 'fixed', amountCents: 1_850 })] })
  let calls = await writes()
  expect(calls.map(([what]) => what)).toEqual(['create', 'update'])
  expect(calls[1][1]).toMatchObject({ 'collected_information[shipping_details][address][postal_code]': '78701', 'shipping_options[0][shipping_rate_data][display_name]': 'Shipping', 'shipping_options[0][shipping_rate_data][fixed_amount][amount]': '1850' })

  await fakeStripe.reset()
  const free = await link({ shippingCents: 0 })
  const g = await start(request, free)
  expect(g.body.shipping).toEqual({ mode: 'free' })
  expect((await address(request, g.body.checkoutId)).body.options).toEqual([{ id: expect.stringMatching(/^shr_/), kind: 'free', label: 'Free shipping', amountCents: 0 }])

  await fakeStripe.reset()
  const calculated = await link()
  const c = await start(request, calculated)
  const flat = await address(request, c.body.checkoutId)
  expect(flat.body.options).toEqual([{ id: expect.stringMatching(/^shr_/), kind: 'carrier', label: 'Standard shipping (test)', amountCents: E2E_TEST_FLAT_RATE_CENTS }])
  calls = await writes()
  expect(calls.map(([what]) => what)).toEqual(['create', 'update'])
})

test('the shipping call for a link changed since the checkout was made is expired: the page starts again, and nothing is written to Stripe', async ({ request }) => {
  const token = await link({ shippingCents: 1_850 })
  const first = await start(request, token)
  await database()`update shared_designs set shipping_cents = 2500 where token = ${token}`
  expect(await address(request, first.body.checkoutId)).toMatchObject({ status: 409, body: { problem: 'expired' } })
  // no address or offers are written; the session is expired and the row ended, so nothing payable is left behind
  expect((await writes()).map(([what]) => what)).toEqual(['create', 'expire'])
  expect((await rowOf(first.body.checkoutId)).ship_to).toBeNull()
  expect(await rowOf(first.body.checkoutId)).toMatchObject({ status: 'expired' })
})

test('the limit per link: 20 starts a minute for one token, and the limit answers the same for a token that does not exist', async ({ request }) => {
  const token = newToken()
  const answers: number[] = []
  for (let n = 0; n < 21; n++) answers.push((await start(request, token)).status)
  expect(answers.slice(0, 20)).toEqual(Array(20).fill(404))
  expect(answers[20]).toBe(429)
  // another link is not held up
  expect((await start(request, newToken())).status).toBe(404)
})

test('a link\'s open checkout whose row cannot be parsed is still ended, its session expired', async ({ request }) => {
  const token = await link()
  const broken = crypto.randomUUID()
  const session = `cs_test_e2eBroken${crypto.randomUUID().replace(/-/g, '')}`
  await database()`
    insert into checkouts (id, kind, status, order_id, project_id, status_token, stripe_session_id, share_token, share_option, share_fingerprint, lines, subtotal_cents, delivery, expires_at)
    values (${broken}, 'link', 'open', ${crypto.randomUUID()}, ${crypto.randomUUID()}, ${crypto.randomUUID().replace(/-/g, '')}, ${session}, ${token}, 1, 'garbage', '{"not":"lines"}'::jsonb, 1, 'ship', now() + interval '1 hour')`
  try {
    await fakeStripe.session(session, 'open')
    const started = await start(request, token)
    expect(started.status).toBe(200)
    expect((await rowOf(broken)).status).toBe('expired')
    expect((await fakeStripe.sessions()).find((one) => one.id === session)?.status).toBe('expired')
    expect((await database()`select count(*)::int as n from checkouts where share_token = ${token} and status = 'open'`)[0].n).toBe(1)
  } finally {
    await database()`delete from checkouts where id = ${broken}`
  }
})

test('an option that does not exist on a live link ends nothing; a link labs marked paid by hand ends the open checkout and is closed', async ({ request }) => {
  const token = await link()
  const first = await start(request, token)
  expect(await start(request, token, { option: 7 })).toEqual({ status: 404, body: { problem: 'not_found' } })
  expect(await rowOf(first.body.checkoutId)).toMatchObject({ status: 'open' })
  await database()`update shared_designs set status = 'paid', paid_at = now() where token = ${token}`
  expect(await start(request, token)).toEqual({ status: 409, body: { problem: 'closed' } })
  expect(await rowOf(first.body.checkoutId)).toMatchObject({ status: 'expired' })
  expect((await fakeStripe.sessions()).filter((one) => one.status === 'open')).toEqual([])
})

test('the price moves while the customer types the address: the shipping call says expired, and the start that follows says the price moved', async ({ request }) => {
  const token = await link({ shippingCents: 1_850 })
  const first = await start(request, token)
  await database()`update shared_designs set price_cents = 130000 where token = ${token}`
  expect(await address(request, first.body.checkoutId)).toMatchObject({ status: 409, body: { problem: 'expired' } })
  const next = await start(request, token, { checkoutId: first.body.checkoutId })
  expect(next.body).toMatchObject({ subtotalCents: 130_000, changes: [{ variantId: null, reason: 'price' }] })
  expect(next.body.checkoutId).not.toBe(first.body.checkoutId)
  // a checkout id of another link learns nothing
  const other = await link({ priceCents: 70_000 })
  const theirs = await start(request, other)
  await database()`update checkouts set status = 'expired' where id = ${theirs.body.checkoutId}`
  expect((await start(request, token, { checkoutId: theirs.body.checkoutId })).body.changes).toEqual([])
})
