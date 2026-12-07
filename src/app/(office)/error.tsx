'use client'

import Button from '@/kit/Button'
import Card from '@/kit/Card'
import EmptyState from '@/kit/EmptyState'
import PageHeader from '@/kit/PageHeader'

/**
 * What an office page shows when it fails. Never the error's message: it can carry server details.
 * The page's one h1 is the header, so the empty state under it carries the plain line and the button.
 */
export default function OfficeError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <>
      <PageHeader title="Something went wrong" />
      <Card>
        <EmptyState
          title="This page could not load."
          hint="Try again. If it keeps happening, tell Dylan."
          action={
            <Button variant="primary" onClick={reset}>
              Try again
            </Button>
          }
        />
      </Card>
    </>
  )
}
