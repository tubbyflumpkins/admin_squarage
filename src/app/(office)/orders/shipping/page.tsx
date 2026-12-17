import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import Button from '@/kit/Button'
import PageHeader from '@/kit/PageHeader'
import ShippingBoard from '@/shipping/ShippingBoard'
import { readShippingBoard } from '@/shipping/shipQueries'

export const metadata: Metadata = { title: 'Shipping · Squarage Admin' }

/** What is waiting to ship, what is on its way, and what was delivered lately. The Orders section's, under Orders: no section of its own in the bar. */
export default async function ShippingPage() {
  await requireSection('orders')
  const board = await readShippingBoard()
  return (
    <>
      <PageHeader title="Shipping" actions={<Button href="/orders">Orders</Button>} />
      <ShippingBoard board={board} />
    </>
  )
}
