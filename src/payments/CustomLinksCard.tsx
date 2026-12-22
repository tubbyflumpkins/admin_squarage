'use client'

import { useState } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import { formatDay, type Day } from '@/kit/days'
import List from '@/kit/List'
import { formatMoney } from '@/kit/money'
import Pill from '@/kit/Pill'
import Text from '@/kit/Text'
import TextLink from '@/kit/TextLink'
import { useToast } from '@/kit/Toast'
import { callAction } from '@/lib/useAction'
import { orderNumber } from '@/orders/order'
import { addLinkToOrders } from './actions'
import { LINKS_SHOWN, optionTitle, type CustomLink, type LinkOption, type LinkState } from './links'

const STATE_LABELS: Record<LinkState, string> = { paid: 'Paid', open: 'Open', revoked: 'Revoked' }
const STATE_TONES: Record<LinkState, 'green' | 'blue' | 'neutral'> = { paid: 'green', open: 'blue', revoked: 'neutral' }

/** The options a row speaks of: the paid ones on a paid link, the open ones on an open link, else all. */
function shown(link: CustomLink): LinkOption[] {
  const matching = link.options.filter((option) => option.state === link.state)
  return matching.length > 0 ? matching : link.options
}

/** "Custom console, Walnut", or "3 options". */
function whatOf(link: CustomLink): string {
  const options = shown(link)
  return options.length === 1 ? optionTitle(options[0].variant, options[0].finish) : `${options.length} options`
}

/** "$5,500", or "$5,500 to $6,921" across several options; nothing when no price can be read. */
function priceOf(link: CustomLink): string {
  const prices = shown(link)
    .map((option) => option.priceCents)
    .filter((cents): cents is number => cents !== null)
  if (prices.length === 0) return ''
  const low = Math.min(...prices)
  const high = Math.max(...prices)
  const money = (cents: number) => formatMoney(cents, { cents: 'auto' })
  return low === high ? money(low) : `${money(low)} to ${money(high)}`
}

/**
 * Labs' customer links on the Orders page: one row per link, newest first, the newest five until Show all.
 * A paid link with no order has Add to orders (secondary: the page's primary is New order); one that has an
 * order links to it. Open labs goes to labs' orders page, shown only when LABS_URL names labs (`labsAddress`).
 * `links` null: they could not be read, and the card says so (the rest of the Orders page stands).
 */
export default function CustomLinksCard({ links, labsAddress, today }: { links: readonly CustomLink[] | null; labsAddress: string | null; today: Day }) {
  const toast = useToast()
  const [showAll, setShowAll] = useState(false)
  const [adding, setAdding] = useState<string | null>(null)

  async function add(link: CustomLink) {
    if (adding) return
    setAdding(link.token)
    const result = await callAction(addLinkToOrders, { token: link.token })
    setAdding(null)
    if (result.ok) toast.show(result.data.already ? `Already order ${orderNumber(result.data.number)}.` : `Added as order ${orderNumber(result.data.number)}.`)
    else toast.show(result.message, 'danger')
  }

  const action = labsAddress ? (
    <Text as="span" size="sm">
      <TextLink href={labsAddress} tone="default" external>
        Open labs
      </TextLink>
    </Text>
  ) : undefined
  if (links === null) {
    return (
      <Card title="Customer links" action={action}>
        <Text size="sm" tone="danger">
          Labs&apos; links could not be read.
        </Text>
      </Card>
    )
  }

  const rows = showAll ? links : links.slice(0, LINKS_SHOWN)
  const more = links.length - LINKS_SHOWN
  // A paid link sold before this card (carried over from the old tracker, or typed in) has no token on its
  // order, so the card cannot tell it is one: a person checks before adding it again
  const offersAdd = links.some((link) => link.state === 'paid' && link.order === null)
  return (
    <Card
      title="Customer links"
      action={action}
    >
      {offersAdd && (
        <div className="mb-2">
          <Text size="sm" tone="muted">
            Check it is not already an order.
          </Text>
        </div>
      )}
      <List
        dense
        columns={[
          { key: 'customer', width: '1fr', render: (link) => link.customerName },
          { key: 'what', width: '1fr', render: (link) => <Text as="span" size="sm" tone="muted">{whatOf(link)}</Text> },
          { key: 'price', align: 'right', render: (link) => <Text as="span" size="sm" numeric>{priceOf(link)}</Text> },
          { key: 'state', render: (link) => <Pill tone={STATE_TONES[link.state]}>{STATE_LABELS[link.state]}</Pill> },
          {
            key: 'day',
            align: 'right',
            render: (link) => (
              <Text as="span" size="sm" tone="muted">
                {formatDay(link.createdDay, today)}
              </Text>
            ),
          },
        ]}
        rows={rows}
        rowKey={(link) => link.token}
        trailing={(link) => {
          if (link.order) {
            return (
              <Text as="span" size="sm">
                <TextLink href={`/orders/${link.order.id}`} tone="default">
                  Order {orderNumber(link.order.number)}
                </TextLink>
              </Text>
            )
          }
          if (link.state !== 'paid') return null
          return (
            <Button size="sm" busy={adding === link.token} disabled={adding !== null && adding !== link.token} onClick={() => void add(link)}>
              Add to orders
            </Button>
          )
        }}
        empty={{ title: 'No customer links yet.', hint: 'Links shared from labs show here.' }}
        footer={
          more > 0 ? (
            <Button size="sm" onClick={() => setShowAll(!showAll)}>
              {showAll ? 'Show fewer' : `Show all ${links.length}`}
            </Button>
          ) : undefined
        }
      />
    </Card>
  )
}
