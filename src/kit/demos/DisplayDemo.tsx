import type { ReactNode } from 'react'
import Button from '../Button'
import Card from '../Card'
import EmptyState from '../EmptyState'
import Logo from '../Logo'
import PersonChip from '../PersonChip'
import Pill from '../Pill'
import SectionLabel from '../SectionLabel'
import Stat from '../Stat'
import Text from '../Text'
import TextLink from '../TextLink'

function Part({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4">
      <SectionLabel>{name}</SectionLabel>
      {children}
    </section>
  )
}

function Row({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-3">{children}</div>
}

/**
 * The display parts, each in every variant: the first half of the /kit page.
 * No PageHeader here: the /kit page's own header is its example, and a page has one h1.
 */
export default function DisplayDemo() {
  return (
    <div className="flex flex-col gap-12">
      <Part name="Logo">
        <Card>
          <div className="flex flex-col gap-3">
            <Logo instanceId="kit" />
            <Text size="sm" tone="muted">Labs&apos; logo. It rolls in once a page load, then &quot;Admin&quot; fades in. With reduced motion it shows at once.</Text>
          </div>
        </Card>
      </Part>

      <Part name="Text">
        <Card>
          <div className="flex flex-col gap-2">
            <Text size="sm">Small, 13px. Notes and table cells.</Text>
            <Text>Medium, 15px. The body size.</Text>
            <Text size="lg">Large, 17px. A card&apos;s lead line.</Text>
            <Row>
              <Text as="span" tone="default">Default</Text>
              <Text as="span" tone="muted">Muted</Text>
              <Text as="span" tone="danger">Danger</Text>
              <Text as="span" tone="green">Green</Text>
            </Row>
            <Row>
              <Text as="span" weight="regular">Regular</Text>
              <Text as="span" weight="medium">Medium</Text>
              <Text as="span" weight="bold">Bold</Text>
            </Row>
          </div>
        </Card>
      </Part>

      <Part name="Text link">
        <Card>
          <div className="flex flex-col gap-2">
            <Text size="sm">
              <TextLink href="/kit">Done (14)</TextLink>
            </Text>
            <Text>
              A plain link inside a sentence: <TextLink href="/kit" tone="default">the order</TextLink>.
            </Text>
            <Row>
              <Text as="span" numeric>$1,280.00</Text>
              <Text as="span" tone="muted">Numeric text: figures in even columns.</Text>
            </Row>
          </div>
        </Card>
      </Part>

      <Part name="Button">
        <Card>
          <div className="flex flex-col gap-4">
            <Row>
              <Button variant="primary">Save</Button>
              <Button variant="secondary">Cancel</Button>
              <Button variant="danger">Delete</Button>
            </Row>
            <Row>
              <Button variant="primary" disabled>Save</Button>
              <Button variant="secondary" disabled>Cancel</Button>
              <Button variant="danger" disabled>Delete</Button>
            </Row>
            <Row>
              <Button variant="primary" href="/kit">Open as a link</Button>
              <Button variant="secondary" href="/kit">Secondary link</Button>
              <Button variant="danger" href="/kit">Danger link</Button>
              <Button variant="primary" href="/kit" disabled>Disabled link</Button>
            </Row>
          </div>
        </Card>
      </Part>

      <Part name="Card">
        <div className="grid grid-cols-3 gap-4">
          <Card title="To-do" href="/kit" action={<Button variant="secondary">Add</Button>}>
            <Text size="sm" tone="muted">A title that links to the full page, and an action.</Text>
          </Card>
          <Card title="Notes">
            <Text size="sm" tone="muted">A plain title.</Text>
          </Card>
          <Card>
            <Text size="sm" tone="muted">No title at all.</Text>
          </Card>
        </div>
      </Part>

      <Part name="Pill">
        <Card>
          <Row>
            <Pill>Draft</Pill>
            <Pill tone="green">Paid</Pill>
            <Pill tone="orange">Waiting</Pill>
            <Pill tone="red">Overdue</Pill>
            <Pill tone="blue">Shipped</Pill>
          </Row>
        </Card>
      </Part>

      <Part name="Person">
        <Card>
          <Row>
            <PersonChip name="Thomas Reed" />
            <PersonChip name="Mateo" />
            <PersonChip name={null} />
          </Row>
        </Card>
      </Part>

      <Part name="Stat">
        <div className="grid grid-cols-3 gap-4">
          <Card>
            <Stat label="Sales this month" value="$12,480" note="8 orders" />
          </Card>
          <Card>
            <Stat label="Open quotes" value="5" />
          </Card>
          <Card>
            <Stat label="Waiting on payment" value="$2,150" note="Oldest is 12 days" />
          </Card>
        </div>
      </Part>

      <Part name="Empty state">
        <div className="grid grid-cols-2 gap-4">
          <Card title="Orders">
            <EmptyState title="No orders yet" hint="New orders show up here." action={<Button variant="primary">New order</Button>} />
          </Card>
          <Card title="Notes">
            <EmptyState title="Nothing here" />
          </Card>
        </div>
      </Part>
    </div>
  )
}
