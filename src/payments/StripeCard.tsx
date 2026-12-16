'use client'

import { useState } from 'react'
import Card from '@/kit/Card'
import { dayOfInstant, formatDay, formatTime, timeOfInstant, type Day } from '@/kit/days'
import Divider from '@/kit/Divider'
import Notice from '@/kit/Notice'
import Pill from '@/kit/Pill'
import Text from '@/kit/Text'
import { useToast } from '@/kit/Toast'
import Toggle from '@/kit/Toggle'
import type { ActionResult } from '@/lib/result'
import { useAction } from '@/lib/useAction'
import { saveStripeTax } from '@/settings/actions'
import type { PaymentsMode, PublishableKeyProblem, TaxReadiness } from './stripe'

const STATES = {
  off: { label: 'Not connected', tone: 'neutral' },
  test: { label: 'Test mode', tone: 'orange' },
  live: { label: 'Live', tone: 'green' },
  invalid: { label: 'Not connected', tone: 'red' },
} as const

/** One switch, saved as it is flipped. A refusal puts it back and says why. */
function Switch({
  label,
  hint,
  stored,
  save,
  said,
}: {
  label: string
  hint: string
  stored: boolean
  save: (input: unknown) => Promise<ActionResult>
  said: (on: boolean) => string
}) {
  const toast = useToast()
  const [on, setOn] = useState(stored)
  const action = useAction(save)

  // The stored value changed under the card (saved here, or in another tab): the switch follows
  const [seen, setSeen] = useState(stored)
  if (stored !== seen) {
    setSeen(stored)
    setOn(stored)
  }

  async function flip(next: boolean) {
    setOn(next)
    if (await action.run({ on: next })) toast.show(said(next))
    else setOn(stored)
  }

  return (
    <div className="flex flex-col gap-2">
      <Toggle label={label} checked={on} onChange={(next) => void flip(next)} disabled={action.busy} />
      <Text size="sm" tone="muted">
        {hint}
      </Text>
      {action.message && <Notice tone="danger">{action.message}</Notice>}
    </div>
  )
}

/** Whether Stripe's messages reach admin (webhookHealth): the last one's moment, and how many came in the wrong mode. */
export type WebhookHealth = { secretSet: boolean; lastAt: Date | null; wrongMode: number }

/** What the card says under the tax switch for each answer of taxReadiness; nothing when Stripe Tax is ready. */
const TAX_LINES: Record<TaxReadiness, string | null> = {
  ready: null,
  not_set_up: 'Stripe Tax is not set up yet. Add your business address in Stripe.',
  no_registration: 'Stripe has no tax registration. No tax would be charged.',
  unknown: 'Could not check Stripe Tax.',
}

/**
 * Payments on Settings: whether Stripe is connected (no key, a test key, a live key, or a key that is not one), the tax switch a new
 * Checkout Session reads, a line saying payment methods are Stripe's, and how many Stripe payments matched no order (the line is not drawn at 0). With a key
 * set, whether Stripe's messages can reach admin: a missing signing secret in red, when the last message came,
 * and how many came from the wrong mode (not drawn at 0), and under the tax switch whether Stripe Tax is ready
 * (`taxReadiness`, read by the Settings page alone; null with no key: nothing said). With a test or live key, a
 * publishable key missing or of the other mode in red (the customer's page is closed until it is right). The secret itself is never shown.
 */
export default function StripeCard({
  mode,
  tax,
  pickupLocationSet,
  unmatched,
  webhook,
  today,
  taxReadiness = null,
  publishableKey = null,
  payLinkBaseInvalid = false,
}: {
  mode: PaymentsMode
  tax: boolean
  /** STRIPE_TAX_PICKUP_LOCATION is set (taxPickupLocation): a pickup is taxed at the studio. */
  pickupLocationSet: boolean
  unmatched: number
  webhook: WebhookHealth
  today: Day
  taxReadiness?: TaxReadiness | null
  /** What is wrong with NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY beside the secret key (publishableKeyProblem), or null. */
  publishableKey?: PublishableKeyProblem | null
  /** PAY_LINK_BASE is set but not an origin (payLinkBaseInvalid): links use this site's own address. */
  payLinkBaseInvalid?: boolean
}) {
  const state = STATES[mode]
  const keySet = mode !== 'off'
  const taxLine = taxReadiness === null ? null : TAX_LINES[taxReadiness]
  return (
    <Card title="Payments">
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          <Text>Stripe</Text>
          <Pill tone={state.tone}>{state.label}</Pill>
        </div>
        {mode === 'invalid' && (
          <Text size="sm" tone="danger">
            The Stripe key does not look right.
          </Text>
        )}
        {(mode === 'test' || mode === 'live') && publishableKey !== null && (
          <Text size="sm" tone="danger">
            {publishableKey === 'missing' ? 'The publishable key is missing.' : 'The publishable key does not match the secret key.'}
          </Text>
        )}
        {payLinkBaseInvalid && (
          <Text size="sm" tone="danger">
            The pay link address is not valid. Links use this site&apos;s address.
          </Text>
        )}
        {keySet && !webhook.secretSet && (
          <Text size="sm" tone="danger">
            Stripe cannot tell admin about payments yet. The signing secret is missing.
          </Text>
        )}
        {keySet && (
          <Text size="sm" tone="muted">
            {webhook.lastAt
              ? `Last message from Stripe: ${formatDay(dayOfInstant(webhook.lastAt), today)}, ${formatTime(timeOfInstant(webhook.lastAt))}`
              : 'No message from Stripe yet.'}
          </Text>
        )}
        {webhook.wrongMode > 0 && (
          <Text size="sm" tone="danger">
            {webhook.wrongMode === 1 ? '1 message came from the wrong mode.' : `${webhook.wrongMode} messages came from the wrong mode.`}
          </Text>
        )}
        {unmatched > 0 && (
          <Text size="sm" tone="danger">
            {unmatched === 1 ? '1 Stripe payment matched no order. Find it in Stripe.' : `${unmatched} Stripe payments matched no order. Find them in Stripe.`}
          </Text>
        )}
        <Divider />
        <Switch
          label="Stripe works out sales tax"
          hint="Off: the tax typed on the order is charged. On: Stripe works it out from the address."
          stored={tax}
          save={saveStripeTax}
          said={(on) => (on ? 'Stripe works out the tax.' : 'The typed tax is charged.')}
        />
        {taxLine && (
          <Text size="sm" tone={taxReadiness === 'unknown' ? 'muted' : 'danger'}>
            {taxLine}
          </Text>
        )}
        {(tax || taxReadiness === 'ready') && !pickupLocationSet && (
          <Text size="sm" tone="danger">
            No pickup location is set. A pickup is taxed by the customer&apos;s own address.
          </Text>
        )}
        <Text size="sm" tone="muted">
          Payment methods are switched on and off in Stripe.
        </Text>
      </div>
    </Card>
  )
}
