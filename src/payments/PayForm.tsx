'use client'

import type { Stripe } from '@stripe/stripe-js'
import { loadStripe } from '@stripe/stripe-js/pure'
import { useEffect, useRef, useState } from 'react'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import { PAY_LOADING, PAY_RETRY } from './payWords'

// Stripe's embedded Checkout on the customer's page (/pay/[token]): the order's payment form, in Stripe's frame,
// on the studio's own page. Card details go only to Stripe. The one file that imports Stripe's browser package
// (scripts/stripeImports.ts holds that, and that only the pay page imports this file). The form is mounted with
// Stripe.js itself (not Stripe's React package, whose provider leaves a refused form as an unhandled rejection).
// Stripe.js is loaded from js.stripe.com by `@stripe/stripe-js/pure`, only when the form mounts (never bundled,
// never on another page).
// Nothing here logs or shows the client secret.

/** What the checkout route answered: the secret to mount the form with, or the words to show instead. */
type Fetched = { clientSecret: string } | { problem: string }

/**
 * Asks the checkout route (POST `endpoint`) for the order's session: its client secret, or the route's words
 * (`{ problem }`, on a 200 or a 429). Anything else, a network failure included, is PAY_RETRY.
 */
export async function fetchClientSecret(endpoint: string): Promise<Fetched> {
  try {
    const response = await fetch(endpoint, { method: 'POST', cache: 'no-store', credentials: 'same-origin' })
    const body = (await response.json()) as { clientSecret?: unknown; problem?: unknown }
    if (response.ok && typeof body.clientSecret === 'string' && body.clientSecret !== '') return { clientSecret: body.clientSecret }
    if (typeof body.problem === 'string' && body.problem !== '') return { problem: body.problem }
  } catch {
    // Unreachable, or not JSON: the same words as a failure on the server's side
  }
  return { problem: PAY_RETRY }
}

// One ask in flight per endpoint: React mounts an effect twice in development, and two asks at once with no
// session stored would each make one (one keep loses and says try again). Both mounts share the one answer.
const asking = new Map<string, Promise<Fetched>>()
function askOnce(endpoint: string): Promise<Fetched> {
  let answer = asking.get(endpoint)
  if (!answer) {
    answer = fetchClientSecret(endpoint).finally(() => asking.delete(endpoint))
    asking.set(endpoint, answer)
  }
  return answer
}

// Stripe.js once per page for its key: loadStripe adds the one script tag and hands back the same Stripe. A load
// that failed is not kept, so the next mount (a reload) asks again.
const loaded = new Map<string, Promise<Stripe | null>>()
function stripeFor(publishableKey: string): Promise<Stripe | null> {
  let stripe = loaded.get(publishableKey)
  if (!stripe) {
    stripe = loadStripe(publishableKey)
    loaded.set(publishableKey, stripe)
  }
  return stripe
}

// One Embedded Checkout object on a page at a time: Stripe.js refuses a second while one lives ("You cannot have
// multiple Embedded Checkout objects.", seen against the sandbox, where React's strict mode ran the effect below
// twice 1 ms apart and the page said try again on every load). So the forms take turns: `turn` settles once the
// form asked for last is no longer there (destroyed, never made, or failed), and the next waits for it.
let turn: Promise<void> = Promise.resolve()

/**
 * How long a form may take to be on the page from when it was asked for: its turn coming, Stripe.js loading, and
 * Stripe.js making it. Past that the area says try again in place of staying blank, and the form is given up.
 * Long, because a form given up is destroyed even if it comes a moment later: a slow connection must fit inside.
 */
export const FORM_WAIT_MS = 30_000

/**
 * Stripe's embedded form, made with the client secret and mounted into this element (Stripe.js's
 * createEmbeddedCheckoutPage, mount; destroyed when the page goes). It is made only after the form before it on
 * this page is gone (`turn`). One whose page went, or whose client secret changed, before its turn is never made;
 * one that went while it was being made is destroyed as soon as Stripe.js hands it over, and only then is the
 * next made. Any failure on the way (js.stripe.com blocked, Stripe.js loading as nothing, Stripe refusing the
 * form or its mount) is caught: the page's own try-again words in place of a blank area, nothing left half-made,
 * and the failed load forgotten so a reload tries again.
 *
 * A form not mounted within FORM_WAIT_MS is given up, with the same words: it is treated from then on as one
 * whose page went (never made if Stripe.js was not yet asked for it, destroyed as it is handed over otherwise).
 * Its turn is passed on at once only where nothing of its can ever be made (its turn had come and Stripe.js was
 * still loading). While Stripe.js may still hand its form over, the turn is kept: making another beside it is
 * what Stripe.js refuses, so a later form on the same document then says try again after its own wait, and a
 * reload (which the words ask for) starts clean.
 */
