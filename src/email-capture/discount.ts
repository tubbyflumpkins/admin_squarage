import 'server-only'
import { randomInt } from 'node:crypto'
import { DeadlineError, withDeadline } from './deadline'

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
