import { createHash } from 'node:crypto'
import { escapeHtml, makeSendWelcomeEmail, WELCOME_SUBJECT, welcomeEmailHtml } from './welcomeEmail'
import { AFTER_LINK, BEFORE_CODE, BETWEEN } from './welcomeEmail.email'

const TO = 'someone@squarage.test'
const CODE = 'WELCOME10-ABC123'
const KEY = 'fake-resend-key'
/** In production the guard lets every address through, as the welcome email always has. */
const PRODUCTION = { VERCEL_ENV: 'production', NODE_ENV: 'production' }

const OLD_DIGEST = '726efacb2b9c9b37604489ad4c7d9677633ff3f6debbb0aa8ba56ed8501a30f2'
/** sha256 of the same rendering with the Shop Now link's host and path changed, and nothing else (the first test below proves that). */
const NEW_DIGEST = 'fe28f5bf0de2ceca28b053962181e1d4ef53dc3c0368e1bd2fc408c0b7739fe5'
const digestOf = (html: string) => createHash('sha256').update(html).digest('hex')
/** The old admin's rendering for a code, from the generated template alone. */
const oldRendering = (code: string) => BEFORE_CODE + code + BETWEEN + code + AFTER_LINK

// Ruled in the final fix wave (contracts I3): the old link, https://squarage.com/collections?discount=<code>, went to
// a page the website does not have. Its host and path change; every other byte of a Shopify code's email stays.
test("the HTML is the old admin's rendering, byte for byte, but for the host and path of the Shop Now link, which now go to a page that exists", () => {
  // sha256 of the old WelcomeEmail template rendered by @react-email/render with this code: the generated template is still that
  expect(digestOf(oldRendering('WELCOME10-QQQQQQ'))).toBe(OLD_DIGEST)
  const html = welcomeEmailHtml('WELCOME10-QQQQQQ')
  expect(html).toBe(oldRendering('WELCOME10-QQQQQQ').replace('href="https://squarage.com/collections?discount=WELCOME10-QQQQQQ"', 'href="https://www.squarage.com/products?discount=WELCOME10-QQQQQQ"'))
  expect(html).not.toBe(oldRendering('WELCOME10-QQQQQQ'))
  expect(digestOf(html)).toBe(NEW_DIGEST)
})

test('the code shows in the box and in the Shop Now link', () => {
  const html = welcomeEmailHtml(CODE)
  expect(html).toContain(`font-family:monospace">${CODE}</h1>`)
  expect(html).toContain(`href="https://www.squarage.com/products?discount=${CODE}"`)
  expect(html).not.toContain('/collections')
  expect(html.split(CODE)).toHaveLength(3)
})

test('whatever is put in is escaped: no markup, no way out of the link', () => {
  const hostile = `"><script>alert('x')</script>&`
  const html = welcomeEmailHtml(hostile)
  expect(html).not.toContain('<script>')
  expect(html).toContain('&quot;&gt;&lt;script&gt;alert(&#x27;x&#x27;)&lt;/script&gt;&amp;</h1>')
  expect(html).toContain('?discount=%22%3E%3Cscript%3Ealert(&#x27;x&#x27;)%3C%2Fscript%3E%26"')
  expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#x27;&amp;&#x27;&lt;/a&gt;')
})

