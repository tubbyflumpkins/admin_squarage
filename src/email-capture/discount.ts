import 'server-only'
import { randomInt } from 'node:crypto'
import { refusalOf } from '@/payments/refusal'
import { promotionCodes, welcomeCoupon, type PromotionCodes } from '@/payments/stripe'
import { DeadlineError, withDeadline } from './deadline'
import type { SubscribeDeps } from './subscribe'
import type { WelcomeLink } from './welcomeEmail'

// The welcome discount a new subscriber gets: 10% off, valid 30 days. Two makers, chosen by DISCOUNT_CODES:
// - `shopify` (and unset): a code in Shopify, exactly as the old admin made it (makeCreateDiscountCode). While the
//   website's checkout is Shopify's this is the only code that works there.
// - `stripe`: a Stripe promotion code under one coupon (makeCreateStripeCode), for the website's own checkout.
// The Shopify maker below is not changed by the Stripe one beside it: its tests are as they were.

/** The Admin API version the old admin calls. Shopify answers a retired version with its oldest supported one. */
const SHOPIFY_API_VERSION = '2024-10'
const CODE_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
const VALID_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000
/** A code already taken is retried with a new one, at most this many tries in all (the old admin retried without end). */
const MAX_TRIES = 3
/** All tries together end within this; then no code is made (PENDING is stored). */
const TOTAL_TIMEOUT_MS = 15_000

const MUTATION = `
  mutation discountCodeBasicCreate($basicCodeDiscount: DiscountCodeBasicInput!) {
    discountCodeBasicCreate(basicCodeDiscount: $basicCodeDiscount) {
      codeDiscountNode {
        id
        codeDiscount {
          ... on DiscountCodeBasic {
            title
            codes(first: 1) { nodes { code } }
            customerGets { value { ... on DiscountPercentage { percentage } } }
            appliesOncePerCustomer
          }
        }
      }
      userErrors { field message code }
    }
  }
`

/** `WELCOME10-` and six letters or digits, as the old admin makes them. */
export function newWelcomeCode(): string {
  let tail = ''
  for (let i = 0; i < 6; i++) tail += CODE_CHARS[randomInt(CODE_CHARS.length)]
  return `WELCOME10-${tail}`
}

/** The store's host from SHOPIFY_SHOP_DOMAIN (a scheme or a trailing slash dropped), or null if it is not a plain host. */
export function shopHost(value: string | undefined): string | null {
  const host = (value ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '')
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host) ? host : null
}

type ShopifyAnswer = {
  errors?: unknown
  data?: {
    discountCodeBasicCreate?: {
      codeDiscountNode?: { codeDiscount?: { codes?: { nodes?: { code?: string }[] } } } | null
      userErrors?: { code?: string | null }[]
    }
  }
}

export type DiscountOptions = {
  fetch: typeof fetch
  env: { SHOPIFY_SHOP_DOMAIN?: string; SHOPIFY_ADMIN_ACCESS_TOKEN?: string; [name: string]: string | undefined }
  now: () => Date
  newCode?: () => string
}

/**
 * The old admin's welcome discount: 10% off the whole order, once per customer, for any customer, for 30 days,
 * made in Shopify with the Admin GraphQL API. Resolves to the code, or null when none was made (no credentials,
 * a refusal, a network error, no answer within 15 seconds for all tries together). Never throws. Logs short
 * reasons only: never the address, the code or the token.
 */
