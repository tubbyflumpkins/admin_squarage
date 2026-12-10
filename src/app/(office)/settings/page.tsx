import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import PageHeader from '@/kit/PageHeader'
import LeadTimeCard from '@/settings/LeadTimeCard'
import { getBuildOwnerId, getLeadTimeDays, listUsers } from '@/settings/queries'
import UsersCard from '@/settings/UsersCard'

export const metadata: Metadata = { title: 'Settings · Squarage Admin' }

export default async function SettingsPage() {
  const me = await requireSection('settings')
  const [users, leadTimeDays, buildOwnerId] = await Promise.all([listUsers(), getLeadTimeDays(), getBuildOwnerId()])
  return (
    <>
      <PageHeader title="Settings" />
      <div className="grid grid-cols-3 items-start gap-6">
        <div className="col-span-2">
          <UsersCard users={users} me={me.id} />
        </div>
        <LeadTimeCard days={leadTimeDays} buildOwnerId={buildOwnerId} people={users.map(({ id, name }) => ({ id, name }))} />
      </div>
    </>
  )
}
