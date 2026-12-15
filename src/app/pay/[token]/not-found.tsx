import type { Metadata } from 'next'
import PayPage from '@/payments/PayPage'

export const metadata: Metadata = { title: 'Squarage', referrer: 'no-referrer', robots: { index: false, follow: false } }

/** A payment link that is not active, for whatever reason: the calm words, answered 404. */
export default function PayLinkNotFound() {
  return <PayPage view={{ state: 'closed' }} note={null} action="" />
}
