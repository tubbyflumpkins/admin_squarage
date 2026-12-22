'use client'

import ReadyDialog from './ReadyDialog'
import ShippedDialog, { type StepOrder } from './ShippedDialog'

/** A step that asks something first (asksFirst, steps.ts), and the order it is asked of. */
export type StepAsk = { order: StepOrder; step: 'shipped' | 'ready_for_pickup' }

/** The question a step asks before it is set, on the list and on the order's page: the tracking for Shipped, the email for Ready for pickup. */
export default function StepDialogs({ asking, onClose }: { asking: StepAsk | null; onClose: () => void }) {
  return (
    <>
      <ShippedDialog order={asking?.step === 'shipped' ? asking.order : null} onClose={onClose} />
      <ReadyDialog order={asking?.step === 'ready_for_pickup' ? asking.order : null} onClose={onClose} />
    </>
  )
}
