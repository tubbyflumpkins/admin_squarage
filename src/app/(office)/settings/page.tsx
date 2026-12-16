import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import { todayInStudio } from '@/kit/days'
import PageHeader from '@/kit/PageHeader'
import { countUnmatchedPayments, webhookHealth } from '@/payments/queries'
import { payLinkBaseInvalid } from '@/payments/site'
import StripeCard from '@/payments/StripeCard'
import { paymentsMode, publishableKeyProblem, taxPickupLocation, taxReadiness } from '@/payments/stripe'
import LeadTimeCard from '@/settings/LeadTimeCard'
import { getBuildOwnerId, getLeadTimeDays, getStripeSettings, listUsers } from '@/settings/queries'
import UsersCard from '@/settings/UsersCard'

export const metadata: Metadata = { title: 'Settings · Squarage Admin' }

export default async function SettingsPage() {
  const me = await requireSection('settings')
  // Stripe Tax's readiness is read here alone (two calls to Stripe, 10 seconds at most each), never on Orders or the pay page
  const [users, leadTimeDays, buildOwnerId, stripe, unmatched, health, tax] = await Promise.all([
    listUsers(),
    getLeadTimeDays(),
    getBuildOwnerId(),
    getStripeSettings(),
    countUnmatchedPayments(),
    webhookHealth(),
    taxReadiness(),
  ])
  // Whether the signing secret is set, and nothing else of it
  const secretSet = (process.env.STRIPE_WEBHOOK_SECRET?.trim() ?? '') !== ''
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
    </>
  )
}
