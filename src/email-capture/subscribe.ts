import 'server-only'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { asc, eq, sql } from 'drizzle-orm'
import { db } from '@/db'
import { emailSubscribers } from '@/db/schema'
import { createRateLimit } from '@/lib/rateLimit'
import { checkEmail } from './validate'
import type { WelcomeLink } from './welcomeEmail'

/** The outside calls, handed in so tests never reach Shopify, Stripe or Resend. */
export type SubscribeDeps = {
  createDiscountCode(email: string): Promise<string | null>
  /**
   * Handed in only while new subscribers get Stripe codes (DISCOUNT_CODES=stripe, discount.ts): then it is asked in
   * place of createDiscountCode, with the id of the row about to be saved and never the email, and the promotion
   * code's id it answers is stored beside the code. Left out, everything here is as it was before Stripe codes.
   */
  createStripeCode?(subscriberId: string): Promise<{ code: string; promotionCodeId: string } | null>
  /** `link` is named only for a code made at Stripe (`fragment`); a Shopify code's call is the two arguments it always was. */
  sendWelcomeEmail(to: string, code: string, link?: WelcomeLink): Promise<void>
  now(): Date
}

/**
 * `body` is the parsed body, or a function that reads it: the route hands a reader, so a caller refused for the
 * key or the rate limit never has its body read at all.
 */
export type SubscribeInput = { body: unknown; apiKey: string | null; ip: string; userAgent: string | undefined }

export type SubscribeAnswer = { status: number; body: Record<string, unknown> }

/**
 * The stored address is the one typed when the row was made: matched trimmed and without case (the typed one is
 * both already, checkEmail), so an old row stored with capitals or spaces is found and never doubled. No row rewritten.
 * Two old rows may match one address (stored when only the exact text was unique): the lookup takes the oldest, and
 * a write names that row by its id, so the other is never changed.
 */
const sameAddress = (email: string) => eq(sql`lower(btrim(${emailSubscribers.email}))`, email)

/** Stored instead of a code when Shopify made none, as the old route stores it. */
const PENDING = 'PENDING'
const UNIQUE_VIOLATION = '23505'

const limit = createRateLimit()

const answer = (status: number, body: Record<string, unknown>): SubscribeAnswer => ({ status, body })
const refused = (status: number, message: string) => answer(status, { success: false, message })

/**
 * The X-API-Key header against EMAIL_CAPTURE_API_KEY. An unset or empty key matches nothing, so an absent
 * header never equals an absent key. Compared as fixed-length digests in constant time.
 */
export function keyMatches(given: string | null, expected: string | undefined): boolean {
  if (!expected || !given) return false
  const digest = (value: string) => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(given), digest(expected))
}

/** A body string as the old route kept it: trimmed, cased, the first 50 characters; a NUL dropped (Postgres refuses it). */
function cleaned(value: unknown, casing: 'lower' | 'upper'): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.replace(/\u0000/g, '').trim()
  return (casing === 'lower' ? trimmed.toLowerCase() : trimmed.toUpperCase()).substring(0, 50)
}

/** The Postgres code on the error or on the driver's error it wraps. */
function postgresCode(error: unknown): unknown {
  for (let at: unknown = error, depth = 0; at && typeof at === 'object' && depth < 4; at = (at as { cause?: unknown }).cause, depth++) {
    const { code } = at as { code?: unknown }
    if (typeof code === 'string') return code
  }
  return undefined
}

/**
 * The website's welcome-code popup: the old route's answers, branch by branch (the contract table is in the
 * email-capture skill; subscribe.test.ts asserts it).
 * Logs only short reasons: never an address, the key, a code or an error's message (a query's parameters).
 */
