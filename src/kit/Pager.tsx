import Button from './Button'
import Text from './Text'

/**
 * Newer and Older links for a long list that is read a page at a time (the page is in the address, so the server
 * reads it). `page` counts from 1. Nothing when everything fits on one page. `hrefFor(page)` is the address of that page.
 */
export default function Pager({ label, page, pages, hrefFor }: { label: string; page: number; pages: number; hrefFor: (page: number) => string }) {
  if (pages <= 1) return null
  return (
    <nav aria-label={label} className="flex items-center justify-between gap-3 pt-3">
      <Text size="sm" tone="muted">
        Page {page} of {pages}
      </Text>
      <div className="flex gap-2">
        <Button size="sm" href={page > 1 ? hrefFor(page - 1) : undefined} disabled={page <= 1}>
          Newer
        </Button>
        <Button size="sm" href={page < pages ? hrefFor(page + 1) : undefined} disabled={page >= pages}>
          Older
        </Button>
      </div>
    </nav>
  )
}
