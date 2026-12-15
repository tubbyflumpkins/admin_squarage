'use client'

import { useState } from 'react'
import Card from '@/kit/Card'
import Divider from '@/kit/Divider'
import Notice from '@/kit/Notice'
import Pill from '@/kit/Pill'
import Text from '@/kit/Text'
import { useToast } from '@/kit/Toast'
import Toggle from '@/kit/Toggle'
import type { ActionResult } from '@/lib/result'
import { useAction } from '@/lib/useAction'
import { savePayByBank, saveStripeTax } from '@/settings/actions'
import type { PaymentsMode } from './stripe'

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

/**
 * Payments on Settings: whether Stripe is connected (no key, a test key, a live key, or a key that is not one), the two switches a new
 * Checkout Session reads, and how many Stripe payments matched no order (the line is not drawn at 0).
 */
export default function StripeCard({ mode, tax, bank, unmatched }: { mode: PaymentsMode; tax: boolean; bank: boolean; unmatched: number }) {
  const state = STATES[mode]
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
        <Switch
          label="Customers may pay by bank"
          hint="A bank payment costs 0.8%, at most $5. It takes about four business days to clear."
          stored={bank}
          save={savePayByBank}
          said={(on) => (on ? 'Customers may pay by card or bank.' : 'Customers pay by card only.')}
        />
      </div>
    </Card>
  )
}
