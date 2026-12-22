import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import Card from '@/kit/Card'
import PageHeader from '@/kit/PageHeader'
import Text from '@/kit/Text'
import PasswordForm from '@/settings/PasswordForm'

// The function limit, in seconds. Nothing here calls out: the password form's module (src/settings/actions.ts) also
// holds the Stripe settings' actions, so the page is bounded like Settings (src/store/functionLimits.test.ts).
export const maxDuration = 30

export const metadata: Metadata = { title: 'Account · Squarage Admin' }

/** Everyone's own account: who they are, and their password. */
export default async function AccountPage() {
  const me = await requireSection('account')
  return (
    <>
      <PageHeader title="Account" />
      <div className="flex max-w-md flex-col gap-6">
        <Card>
          <Text weight="medium">{me.name}</Text>
          <Text size="sm" tone="muted">
            {me.email}
          </Text>
        </Card>
        <Card title="Change password">
          <PasswordForm />
        </Card>
      </div>
    </>
  )
}
