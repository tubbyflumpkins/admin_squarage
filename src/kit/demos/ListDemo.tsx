'use client'

import { useState, type ReactNode } from 'react'
import Card from '../Card'
import CheckCircle from '../CheckCircle'
import LinkCard from '../LinkCard'
import LinkTiles, { type LinkTile } from '../LinkTiles'
import MediaCard from '../MediaCard'
import List, { type ListColumn, type ListGroup } from '../List'
import Menu from '../Menu'
import PersonChip from '../PersonChip'
import PickGrid from '../PickGrid'
import Pill from '../Pill'
import SectionLabel from '../SectionLabel'
import SortGrid, { type SortBox, type SortDrop } from '../SortGrid'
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

type Task = { id: string; title: string; owner: string | null; due: string; overdue?: boolean }

const taskGroups: ListGroup<Task>[] = [
  {
    key: 'overdue',
    label: 'Overdue',
    tone: 'danger',
    rows: [
      { id: 't1', title: 'File sales tax', owner: 'Dylan Selden', due: 'Oct 31', overdue: true },
      { id: 't2', title: 'Call the powder coater about the Warped legs', owner: 'Thomas Reed', due: 'Nov 28', overdue: true },
    ],
  },
  {
    key: 'week',
    label: 'This week',
    rows: [
      { id: 't3', title: 'Print price cards', owner: 'Mateo', due: 'Tomorrow' },
      { id: 't4', title: 'Order walnut for the Tiled run', owner: 'Thomas Reed', due: 'Dec 9' },
      { id: 't5', title: 'Photograph the new shelf', owner: null, due: 'Dec 12' },
    ],
  },
  { key: 'today', label: 'Today', rows: [] },
  {
    key: 'later',
    label: 'Later',
    rows: [
      { id: 't6', title: 'Plan the spring show', owner: 'Dylan Selden', due: 'Jan 15' },
      { id: 't7', title: 'Renew the shop insurance', owner: null, due: 'Feb 2' },
    ],
  },
]

const taskColumns: ListColumn<Task>[] = [
  { key: 'title', render: (t) => t.title },
  { key: 'owner', render: (t) => <PersonChip name={t.owner} /> },
  {
    key: 'due',
    align: 'right',
    render: (t) => (
      <Text as="span" size="sm" tone={t.overdue ? 'danger' : 'muted'}>
        {t.due}
      </Text>
    ),
  },
]

const doneLink = <TextLink href="/kit">Done (14)</TextLink>