// A code made at Stripe (DISCOUNT_CODES=stripe) rides in the link's fragment: a fragment never reaches a server, a
// Referer or the page's data. A Shopify code keeps the query, and its email is byte for byte what it was.
describe('the link of a Stripe code: the code in the fragment', () => {
  test('`#discount=<code>` in place of `?discount=<code>`, on the site\'s canonical host (www), and nothing else of the email differs but the footer\'s Website link, on www too', () => {
    const html = welcomeEmailHtml(CODE, 'fragment')
    expect(html).toContain(`href="https://www.squarage.com/products#discount=${CODE}"`)
    expect(html).not.toContain('?discount=')
    expect(html).not.toContain('/collections')
    expect(html.split(CODE)).toHaveLength(3)
    // No link to the bare host is left: it only redirects to www, and the site's rule is that every absolute address uses www
    expect(html).not.toContain('href="https://squarage.com')
    expect(html).toBe(
      welcomeEmailHtml(CODE)
        .replace(`href="https://www.squarage.com/products?discount=${CODE}"`, `href="https://www.squarage.com/products#discount=${CODE}"`)
        .replace('href="https://squarage.com"', 'href="https://www.squarage.com"'),
    )
    // The logo and Instagram are where they were
    expect(html).toContain('https://admin.squarage.com/images/logo_main.png')
    expect(html).toContain('href="https://instagram.com/squarage"')
  })

  test("with the website's address given, the logo loads from the website (the same file, which it serves at the same path) and nothing else changes; without it the email is byte for byte as before", () => {
    const SITE = 'https://www.squarage.test'
    const OLD = 'https://admin.squarage.com/images/logo_main.png'
    for (const link of ['query', 'fragment'] as const) {
      const html = welcomeEmailHtml(CODE, link, SITE)
      expect(html).not.toContain('admin.squarage.com')
      // Both places: the picture and the head's preload of it
      expect(html.split(`${SITE}/images/logo_main.png`)).toHaveLength(3)
      expect(html.replaceAll(`${SITE}/images/logo_main.png`, OLD)).toBe(welcomeEmailHtml(CODE, link))
      expect(welcomeEmailHtml(CODE, link, null)).toBe(welcomeEmailHtml(CODE, link))
    }
    expect(welcomeEmailHtml(CODE).split(OLD)).toHaveLength(3)
  })

  test("the sender reads the website's address from STORE_SITE_URL: set, the email it sends loads the logo from there; unset, as before", async () => {
    const htmlWith = async (more: Record<string, string>) => {
      const send = vi.fn(async () => ({ data: { id: 'r1' }, error: null }))
      await makeSendWelcomeEmail({ env: { RESEND_API_KEY: KEY, ...PRODUCTION, ...more }, mailer: vi.fn(() => ({ emails: { send } }) as never) })(TO, CODE, 'fragment')
      return (send.mock.calls[0] as unknown as [{ html: string }])[0].html
    }
    expect(await htmlWith({ STORE_SITE_URL: 'https://www.squarage.test' })).toBe(welcomeEmailHtml(CODE, 'fragment', 'https://www.squarage.test'))
    expect(await htmlWith({})).toBe(welcomeEmailHtml(CODE, 'fragment'))
    expect(await htmlWith({ STORE_SITE_URL: 'not an address' })).toBe(welcomeEmailHtml(CODE, 'fragment'))
  })

  test('with no form named, or `query`, the email is a Shopify code\'s: the query, on the page that exists, and its one digest', () => {
    expect(welcomeEmailHtml(CODE, 'query')).toBe(welcomeEmailHtml(CODE))
    expect(welcomeEmailHtml(CODE)).toContain(`href="https://www.squarage.com/products?discount=${CODE}"`)
    expect(welcomeEmailHtml(CODE)).not.toContain('#discount=')
    // Only the Shop Now link moved: the footer's Website link keeps the old template's bare host (every other byte stays)
    expect(welcomeEmailHtml(CODE).split('www.squarage.com')).toHaveLength(2)
    expect(welcomeEmailHtml(CODE)).toContain('href="https://squarage.com"')
    expect(digestOf(welcomeEmailHtml('WELCOME10-QQQQQQ', 'query'))).toBe(NEW_DIGEST)
  })

  test('whatever is put in is escaped there too', () => {
    const html = welcomeEmailHtml(`"><script>alert('x')</script>&#`, 'fragment')
    expect(html).not.toContain('<script>')
    expect(html).toContain('#discount=%22%3E%3Cscript%3Ealert(&#x27;x&#x27;)%3C%2Fscript%3E%26%23"')
  })

  test('the send carries the form it is asked for, and the query when asked for none', async () => {
    const sent = async (...form: ['fragment'] | []) => {
      const send = vi.fn(() => Promise.resolve({ data: { id: 'r1' }, error: null }))
      await makeSendWelcomeEmail({ env: { RESEND_API_KEY: KEY, ...PRODUCTION }, mailer: vi.fn(() => ({ emails: { send } }) as never) })(TO, CODE, ...form)
      return (send.mock.calls[0] as unknown as [{ html: string }, { idempotencyKey: string }])
    }
    const [stripe, stripeOptions] = await sent('fragment')
    expect(stripe.html).toBe(welcomeEmailHtml(CODE, 'fragment'))
    const [shopify, shopifyOptions] = await sent()
    expect(shopify.html).toBe(welcomeEmailHtml(CODE))
    // The same key either way: one code is one email
    expect([stripeOptions.idempotencyKey, shopifyOptions.idempotencyKey]).toEqual([`welcome-email/${CODE}`, `welcome-email/${CODE}`])
  })
})