export function makeCreateDiscountCode({ fetch, env, now, newCode = newWelcomeCode }: DiscountOptions) {
  return async function createDiscountCode(email: string): Promise<string | null> {
    const host = shopHost(env.SHOPIFY_SHOP_DOMAIN)
    const token = env.SHOPIFY_ADMIN_ACCESS_TOKEN
    if (!host || !token) {
      console.warn('Shopify discount: not configured')
      return null
    }

    /** One try: the code, null for a refusal, or 'taken' to try again with a new code. Throws on a failed request. */
    async function attempt(signal: AbortSignal): Promise<string | null | 'taken'> {
      const code = newCode()
      const startsAt = now()
      const endsAt = new Date(startsAt.getTime() + VALID_DAYS * DAY_MS)
      const response = await fetch(`https://${host}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Shopify-Access-Token': token! },
        body: JSON.stringify({
          query: MUTATION,
          variables: {
            basicCodeDiscount: {
              title: `Welcome discount for ${email}`,
              code,
              startsAt: startsAt.toISOString(),
              endsAt: endsAt.toISOString(),
              appliesOncePerCustomer: true,
              customerGets: { value: { percentage: 0.1 }, items: { all: true } },
              customerSelection: { all: true },
            },
          },
        }),
        signal,
      })
      if (!response.ok) {
        console.error(`Shopify discount: the request failed (HTTP ${response.status})`)
        return null
      }
      const answer = (await response.json()) as ShopifyAnswer | null
      if (!answer || typeof answer !== 'object' || answer.errors) {
        console.error('Shopify discount: the API answered with errors or nothing')
        return null
      }
      const result = answer.data?.discountCodeBasicCreate
      const userErrors = Array.isArray(result?.userErrors) ? result.userErrors : []
      if (userErrors.length > 0) {
        const codes = userErrors.map((e) => (typeof e?.code === 'string' ? e.code.slice(0, 40) : '?')).join(', ')
        console.error(`Shopify discount: refused (${codes})`)
        return userErrors.some((e) => e?.code === 'TAKEN') ? 'taken' : null
      }
      if (result?.codeDiscountNode?.codeDiscount?.codes?.nodes?.[0]?.code !== code) {
        console.error('Shopify discount: the code made does not match the code asked for')
        return null
      }
      return code
    }

    try {
      return await withDeadline(TOTAL_TIMEOUT_MS, async (signal) => {
        for (let tries = 1; tries <= MAX_TRIES; tries++) {
          const made = await attempt(signal)
          if (made !== 'taken') return made
        }
        return null
      })
    } catch (error) {
      console.error(error instanceof DeadlineError ? 'Shopify discount: no answer in time' : 'Shopify discount: the request failed')
      return null
    }
  }
}

/** The live one: Shopify, with the old admin's environment variable names. */
export const createDiscountCode = makeCreateDiscountCode({ fetch: (...args) => fetch(...args), env: process.env, now: () => new Date() })

// Stripe codes

type Env = { [name: string]: string | undefined }

/**
 * Which kind of code a new subscriber gets (DISCOUNT_CODES, server only): `stripe` only when it is exactly that
 * word (trimmed); unset, empty or anything else is `shopify`, the code path as it always was.
 */
export function discountCodesKind(env: Env = process.env): 'shopify' | 'stripe' {
  return env.DISCOUNT_CODES?.trim() === 'stripe' ? 'stripe' : 'shopify'
}

/**
 * The form of the welcome email's link a code made now is mailed with (welcomeEmail.ts): the fragment for a Stripe
 * code, the query for a Shopify one. For the Emails tab's sample and its test send, so the owner reads what a
 * subscriber is sent; a real send goes by the code itself (handleSubscribe), not by this.
 */
export function welcomeLinkOf(env: Env = process.env): WelcomeLink {
  return discountCodesKind(env) === 'stripe' ? 'fragment' : 'query'
}

export type StripeCodeOptions = {
  /** Stripe's promotion codes, or null with no key (promotionCodes, src/payments/stripe.ts). */
  /** Only the making: the subscribe endpoint can never switch a code off. */
  codes: () => Pick<PromotionCodes, 'createPromotionCode'> | null
  /** The coupon every code is made under, or null when it is not set (welcomeCoupon). */
  coupon: () => string | null
  now: () => Date
  newCode?: () => string
}

/**
 * The welcome discount as a Stripe promotion code: one per subscriber under the one coupon (10% off, once), its
 * text `WELCOME10-` and six as the Shopify codes, valid 30 days from now. No limit on its uses is sent: Stripe
 * counts a use when Pay is pressed, paid or not, so admin switches the code off itself once an order paid with it
 * is recorded (src/store/paidFulfil.ts). It takes the subscriber
 * row's id and nothing else, so nothing of a person can reach Stripe: the id is the code's only metadata.
 * Resolves to the code and the promotion code's id (stored beside it: the paid webhook finds the code by it), or
 * null when none was made: no coupon set, no key, a refusal, Stripe not answering, an answer that is another
 * code, or no code within 15 seconds for all tries together. A 400 with no code and no param (the shape Stripe
 * answers a text already taken) is tried again with a new text, three tries in all; any other refusal is one try. Never throws. Logs short reasons only: never a code, an id or Stripe's message.
 */
export function makeCreateStripeCode({ codes, coupon, now, newCode = newWelcomeCode }: StripeCodeOptions) {
  return async function createStripeCode(subscriberId: string): Promise<{ code: string; promotionCodeId: string } | null> {
    const under = coupon()
    if (under === null) {
      console.warn('Stripe discount: no coupon is set')
      return null
    }
    const stripe = codes()
    if (!stripe) {
      console.warn('Stripe discount: not configured')
      return null
    }
    try {
      return await withDeadline(TOTAL_TIMEOUT_MS, async (signal) => {
        // The SDK takes no signal: a call under way when the deadline passes ends by its own timeout, and no try is begun after it
        for (let tries = 1; tries <= MAX_TRIES && !signal.aborted; tries++) {
          const code = newCode()
          const answer = await stripe.createPromotionCode({ code, coupon: under, expiresAt: new Date(now().getTime() + VALID_DAYS * DAY_MS), subscriberId })
          if (answer.kind === 'taken') {
            console.error(`Stripe discount: refused (the text may be taken: ${answer.why})`)
            continue
          }
          if (answer.kind === 'refused') {
            console.error(`Stripe discount: refused (${answer.why})`)
            return null
          }
          if (answer.code.toUpperCase() !== code) {
            console.error('Stripe discount: the code made does not match the code asked for')
            return null
          }
          return { code, promotionCodeId: answer.id }
        }
        return null
      })
    } catch (error) {
      console.error(error instanceof DeadlineError ? 'Stripe discount: no answer in time' : `Stripe discount: the request failed (${refusalOf(error)})`)
      return null
    }
  }
}

/** The live one: Stripe, with the key and the coupon read when a code is asked for. */
export const createStripeCode = makeCreateStripeCode({ codes: () => promotionCodes(), coupon: () => welcomeCoupon(), now: () => new Date() })

/**
 * The code makers the subscribe route hands to handleSubscribe, by DISCOUNT_CODES as it is at this request: the
 * Shopify maker alone (unset: the call is then exactly what it always was), or the Stripe maker beside it, which
 * handleSubscribe uses in its place.
 */
export function discountDeps(env: Env = process.env): Pick<SubscribeDeps, 'createDiscountCode' | 'createStripeCode'> {
  return discountCodesKind(env) === 'stripe' ? { createDiscountCode, createStripeCode } : { createDiscountCode }
}