function TodoList({ dense = false }: { dense?: boolean }) {
  const [done, setDone] = useState<ReadonlySet<string>>(new Set())
  const toggle = (id: string, checked: boolean) =>
    setDone((prev) => {
      const next = new Set(prev)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  return (
    <List
      columns={taskColumns}
      groups={taskGroups}
      rowKey={(t) => t.id}
      rowHref={() => '/kit'}
      leading={(t) => <CheckCircle checked={done.has(t.id)} onChange={(c) => toggle(t.id, c)} label={`Done: ${t.title}`} />}
      trailing={(t) => (
        <Menu
          label={`Actions: ${t.title}`}
          items={[{ label: 'Edit', href: '/kit' }, { label: 'Delete', onSelect: () => {}, tone: 'danger' }]}
        />
      )}
      dense={dense}
      empty={{ title: 'Nothing to do', hint: 'Add a task above.' }}
      footer={doneLink}
    />
  )
}

/** The to-do list with rows that select instead of opening a page: pressing a row names it beneath. */
function SelectableList() {
  const [done, setDone] = useState<ReadonlySet<string>>(new Set())
  const [selected, setSelected] = useState<Task | null>(null)
  return (
    <div className="flex flex-col gap-3">
      <List
        columns={taskColumns}
        rows={taskGroups[1].rows}
        rowKey={(t) => t.id}
        onRowSelect={setSelected}
        leading={(t) => (
          <CheckCircle
            checked={done.has(t.id)}
            onChange={(c) => setDone((prev) => (c ? new Set(prev).add(t.id) : new Set([...prev].filter((id) => id !== t.id))))}
            label={`Done: ${t.title}`}
          />
        )}
        empty={{ title: 'Nothing to do' }}
      />
      <Text size="sm" tone="muted">{selected ? `Selected: ${selected.title}` : 'Press a row, or Tab to it and press Enter.'}</Text>
    </div>
  )
}

type Order = { id: string; number: string; customer: string; status: 'Paid' | 'Waiting' | 'Shipped'; total: string }

const orders: Order[] = [
  { id: 'o1', number: '#1042', customer: 'Ana Ruiz', status: 'Paid', total: '$1,280.00' },
  { id: 'o2', number: '#1041', customer: 'Marcus Lee', status: 'Waiting', total: '$640.00' },
  { id: 'o3', number: '#1040', customer: 'Juniper Studio', status: 'Shipped', total: '$12,450.00' },
  { id: 'o4', number: '#1039', customer: 'Sam Okafor', status: 'Paid', total: '$95.00' },
]

const statusTone = { Paid: 'green', Waiting: 'orange', Shipped: 'blue' } as const

const orderColumns: ListColumn<Order>[] = [
  { key: 'number', header: 'Order', width: '80px', render: (o) => o.number },
  { key: 'customer', header: 'Customer', width: '1fr', render: (o) => o.customer },
  { key: 'status', header: 'Status', render: (o) => <Pill tone={statusTone[o.status]}>{o.status}</Pill> },
  {
    key: 'total',
    header: 'Total',
    align: 'right',
    render: (o) => (
      <Text as="span" numeric>
        {o.total}
      </Text>
    ),
  },
]

// The same orders with a fixed-width last column: its cell gets the whole 120px
const fixedTotalColumns: ListColumn<Order>[] = orderColumns.map((c) => (c.key === 'total' ? { ...c, width: '120px' } : c))

// Link tiles, as Home's quick links: stored site icons, one with none (its letter) and one refused address
type Design = { id: string; name: string; size: string; drawing: string | null }

const designs: Design[] = [
  { id: 'd1', name: 'Tall shelf', size: '36 by 72 in', drawing: '/images/kit/shelf.svg' },
  { id: 'd2', name: 'Dining table', size: '72 by 30 in', drawing: '/images/kit/table.svg' },
  { id: 'd3', name: 'Bar stool', size: '14 by 30 in', drawing: '/images/kit/stool.svg' },
  { id: 'd4', name: 'Low shelf', size: '48 by 24 in', drawing: '/images/kit/shelf.svg' },
  { id: 'd5', name: 'Side table', size: '18 by 22 in', drawing: '/images/kit/table.svg' },
  { id: 'd6', name: 'No drawing yet', size: '20 by 20 in', drawing: null },
  { id: 'd7', name: 'Counter stool', size: '14 by 26 in', drawing: '/images/kit/stool.svg' },
]

/** Labs designs to pick from, the picked one held here as a page would hold it. */
function DesignPicker() {
  const [picked, setPicked] = useState<Design | null>(null)
  return (
    <div className="flex flex-col gap-4">
      <PickGrid
        label="Labs designs"
        items={designs}
        itemKey={(d) => d.id}
        photoOf={(d) => d.drawing}
        titleOf={(d) => d.name}
        metaOf={(d) => d.size}
        selected={picked?.id ?? null}
        onSelect={setPicked}
        empty={{ title: 'No designs yet.' }}
      />
      <Text size="sm" tone="muted">
        {picked ? `Picked: ${picked.name}` : 'Nothing picked yet.'}
      </Text>
    </div>
  )
}

/** A product's photos as its Photos card shows them: each card opens (here it only counts the presses). */
function PhotoCards() {
  const [opened, setOpened] = useState<string | null>(null)
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-4 items-start gap-4">
        <MediaCard onSelect={() => setOpened('The chair from the front')} photo={{ src: '/images/kit/chair.svg', alt: '' }} title="Every option" meta="The chair from the front" />
        <MediaCard onSelect={() => setOpened('The stool in green')} photo={{ src: '/images/kit/stool.svg', alt: '' }} title="Green" meta="The stool in green" />
        <MediaCard onSelect={() => setOpened('Its sizes')} photo={{ src: '/images/kit/table.svg', alt: '' }} title="Every option" meta="Its sizes" pill={<Pill>Dimensions</Pill>} />
      </div>
      <Text size="sm" tone="muted">
        {opened ? `Opened: ${opened}` : 'Nothing opened yet.'}
      </Text>
    </div>
  )
}

type Shot = { id: string; name: string; file: string }
type Shelf = Record<string, Shot[]>
const shot = (id: string, name: string, file: string): Shot => ({ id, name, file: `/images/kit/${file}.svg` })
const SHELF_BOXES = [
  { key: 'birch', label: 'Birch', image: '/swatches/birch.webp' },
  { key: 'oak', label: 'Oak', image: '/swatches/oak.webp' },
  { key: 'walnut', label: 'Walnut', image: '/swatches/walnut.webp' },
  { key: 'every', label: 'Every colour', image: null },
]

/** Takes the shot out of wherever it is and puts it in `to.box`, just before `to.before` (or last). */
function moved(shelf: Shelf, key: string, to: SortDrop): Shelf {
  const taken = Object.values(shelf).flat().find((s) => s.id === key)
  if (!taken || !(to.box in shelf)) return shelf
  const next: Shelf = Object.fromEntries(Object.entries(shelf).map(([box, shots]) => [box, shots.filter((s) => s.id !== key)]))
  const at = to.before === null ? -1 : next[to.box].findIndex((s) => s.id === to.before)
  next[to.box].splice(at === -1 ? next[to.box].length : at, 0, taken)
  return next
}

/** A shelf's photos as its Photos card shows them: a box a finish, dragged within a box and between boxes, the same moves in each tile's menu. */
function SortBoxes() {
  const [shelf, setShelf] = useState<Shelf>({
    birch: [shot('s1', 'From the front', 'shelf'), shot('s2', 'In a room', 'chair'), shot('s3', 'Close up', 'table')],
    oak: [shot('s4', 'From the front', 'shelf'), shot('s5', 'From the side', 'stool')],
    walnut: [],
    every: [shot('s6', 'Being made', 'table')],
  })
  const [opened, setOpened] = useState<string | null>(null)
  const move = (key: string, to: SortDrop) => setShelf((now) => moved(now, key, to))
  const boxes: SortBox<Shot>[] = SHELF_BOXES.map((box) => ({
    key: box.key,
    label: box.label,
    mark: box.image ? <Swatch image={box.image} /> : undefined,
    items: shelf[box.key],
    empty: `No photos for ${box.label} yet. Drag one here.`,
  }))
  return (
    <div className="flex flex-col gap-4">
      <SortGrid
        label="Photos"
        boxes={boxes}
        itemKey={(s) => s.id}
        photoOf={(s) => s.file}
        titleOf={(s) => s.name}
        menuOf={(s) => {
          const home = Object.keys(shelf).find((box) => shelf[box].some((x) => x.id === s.id)) ?? 'every'
          const at = shelf[home].findIndex((x) => x.id === s.id)
          return {
            label: `Move ${s.name}`,
            items: [
              ...(at > 0 ? [{ label: 'Move earlier', onSelect: () => move(s.id, { box: home, before: shelf[home][at - 1].id }) }] : []),
              ...(at < shelf[home].length - 1 ? [{ label: 'Move later', onSelect: () => move(s.id, { box: home, before: shelf[home][at + 2]?.id ?? null }) }] : []),
              ...SHELF_BOXES.filter((box) => box.key !== home).map((box) => ({ label: `Move to ${box.label}`, onSelect: () => move(s.id, { box: box.key, before: null }) })),
            ],
          }
        }}
        onSelect={(s) => setOpened(s.name)}
        onMove={move}
      />
      <Text size="sm" tone="muted">
        {opened ? `Opened: ${opened}` : 'Nothing opened yet.'}
      </Text>
    </div>
  )
}

/** One grid, no boxes: a chair's photos in the order the website shows them. The last box is fixed: nothing drags in or out. */
function SortOne() {
  const [shots, setShots] = useState<Shot[]>([shot('c1', 'Green', 'chair'), shot('c2', 'Orange', 'stool'), shot('c3', 'Cream', 'chair'), shot('c4', 'Midnight', 'stool')])
  const colours: Record<string, string> = { Green: '#4A9B4E', Orange: '#E2692E', Cream: '#F4E8D0', Midnight: '#2B4570' }
  const move = (key: string, to: SortDrop) => setShots((now) => moved({ all: now }, key, to).all)
  return (
    <SortGrid
      label="Chair photos"
      boxes={[{ key: 'all', items: shots }]}
      itemKey={(s) => s.id}
      photoOf={(s) => s.file}
      titleOf={(s) => `The chair in ${s.name.toLowerCase()}`}
      metaOf={(s) => s.name}
      markOf={(s) => <Swatch colour={colours[s.name]} size="sm" />}
      pillOf={(s) => (s.id === shots[0].id ? <Pill>First</Pill> : null)}
      menuOf={(s) => {
        const at = shots.findIndex((x) => x.id === s.id)
        return {
          label: `Move ${s.name}`,
          items: [
            ...(at > 0 ? [{ label: 'Move earlier', onSelect: () => move(s.id, { box: 'all', before: shots[at - 1].id }) }] : []),
            ...(at < shots.length - 1 ? [{ label: 'Move later', onSelect: () => move(s.id, { box: 'all', before: shots[at + 2]?.id ?? null }) }] : []),
          ],
        }
      }}
      onSelect={() => {}}
      onMove={move}
    />
  )
}

const demoTiles: LinkTile[] = [
  ['Squarage.com', 'squarage.com'],
  ['Labs', 'labs.squarage.com'],
  ['Shopify', 'shopify.com'],
  ['Stripe', 'stripe.com'],
  ['Figma', 'figma.com'],
  ['GitHub', 'github.com'],
  ['Vercel', 'vercel.com'],
].map(([name, site]) => ({
  key: site,
  name,
  href: `https://${site}`,
  icon: `https://www.google.com/s2/favicons?domain=${site}&sz=64`,
  menu: { label: `Tile actions: ${name}`, items: [{ label: 'Edit', onSelect: () => {} }, { label: 'Move earlier', onSelect: () => {} }, { label: 'Remove', onSelect: () => {}, tone: 'danger' as const }] },
}))
demoTiles.push(
  { key: 'drive', name: 'Drive', href: 'https://example.com/drive', icon: null, menu: { label: 'Tile actions: Drive', items: [{ label: 'Edit', onSelect: () => {} }] } },
  { key: 'refused', name: 'Refused address', href: 'javascript:alert(1)', icon: null },
)

const longTitle =
  'Measure the stairwell, the landing and the turn at the top before the client signs off on the walnut bookcase, because the last one we built for that building had to come apart at the top to fit through'

/** The List in each variant: the to-do list grouped, orders with a header, the Home card, empty, link tiles, a pick grid, and a very long title. */
export default function ListDemo() {
  return (
    <div className="flex flex-col gap-12">
      <Part name="List, grouped">
        <Card>
          <TodoList />
        </Card>
      </Part>

      <Part name="List, rows that select">
        <Card>
          <SelectableList />
        </Card>
      </Part>

      <Part name="List with a header">
        <Card>
          <List
            columns={orderColumns}
            rows={orders}
            rowKey={(o) => o.id}
            rowHref={() => '/kit'}
            showHeader
            empty={{ title: 'No orders yet' }}
          />
        </Card>
      </Part>

      <Part name="List, a fixed last column">
        <Card>
          <List columns={fixedTotalColumns} rows={orders} rowKey={(o) => o.id} rowHref={() => '/kit'} showHeader empty={{ title: 'No orders yet' }} />
        </Card>
      </Part>

      <Part name="List, dense">
        <div className="grid grid-cols-2 gap-4">
          <Card title="To-do" href="/kit">
            <TodoList dense />
          </Card>
        </div>
      </Part>

      <Part name="List, two lines">
        <Card>
          <List
            columns={[
              {
                key: 'who',
                width: '1fr',
                render: (o: Order) => (
                  <span className="flex min-w-0 flex-col">
                    <span>{o.customer}</span>
                    <Text as="span" size="sm" tone="muted">
                      {o.number}, {o.status}
                    </Text>
                  </span>
                ),
              },
            ]}
            rows={orders}
            rowKey={(o) => o.id}
            rowHref={() => '/kit'}
            roomy
            empty={{ title: 'No orders yet' }}
          />
        </Card>
      </Part>

      <Part name="List, a row just added">
        {/* A task just saved from the Add task dialog: its row tinted for a moment where its day puts it */}
        <Card>
          <List columns={taskColumns} rows={taskGroups[1].rows} rowKey={(t) => t.id} markedKey={taskGroups[1].rows[0]?.id} empty={{ title: 'Nothing to do' }} />
        </Card>
      </Part>

      <Part name="List, a cell that wraps">
        {/* A shipment's tracking number read whole: the cell wraps the long word instead of cutting it */}
        <div className="max-w-sm">
          <Card>
            <List
              columns={[
                { key: 'carrier', render: (t: { id: string; carrier: string; tracking: string }) => t.carrier },
                { key: 'tracking', wrap: true, render: (t: { id: string; carrier: string; tracking: string }) => t.tracking },
              ]}
              rows={[{ id: 's1', carrier: 'USPS', tracking: '9400111899223197428490123456' }]}
              rowKey={(t) => t.id}
              empty={{ title: 'No shipments yet' }}
            />
          </Card>
        </div>
      </Part>

      <Part name="List, empty">
        <Card>
          <List columns={orderColumns} rows={[]} rowKey={(o) => o.id} showHeader empty={{ title: 'No orders yet', hint: 'New orders show up here.' }} />
        </Card>
      </Part>

      <Part name="Link tiles">
        {/* Home's third column: a tile's menu opens to the left, over the column beside it */}
        <div className="grid grid-cols-3 items-start gap-6">
          <Card title="No links">
            <LinkTiles tiles={[]} empty={{ title: 'No links yet.' }} />
          </Card>
          <div className="col-start-3">
            <Card title="Quick links">
              <LinkTiles tiles={demoTiles} empty={{ title: 'No links yet.' }} />
            </Card>
          </div>
        </div>
      </Part>

      <Part name="Pick grid">
        {/* As in a dialog: a few across, the arrows move between tiles, a click or Enter picks */}
        <div className="max-w-3xl">
          <Card>
            <DesignPicker />
          </Card>
        </div>
        <div className="max-w-3xl">
          <Card>
            <PickGrid label="Products" items={[]} itemKey={(d: Design) => d.id} photoOf={(d) => d.drawing} titleOf={(d) => d.name} selected={null} onSelect={() => {}} empty={{ title: 'No products yet.', hint: 'Add one on the Products page.' }} />
          </Card>
        </div>
      </Part>

      <Part name="Link cards">
        {/* The Projects page: three across, each card one link, plain words under the title */}
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
          <LinkCard href="/kit" title="Holiday pop-up">
            <Text size="sm" tone="muted">Coming up</Text>
            <Text size="sm">Dec 20 · Load-in at the market</Text>
          </LinkCard>
          <LinkCard href="/kit" title="Spring launch">
            <Text size="sm" tone="danger">Dec 1 · Order the plywood</Text>
          </LinkCard>
          <LinkCard href="/kit" title="Shop shelves">
            <Text size="sm" tone="muted">Nothing coming up.</Text>
          </LinkCard>
        </div>
      </Part>

      <Part name="Media cards that open">
        {/* A product's Photos card: each card a button that opens the photo's dialog */}
        <Card>
          <PhotoCards />
        </Card>
      </Part>

      <Part name="Sort grid">
        {/* Photos in the order the website shows them: dragged to a new place, or into another box. Each tile's menu does the same by keyboard and touch */}
        <Card>
          <SortBoxes />
        </Card>
        <Card>
          <SortOne />
        </Card>
      </Part>

      <Part name="List, a long title">
        <Card>
          <List
            columns={taskColumns}
            rows={[{ id: 'long', title: longTitle.slice(0, 200), owner: 'Thomas Reed', due: 'Dec 13' }, taskGroups[1].rows[0]]}
            rowKey={(t) => t.id}
            rowHref={() => '/kit'}
            empty={{ title: 'Nothing to do' }}
          />
        </Card>
      </Part>
    </div>
  )
}
