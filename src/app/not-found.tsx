import type { Metadata } from 'next'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import PageHeader from '@/kit/PageHeader'
import Text from '@/kit/Text'

export const metadata: Metadata = { title: 'Page not found · Squarage Admin' }

/** Any address the admin does not have. */
export default function NotFound() {
  return (
    <main className="flex min-h-screen items-center justify-center p-8">
      <div className="flex w-full max-w-sm flex-col">
        <Card>
          <PageHeader title="Page not found">
            <Text tone="muted">There is nothing at this address.</Text>
          </PageHeader>
          <div className="flex">
            <Button variant="primary" href="/">
              Home
            </Button>
          </div>
        </Card>
      </div>
    </main>
  )
}
