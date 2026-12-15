import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import { todayInStudio } from '@/kit/days'
import PageHeader from '@/kit/PageHeader'
import { countUnmatchedPayments, webhookHealth } from '@/payments/queries'
import StripeCard from '@/payments/StripeCard'
import { paymentsMode } from '@/payments/stripe'
import LeadTimeCard from '@/settings/LeadTimeCard'
import { getBuildOwnerId, getLeadTimeDays, getStripeSettings, listUsers } from '@/settings/queries'
import UsersCard from '@/settings/UsersCard'

export const metadata: Metadata = { title: 'Settings · Squarage Admin' }

export default async function SettingsPage() {
  const me = await requireSection('settings')
  const [users, leadTimeDays, buildOwnerId, stripe, unmatched, health] = await Promise.all([
    listUsers(),
    getLeadTimeDays(),
    getBuildOwnerId(),
    getStripeSettings(),
    countUnmatchedPayments(),
    webhookHealth(),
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
            bank={stripe.bank}
            unmatched={unmatched}
            webhook={{ secretSet, ...health }}
            today={todayInStudio()}
          />
        </div>
      </div>
    </>
  )
}
