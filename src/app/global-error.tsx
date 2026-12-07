'use client'

import './globals.css'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import PageHeader from '@/kit/PageHeader'
import Text from '@/kit/Text'

/**
 * What shows when the root layout itself fails. It replaces that layout, so it has its own html and body.
 * Never the error's message: it can carry server details.
 */
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body>
        <main className="flex min-h-screen items-center justify-center p-8">
          <div className="flex w-full max-w-sm flex-col">
            <Card>
              <PageHeader title="Something went wrong">
                <Text tone="muted">The admin could not load. Try again.</Text>
              </PageHeader>
              <div className="flex">
                <Button variant="primary" onClick={reset}>
                  Try again
                </Button>
              </div>
            </Card>
          </div>
        </main>
      </body>
    </html>
  )
}