describe('sendWelcomeEmail', () => {
  let logs = ''
  beforeEach(() => {
    logs = ''
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void (logs += JSON.stringify(a)))
  })
  afterEach(() => {
    vi.restoreAllMocks()
    for (const secret of [TO, CODE, KEY]) expect(logs).not.toContain(secret)
  })

  function fakeMailer(result: Promise<unknown>) {
    const send = vi.fn(() => result)
    const mailer = vi.fn(() => ({ emails: { send } }) as never)
    return { send, mailer }
  }

  test("one send, with the old admin's sender, reply-to, subject, HTML and tag", async () => {
    const { send, mailer } = fakeMailer(Promise.resolve({ data: { id: 'r1' }, error: null }))
    await makeSendWelcomeEmail({ env: { RESEND_API_KEY: KEY, ...PRODUCTION }, mailer })(TO, CODE)
    expect(mailer).toHaveBeenCalledExactlyOnceWith(KEY)
    expect(send).toHaveBeenCalledTimes(1)
    const [payload, options] = send.mock.calls[0] as unknown as [Record<string, unknown>, Record<string, unknown>]
    expect(payload).toEqual({
      from: 'Squarage <hello@squarage.com>',
      to: TO,
      replyTo: 'hello@squarage.com',
      subject: WELCOME_SUBJECT,
      html: welcomeEmailHtml(CODE),
      headers: { 'X-Entity-Ref-ID': expect.stringMatching(/^[0-9a-f-]{36}$/) },
      tags: [{ name: 'category', value: 'marketing' }],
    })
    expect(WELCOME_SUBJECT).toBe('Welcome to Squarage! Your 10% discount is inside')
    expect(options).toEqual({ idempotencyKey: `welcome-email/${CODE}`, signal: expect.any(AbortSignal) })
  })

  test('RESEND_FROM_EMAIL and RESEND_REPLY_TO are used when set', async () => {
    const { send, mailer } = fakeMailer(Promise.resolve({ data: { id: 'r1' }, error: null }))
    await makeSendWelcomeEmail({ env: { RESEND_API_KEY: KEY, ...PRODUCTION, RESEND_FROM_EMAIL: 'shop@squarage.test', RESEND_REPLY_TO: 'reply@squarage.test' }, mailer })(TO, CODE)
    expect(send.mock.calls[0]).toEqual([expect.objectContaining({ from: 'Squarage <shop@squarage.test>', replyTo: 'reply@squarage.test' }), expect.anything()])
  })

  test('outside production it mails only MAIL_ALLOWED_TO, through the one guarded sender', async () => {
    const allowed = fakeMailer(Promise.resolve({ data: { id: 'r1' }, error: null }))
    await makeSendWelcomeEmail({ env: { RESEND_API_KEY: KEY, VERCEL_ENV: 'preview', MAIL_ALLOWED_TO: ` ${TO.toUpperCase()} ` }, mailer: allowed.mailer })(TO, CODE)
    expect(allowed.send).toHaveBeenCalledTimes(1)
    const held = fakeMailer(Promise.resolve({ data: { id: 'r1' }, error: null }))
    await makeSendWelcomeEmail({ env: { RESEND_API_KEY: KEY, VERCEL_ENV: 'preview', MAIL_ALLOWED_TO: 'someone-else@squarage.test' }, mailer: held.mailer })(TO, CODE)
    await makeSendWelcomeEmail({ env: { RESEND_API_KEY: KEY }, mailer: held.mailer })(TO, CODE)
    expect(held.send).not.toHaveBeenCalled()
    expect(held.mailer).not.toHaveBeenCalled()
    expect(logs).toContain('Held')
  })

  test('in production MAIL_ALLOWED_TO is ignored: any address is mailed', async () => {
    const { send, mailer } = fakeMailer(Promise.resolve({ data: { id: 'r1' }, error: null }))
    await makeSendWelcomeEmail({ env: { RESEND_API_KEY: KEY, ...PRODUCTION, MAIL_ALLOWED_TO: 'someone-else@squarage.test' }, mailer })(TO, CODE)
    expect(send).toHaveBeenCalledTimes(1)
  })

  test('without RESEND_API_KEY nothing is sent and nothing throws', async () => {
    const { send, mailer } = fakeMailer(Promise.resolve({}))
    await expect(makeSendWelcomeEmail({ env: {}, mailer })(TO, CODE)).resolves.toBeUndefined()
    expect(mailer).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    expect(logs).toContain('not configured')
  })

  test('no answer from Resend in 10 s: the send is aborted, logged, never thrown', async () => {
    vi.useFakeTimers()
    try {
      let signal: AbortSignal | undefined
      const send = vi.fn((_: unknown, options: { signal?: AbortSignal }) => {
        signal = options.signal
        return new Promise(() => {}) // never answers, ignores its signal
      })
      const mailer = vi.fn(() => ({ emails: { send } }) as never)
      let settled = false
      void makeSendWelcomeEmail({ env: { RESEND_API_KEY: KEY, ...PRODUCTION }, mailer })(TO, CODE).then(() => (settled = true))
      await vi.advanceTimersByTimeAsync(9_999)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(settled).toBe(true)
      expect(signal?.aborted).toBe(true)
      expect(logs).toContain('No answer from Resend in time')
    } finally {
      vi.useRealTimers()
    }
  })

  test('a refusal or a network error is logged as a reason, never thrown', async () => {
    const refused = fakeMailer(Promise.resolve({ data: null, error: { name: 'validation_error', message: `bad ${TO}`, statusCode: 422 } }))
    await expect(makeSendWelcomeEmail({ env: { RESEND_API_KEY: KEY, ...PRODUCTION }, mailer: refused.mailer })(TO, CODE)).resolves.toBeUndefined()
    expect(logs).toContain('validation_error')
    const broken = fakeMailer(Promise.reject(new Error(`ECONNRESET ${TO} ${KEY}`)))
    await expect(makeSendWelcomeEmail({ env: { RESEND_API_KEY: KEY, ...PRODUCTION }, mailer: broken.mailer })(TO, CODE)).resolves.toBeUndefined()
  })
})
