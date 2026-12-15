'use client'

import Text from '@/kit/Text'
import { PAY_FAILED, PayFrame } from '@/payments/PayPage'

/** What a payment link shows when the order could not be read: calm words, never the error. */
export default function PayLinkError() {
  return (
    <PayFrame title="Payment link">
      <Text>{PAY_FAILED}</Text>
    </PayFrame>
  )
}