function StripeForm({ publishableKey, clientSecret }: { publishableKey: string; clientSecret: string }) {
  const into = useRef<HTMLDivElement>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let live = true
    let made: { destroy(): void } | null = null
    let mounted = false
    // Where it has got to: its turn come, and Stripe.js asked for the form
    let reached = false
    let asked = false
    let pass = () => {}
    const before = turn
    turn = new Promise<void>((resolve) => (pass = resolve))
    /** The form destroyed, if it was made, and the turn passed on. Safe twice. */
    const end = () => {
      const form = made
      made = null
      try {
        form?.destroy()
      } catch {
        // Stripe.js could not take it down: there is nothing more to do with it
      }
      pass()
    }
    const late = setTimeout(() => {
      // Not on the page in time: given up, as if its page had gone, and the words in place of the blank area
      live = false
      setFailed(true)
      if (reached && !asked) {
        // Stripe.js itself is what has not come: forgotten, so the next form asks for it anew, and the turn
        // passed on, since nothing of this form's can ever be made now
        loaded.delete(publishableKey)
        end()
      }
    }, FORM_WAIT_MS)
    void before
      .then(async () => {
        reached = true
        if (!live) return
        const stripe = await stripeFor(publishableKey)
        if (!stripe) throw new Error('Stripe.js did not load.')
        if (!live) return
        asked = true
        const form = await stripe.createEmbeddedCheckoutPage({ clientSecret })
        made = form
        if (!live || !into.current) return
        form.mount(into.current)
        mounted = true
        clearTimeout(late)
      })
      .catch(() => {
        clearTimeout(late)
        loaded.delete(publishableKey)
        if (live) setFailed(true)
      })
      .finally(() => {
        // Only a form mounted on a page still there stays: the cleanup ends it. Anything else ends here
        if (!live || !mounted) end()
      })
    return () => {
      live = false
      clearTimeout(late)
      // A mounted form goes now. One still being made is ended when Stripe.js hands it over (above)
      if (made) end()
    }
  }, [publishableKey, clientSecret])

  if (failed) return <Notice tone="neutral">{PAY_RETRY}</Notice>
  return <div data-pay-form="stripe" ref={into} className="w-full" />
}

/**
 * The payment form, mounted by itself as the page loads: a quiet line while the client secret is fetched, then
 * Stripe's form, or the route's words when there is no form (paid meanwhile, a payment being confirmed, too many
 * tries, try again), or the try-again words when Stripe's form cannot be shown. `standIn` (the browser tests only,
 * embeddedStandIn in stripe.ts): a plain stand-in in place of Stripe's frame, saying a client secret was fetched
 * (never the secret), and Stripe.js is never loaded.
 */
export default function PayForm({ endpoint, publishableKey, standIn }: { endpoint: string; publishableKey: string | null; standIn: boolean }) {
  const [fetched, setFetched] = useState<Fetched | null>(null)

  useEffect(() => {
    let live = true
    void askOnce(endpoint).then((answer) => {
      if (live) setFetched(answer)
    })
    return () => {
      live = false
    }
  }, [endpoint])

  if (fetched === null) {
    return (
      <div className="flex min-h-40 items-center justify-center" aria-busy="true">
        <Text size="sm" tone="muted">
          {PAY_LOADING}
        </Text>
      </div>
    )
  }
  if ('problem' in fetched) return <Notice tone="neutral">{fetched.problem}</Notice>
  if (standIn) {
    return (
      <div data-pay-form="stand-in" className="flex min-h-40 items-center justify-center">
        <Text size="sm" tone="muted">
          Payment form stand-in. A client secret was fetched.
        </Text>
      </div>
    )
  }
  if (!publishableKey) return <Notice tone="neutral">{PAY_RETRY}</Notice>
  return <StripeForm publishableKey={publishableKey} clientSecret={fetched.clientSecret} />
}