export async function handleSubscribe(input: SubscribeInput, deps: SubscribeDeps): Promise<SubscribeAnswer> {
  try {
    if (!keyMatches(input.apiKey, process.env.EMAIL_CAPTURE_API_KEY)) return refused(401, 'Unauthorized')

    const now = deps.now()
    if (!limit.allow(input.ip, now.getTime())) return refused(429, 'Too many requests. Please try again later.')

    const raw: unknown = typeof input.body === 'function' ? await (input.body as () => Promise<unknown>)() : input.body
    // Not JSON, too large, null or not an object: read as an empty object, so the answer is "Email is required"
    const body = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>

    const checked = checkEmail(body.email)
    if (!checked.valid) {
      if (checked.errorCode === 'DISPOSABLE_EMAIL') console.log('Email capture: refused a disposable address')
      return answer(400, { success: false, message: checked.message, errorCode: checked.errorCode })
    }
    const email = checked.email

    const consentMarketing = body.consentMarketing
    if (typeof consentMarketing !== 'boolean') return refused(400, 'Marketing consent is required')

    const source = cleaned(body.source, 'lower') ?? 'popup'
    // The body's own code is the old route's field (the website sends none). While codes are made at Stripe it is not
    // read at all: a code is Stripe's or there is none. With Shopify codes it is read as it always was
    const bodyCode = deps.createStripeCode ? null : cleaned(body.discountCode, 'upper')

    if (!db) return refused(500, 'Database connection error')

    const [existing] = await db
      .select({ id: emailSubscribers.id, consentMarketing: emailSubscribers.consentMarketing, discountCode: emailSubscribers.discountCode, stripePromotionCodeId: emailSubscribers.stripePromotionCodeId })
      .from(emailSubscribers)
      .where(sameAddress(email))
      .orderBy(asc(emailSubscribers.createdAt), asc(emailSubscribers.id))
      .limit(1)

    if (existing) {
      if (existing.consentMarketing !== consentMarketing) {
        await db
          .update(emailSubscribers)
          .set({
            consentMarketing,
            consentTimestamp: consentMarketing ? now : null,
            source,
            // A code made at Stripe stays: its promotion code's id is beside it, and a paid order finds the text by that id.
            // The body's own code (read only with Shopify codes, above) may replace only a row that holds no such id
            discountCode: existing.stripePromotionCodeId ? existing.discountCode : bodyCode || existing.discountCode,
            ipAddress: input.ip,
            userAgent: input.userAgent,
            updatedAt: now,
          })
          .where(eq(emailSubscribers.id, existing.id))
        return answer(200, {
          success: true,
          message: consentMarketing ? "Welcome back! You've been resubscribed to our newsletter." : "You've been unsubscribed from our newsletter.",
          isExisting: true,
        })
      }
      return answer(200, {
        success: true,
        message: "You're already subscribed! Thanks for your continued interest.",
        isExisting: true,
        ...(existing.discountCode ? { discountCode: existing.discountCode } : {}),
      })
    }

    // The row's id, made before the code: a Stripe code names its subscriber by it
    const id = randomUUID()
    let madeCode: string | null = null
    let promotionCodeId: string | null = null
    if (consentMarketing) {
      try {
        if (deps.createStripeCode) {
          const made = await deps.createStripeCode(id)
          madeCode = made?.code || null
          promotionCodeId = madeCode && made?.promotionCodeId ? made.promotionCodeId : null
        } else {
          madeCode = (await deps.createDiscountCode(email)) || null
        }
      } catch {
        madeCode = null
        promotionCodeId = null
      }
      if (!madeCode) {
        console.warn('Email capture: no discount code was made; stored PENDING')
        madeCode = PENDING
      }
    }
    const discountCode = madeCode || bodyCode

    await db.insert(emailSubscribers).values({
      id,
      email,
      source,
      discountCode,
      // Only beside a Stripe code that was made: never with a Shopify code, PENDING or the body's own
      ...(promotionCodeId === null ? {} : { stripePromotionCodeId: promotionCodeId }),
      consentMarketing,
      consentTimestamp: consentMarketing ? now : null,
      ipAddress: input.ip,
      userAgent: input.userAgent,
      createdAt: now,
      updatedAt: now,
    })

    if (consentMarketing && discountCode && discountCode !== PENDING) {
      try {
        // A code made at Stripe rides in the link's fragment, which never reaches a server; a Shopify code's email is as it was
        if (promotionCodeId === null) await deps.sendWelcomeEmail(email, discountCode)
        else await deps.sendWelcomeEmail(email, discountCode, 'fragment')
      } catch {
        console.error('Email capture: the welcome email was not sent')
      }
    }

    // As the old route: the key is dropped only for PENDING; a null or empty code is answered as it is
    return answer(200, {
      success: true,
      message: 'Successfully subscribed to newsletter',
      ...(discountCode === PENDING ? {} : { discountCode }),
    })
  } catch (error) {
    const code = postgresCode(error)
    if (code === UNIQUE_VIOLATION) return refused(409, 'Email already exists')
    console.error(`Email capture: failed${typeof code === 'string' ? ` (Postgres ${code})` : ''}`)
    return refused(500, 'Internal server error')
  }
}
