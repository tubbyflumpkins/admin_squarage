import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import { todayInStudio } from '@/kit/days'
import PageHeader from '@/kit/PageHeader'
import SectionLabel from '@/kit/SectionLabel'
import { countUnmatchedPayments, webhookHealth } from '@/payments/queries'
import { payLinkBaseInvalid } from '@/payments/site'
import StripeCard from '@/payments/StripeCard'
import { paymentsMode, publishableKeyProblem, taxPickupLocation, taxReadiness } from '@/payments/stripe'
import HandlingCard from '@/settings/HandlingCard'
import LeadTimeCard from '@/settings/LeadTimeCard'
import LocalDeliveryCard from '@/settings/LocalDeliveryCard'
import { getBuildOwnerId, getLeadTimeDays, getShippingSettings, getStripeSettings, listUsers } from '@/settings/queries'
import ShipFromCard from '@/settings/ShipFromCard'
import UsersCard from '@/settings/UsersCard'
import { zipDistanceMiles } from '@/shipping/zipDistance'

// The function limit, in seconds, for this page and its server actions (an action takes its page segment's limit):
// the Stripe card reads Stripe Tax (3 s, no retry) and the tax switch's save checks it again (src/payments/stripe.ts).
export const maxDuration = 30

export const metadata: Metadata = { title: 'Settings · Squarage Admin' }

export default async function SettingsPage() {
  const me = await requireSection('settings')
  // Stripe Tax's readiness is read here alone (two calls to Stripe, 10 seconds at most each), never on Orders or the pay page
  const [users, leadTimeDays, buildOwnerId, stripe, unmatched, health, tax, shipping] = await Promise.all([
    listUsers(),
    getLeadTimeDays(),
    getBuildOwnerId(),
    getStripeSettings(),
    countUnmatchedPayments(),
    webhookHealth(),
    taxReadiness(),
    getShippingSettings(),
  ])
  // Whether the signing secret is set, and nothing else of it
  const secretSet = (process.env.STRIPE_WEBHOOK_SECRET?.trim() ?? '') !== ''
  // Local delivery is measured between ZIP centres of a table of California ZIPs: a ship-from ZIP not in it cannot be worked from
  const { shipFrom } = shipping
  const forDelivery = shipFrom === null ? null : { state: shipFrom.state, zip: shipFrom.zip, zipKnown: zipDistanceMiles(shipFrom.zip, shipFrom.zip) !== 'unknown' }
  return (
    <>
      <PageHeader title="Settings" />
      <div className="grid grid-cols-3 items-start gap-6">
        <div className="col-span-2">
          <UsersCard users={users} me={me.id} />
        </div>
        <div className="flex flex-col gap-6">
          <LeadTimeCard days={leadTimeDays} buildOwnerId={buildOwnerId} people={users.map(({ id, name }) => ({ id, name }))} />
          <StripeCard
            mode={paymentsMode()}
            tax={stripe.tax}
            pickupLocationSet={taxPickupLocation() !== null}
            unmatched={unmatched}
            webhook={{ secretSet, ...health }}
            today={todayInStudio()}
            taxReadiness={tax}
            publishableKey={publishableKeyProblem()}
            payLinkBaseInvalid={payLinkBaseInvalid()}
          />
        </div>
      </div>
      <div className="mt-12 flex flex-col gap-6">
        <SectionLabel>Shipping</SectionLabel>
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-3">
          <div className="lg:col-span-2">
            <ShipFromCard shipFrom={shipFrom} />
          </div>
          <div className="flex flex-col gap-6">
            <LocalDeliveryCard localDelivery={shipping.localDelivery} shipFrom={forDelivery} />
            <HandlingCard handling={shipping.handling} />
          </div>
        </div>
      </div>
    </>
  )
}
