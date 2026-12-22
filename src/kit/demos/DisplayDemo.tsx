import type { ReactNode } from 'react'
import BarChart from '../BarChart'
import ShareBars from '../ShareBars'
import Button from '../Button'
import Card from '../Card'
import Divider from '../Divider'
import EmailFrame from '../EmailFrame'
import EmptyState from '../EmptyState'
import Facts from '../Facts'
import IconButton from '../IconButton'
import LinkIcon from '../LinkIcon'
import MediaCard from '../MediaCard'
import { shortMonth } from '../days'
import { formatMoney } from '../money'
import Loading from '../Loading'
import Logo from '../Logo'
import Wordmark from '../Wordmark'
import Notice from '../Notice'
import PersonChip from '../PersonChip'
import Receipt from '../Receipt'
import Photo from '../Photo'
import Pager from '../Pager'
import Pill from '../Pill'
import SectionLabel from '../SectionLabel'
import Stat from '../Stat'
import Steps from '../Steps'
import Swatch from '../Swatch'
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

// A year of revenue beside expenses, in cents: the bar chart's demo
const DEMO_MONTHS = [
  [133500, 42010], [10000, 18050], [37500, 61200], [45000, 23000], [35000, 9900], [110000, 52500],
  [116000, 40100], [50000, 15800], [0, 7300], [130000, 66000], [0, 12000], [55000, 31000],
].map((values, i) => ({ label: shortMonth(i + 1), values }))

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
            <Wordmark />
            <Text size="sm" tone="muted">Wordmark: the studio&apos;s Small logo from labs&apos; brand assets, one line and no tiles. The pages a customer opens.</Text>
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
            <Text>
              <TextLink href="https://labs.squarage.com" tone="default" external>An address outside the app</TextLink>, in a new tab.
            </Text>
            <Row>
              <Text as="span" numeric>$1,280.00</Text>
              <Text as="span" tone="muted">Numeric text: figures in even columns.</Text>
            </Row>
          </div>
        </Card>
      </Part>

      <Part name="Link icon">
        <Card>
          <div className="flex flex-col gap-2">
            <Row>
              <LinkIcon src="https://www.google.com/s2/favicons?domain=squarage.com&sz=64" name="Squarage.com" />
              <Text as="span">A stored site icon</Text>
            </Row>
            <Row>
              <LinkIcon src={null} name="Drive" />
              <Text as="span">No icon: the first letter</Text>
            </Row>
            <Row>
              <LinkIcon src="javascript:alert(1)" name="Refused" />
              <Text as="span">An address that is not http or https: the letter, never loaded</Text>
            </Row>
          </div>
        </Card>
      </Part>

      <Part name="Photo">
        <Card>
          <div className="grid grid-cols-5 items-start gap-4">
            <div className="flex flex-col gap-2">
              <Photo src="/images/kit/chair.svg" alt="A chair, cropped to a square" />
              <Text size="sm" tone="muted">Square, cover</Text>
            </div>
            <div className="flex flex-col gap-2">
              <Photo src="/images/kit/chair.svg" alt="A chair, portrait" ratio="portrait" />
              <Text size="sm" tone="muted">Portrait</Text>
            </div>
            <div className="flex flex-col gap-2">
              <Photo src="/images/kit/shelf.svg" alt="A shelf drawing, fitted whole" ratio="wide" fit="contain" />
              <Text size="sm" tone="muted">Wide, contain</Text>
            </div>
            <div className="flex flex-col gap-2">
              <Photo src={null} alt="No photo yet" />
              <Text size="sm" tone="muted">No photo: a quiet box</Text>
            </div>
            <div className="flex flex-col gap-2">
              <Photo src="/images/kit/missing.png" alt="A photo that fails to load" />
              <Text size="sm" tone="muted">Fails to load: the same box</Text>
            </div>
          </div>
        </Card>
      </Part>

      <Part name="Media card">
        {/* The Products grid: four across, each card a link to the product */}
        <div className="grid grid-cols-4 items-start gap-4">
          <MediaCard href="/kit" photo={{ src: '/images/kit/chair.svg', alt: 'The Mateo chair in green' }} title="Mateo chair" meta="$450 · 3 colours" />
          <MediaCard
            href="/kit"
            photo={{ src: '/images/kit/chair.svg', alt: 'The Mateo stool in green' }}
            title="Mateo stool"
            meta="$380"
            pill={<Pill>Off the website</Pill>}
          />
          <MediaCard href="/kit" photo={{ src: null, alt: 'The Holly table' }} title="Holly table" meta="$1,850" note="Boxes" />
          <MediaCard
            href="/kit"
            photo={{ src: '/images/kit/missing.png', alt: 'The Warped shelf' }}
            title="Warped shelf, tall, in white oak with the long legs"
            meta="From $2,400 · 3 sizes"
          />
        </div>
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
            <Row>
              <Button variant="primary" busy>Save</Button>
              <Button variant="secondary" busy>Cancel</Button>
              <Button variant="danger" busy>Delete</Button>
              <Text as="span" size="sm" tone="muted">Busy: while it saves. Same width, not clickable.</Text>
            </Row>
            <Row>
              <Button size="sm" variant="primary">Add</Button>
              <Button size="sm" variant="secondary">Edit</Button>
              <Button size="sm" variant="danger">Remove</Button>
              <Button size="sm" variant="secondary" href="/kit">Small link</Button>
              <Button size="sm" variant="primary" disabled>Add</Button>
              <Button size="sm" variant="secondary" disabled>Edit</Button>
              <Button size="sm" variant="danger" disabled>Remove</Button>
              <Button size="sm" variant="primary" busy>Add</Button>
              <Text as="span" size="sm" tone="muted">Small, 32px. The rest are 38px.</Text>
            </Row>
          </div>
        </Card>
      </Part>

      <Part name="Icon button">
        <Card>
          <Row>
            <IconButton label="Previous week" icon="left" />
            <IconButton label="Next week" icon="right" />
            <IconButton label="Add an event" icon="plus" />
            <IconButton label="Close" icon="close" />
            <IconButton label="More" icon="more" />
            <IconButton label="Back to the kit" icon="left" href="/kit" />
            <IconButton label="Add, disabled" icon="plus" disabled />
            <IconButton label="Next, a disabled link" icon="right" href="/kit" disabled />
          </Row>
        </Card>
      </Part>

      <Part name="Notice">
        <Card>
          <div className="flex flex-col gap-3">
            <Notice tone="danger">That did not save. Try again.</Notice>
            <Notice tone="ok">Saved.</Notice>
            <Notice tone="neutral">Everyone in the studio sees this.</Notice>
          </div>
        </Card>
      </Part>

      <Part name="Divider">
        <Card>
          <div className="flex flex-col gap-3">
            <Text size="sm" tone="muted">Above the line.</Text>
            <Divider />
            <Text size="sm" tone="muted">Below the line.</Text>
          </div>
        </Card>
      </Part>

      <Part name="Loading">
        <div className="grid grid-cols-2 gap-4">
          <Card>
            <Loading />
          </Card>
          <Card>
            <Loading label="Loading the week" />
          </Card>
        </div>
      </Part>

      <Part name="Card">
        <div className="grid grid-cols-3 gap-4">
          <Card title="To-do" href="/kit" action={<Button size="sm">Add</Button>}>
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

      <Part name="Swatch">
        {/* A colour's name with a splotch of the colour: a flat colour, a wood from a small picture, and none on file */}
        <Card>
          <div className="flex flex-col gap-3">
            <Row>
              <span className="flex items-center gap-2">
                <Swatch colour="#01BAD5" />
                <Text size="sm">Blue</Text>
              </span>
              <span className="flex items-center gap-2">
                <Swatch colour="#FFFFFF" />
                <Text size="sm">White</Text>
              </span>
              <span className="flex items-center gap-2">
                <Swatch colour="#7B3542" />
                <Text size="sm">Merlot</Text>
              </span>
              <span className="flex items-center gap-2">
                <Swatch image="/swatches/walnut.webp" />
                <Text size="sm">Walnut</Text>
              </span>
              <span className="flex items-center gap-2">
                <Swatch />
                <Text size="sm">Teal</Text>
                <Text size="sm" tone="muted">
                  No colour on file
                </Text>
              </span>
            </Row>
            <Row>
              <span className="flex items-center gap-1.5">
                <Swatch colour="#4A9B4E" size="sm" />
                <Text size="sm" tone="muted">
                  Green, small
                </Text>
              </span>
              <span className="flex items-center gap-1.5">
                <Swatch image="/swatches/oak.webp" size="sm" />
                <Text size="sm" tone="muted">
                  Oak, small
                </Text>
              </span>
            </Row>
          </div>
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

      <Part name="Bar chart">
        <Card title="By month">
          <BarChart
            label="Revenue and expenses by month, 2025"
            series={[
              { name: 'Revenue', tone: 'green' },
              { name: 'Expenses', tone: 'neutral' },
            ]}
            groups={DEMO_MONTHS}
            format={(cents) => formatMoney(cents)}
          />
        </Card>
      </Part>

      <Part name="Share bars">
        <div className="max-w-xl">
          <Card title="By category">
            <ShareBars
              label="Money out by category"
              rows={[
                { label: 'Materials', value: 412_300 },
                { label: 'Tools and a very long category name', value: 98_000 },
                { label: 'Shipping', value: 41_250 },
                { label: 'Snacks', value: 1_200 },
              ]}
              format={(cents) => formatMoney(Math.round(cents / 100) * 100)}
            />
          </Card>
        </div>
      </Part>

      <Part name="Receipt">
        <div className="max-w-sm">
          <Card title="Order #1042">
            <Receipt
              label="Order #1042"
              lines={[
                { key: 'a', title: 'Tiled side table', detail: `2 × ${formatMoney(45_000, { cents: 'always' })}`, amount: formatMoney(90_000, { cents: 'always' }) },
                { key: 'b', title: 'Warped shelf, walnut, three shelves and a long name that wraps', amount: formatMoney(185_050, { cents: 'always' }) },
              ]}
              totals={[
                { label: 'Shipping', amount: formatMoney(12_500, { cents: 'always' }) },
                { label: 'Sales tax', amount: formatMoney(4_180, { cents: 'always' }) },
                { label: 'Total', amount: formatMoney(291_730, { cents: 'always' }), strong: true },
              ]}
            />
          </Card>
        </div>
      </Part>

      <Part name="Steps">
        <Card>
          <div className="flex flex-col gap-3">
            <Steps
              label="Where the order stands"
              current="built"
              steps={[
                { key: 'placed', label: 'Order placed', note: 'Dec 5' },
                { key: 'in_production', label: 'In production', note: 'Dec 8' },
                { key: 'built', label: 'Built', note: 'Dec 16' },
                { key: 'shipped', label: 'Shipped' },
                { key: 'delivered', label: 'Delivered' },
              ]}
            />
            <Text size="sm" tone="muted">Where something stands: the step it is at and every one before it are green. Showing only. The kind you press is under Inputs.</Text>
          </div>
        </Card>
      </Part>

      <Part name="EmailFrame">
        <Card>
          <div className="flex flex-col gap-3">
            <EmailFrame title="A sample email at phone width" width="phone" html='<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#fffaf4;font-family:sans-serif"><h1 style="font-size:24px;margin:0 0 8px">Thank you</h1><p style="margin:0;color:#6f6a62">An email as a phone shows it.</p></body></html>' />
            <Text size="sm" tone="muted">An email in a frame as wide as a phone (390px) or a desktop reader (680px). Sandboxed: nothing in it can run.</Text>
          </div>
        </Card>
      </Part>

      <Part name="Pager">
        <Card>
          <Pager label="Demo pages" page={2} pages={5} hrefFor={(n) => `#page-${n}`} />
        </Card>
      </Part>

      <Part name="Facts">
        <div className="grid grid-cols-2 gap-4">
          <Card title="Customer" action={<Button size="sm">Edit</Button>}>
            <Facts
              rows={[
                { label: 'Name', value: 'Sarah K.' },
                { label: 'Email', value: 'sarah@example.com' },
                { label: 'Delivery', value: 'Local delivery' },
                { label: 'Address', value: '12 Main St\nPortland, OR' },
              ]}
            />
          </Card>
          <Card title="Money">
            <Facts
              rows={[
                { label: 'Subtotal', value: <Text as="span" numeric>$960.50</Text> },
                { label: 'Shipping', value: <Text as="span" numeric>$80</Text> },
                { label: 'Total', value: <Text as="span" weight="medium" numeric>$1,040.50</Text> },
              ]}
            />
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
