import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import Dialog from './Dialog'
import List from './List'
import PillMenu, { opensUp, type PillChoice } from './PillMenu'

const steps = (current: string, onSelect: (key: string) => void = () => {}): PillChoice[] =>
  [['placed', 'Placed', 'neutral'], ['making', 'In production', 'blue'], ['built', 'Built', 'orange'], ['shipped', 'Shipped...', 'blue']].map(([key, label, tone]) => ({
    key, label, tone: tone as PillChoice['tone'], current: key === current, onSelect: () => onSelect(key),
  }))

const pill = (name = /^Status of order #0102/) => screen.getByRole('button', { name })
const labels = () => screen.getAllByRole('menuitemradio').map((item) => item.textContent)

test('closed, it is a pill in its tone that says what it is of and what it holds, and that it opens a menu', () => {
  render(<PillMenu label="Status of order #0102" tone="blue" choices={steps('making')}>In production</PillMenu>)
  const button = pill()
  // the words on the pill are in its name (a person who says "In production" to their computer presses it), after what it is of
  expect(button).toHaveAccessibleName('Status of order #0102: In production')
  expect(button).toHaveAttribute('aria-haspopup', 'menu')
  expect(button).toHaveAttribute('aria-expanded', 'false')
  expect(button).toHaveAttribute('type', 'button')
  expect(button.className).toContain('rounded-full')
  expect(button.className).toContain('text-squarage-blue')
  expect(button.querySelector('svg[aria-hidden="true"]')).not.toBeNull()
  expect(screen.queryByRole('menu')).toBeNull()
})

test('pressed, it shows its choices in their order, the one it holds marked, and focus is on that one', async () => {
  render(<PillMenu label="Status of order #0102" tone="blue" choices={steps('making')}>In production</PillMenu>)
  await userEvent.click(pill())
  expect(pill()).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByRole('menu', { name: 'Status of order #0102' })).toBeInTheDocument()
  expect(labels()).toEqual(['Placed', 'In production', 'Built', 'Shipped...'])
  expect(screen.getAllByRole('menuitemradio').map((item) => item.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false', 'false'])
  expect(screen.getByRole('menuitemradio', { name: 'In production' })).toHaveFocus()
  // the mark is drawn, not only said
  expect(screen.getByRole('menuitemradio', { name: 'In production' }).querySelector('[data-pill-check]')).not.toBeNull()
  expect(screen.getByRole('menuitemradio', { name: 'Built' }).querySelector('[data-pill-check]')).toBeNull()
})

test('a choice picked runs once, the menu closes and focus is back on the pill; a second press of the pill closes it too', async () => {
  const onSelect = vi.fn()
  render(<PillMenu label="Status of order #0102" tone="blue" choices={steps('making', onSelect)}>In production</PillMenu>)
  await userEvent.click(pill())
  await userEvent.click(screen.getByRole('menuitemradio', { name: 'Built' }))
  expect(onSelect).toHaveBeenCalledExactlyOnceWith('built')
  expect(screen.queryByRole('menu')).toBeNull()
  expect(pill()).toHaveFocus()
  await userEvent.click(pill())
  expect(screen.getByRole('menu')).toBeInTheDocument()
  await userEvent.click(pill())
  expect(screen.queryByRole('menu')).toBeNull()
})

test('from the keyboard: Enter, Space or an arrow opens it; arrows, Home and End move and wrap; Enter picks; Escape closes with focus back on the pill', async () => {
  const onSelect = vi.fn()
  render(<PillMenu label="Status of order #0102" tone="blue" choices={steps('making', onSelect)}>In production</PillMenu>)
  const focused = () => (document.activeElement as HTMLElement).textContent
  await userEvent.tab()
  expect(pill()).toHaveFocus()
  await userEvent.keyboard('{Enter}')
  expect(focused()).toBe('In production')
  await userEvent.keyboard('{ArrowDown}')
  expect(focused()).toBe('Built')
  await userEvent.keyboard('{ArrowDown}{ArrowDown}')
  expect(focused()).toBe('Placed')
  await userEvent.keyboard('{ArrowUp}')
  expect(focused()).toBe('Shipped...')
  await userEvent.keyboard('{Home}')
  expect(focused()).toBe('Placed')
  await userEvent.keyboard('{End}')
  expect(focused()).toBe('Shipped...')
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('menu')).toBeNull()
  expect(pill()).toHaveFocus()
  expect(onSelect).not.toHaveBeenCalled()
  // an arrow on the closed pill opens it; Space does too
  await userEvent.keyboard('{ArrowDown}')
  expect(focused()).toBe('In production')
  await userEvent.keyboard('{Escape}')
  await userEvent.keyboard(' ')
  expect(screen.getByRole('menu')).toBeInTheDocument()
  await userEvent.keyboard('{ArrowUp}{Enter}')
  expect(onSelect).toHaveBeenCalledExactlyOnceWith('placed')
  expect(pill()).toHaveFocus()
})

test('Tab closes it, and so does a press outside', async () => {
  render(
    <>
      <PillMenu label="Status of order #0102" tone="blue" choices={steps('making')}>In production</PillMenu>
      <button>elsewhere</button>
    </>,
  )
  await userEvent.click(pill())
  await userEvent.tab()
  expect(screen.queryByRole('menu')).toBeNull()
  await userEvent.click(pill())
  await userEvent.click(screen.getByRole('button', { name: 'elsewhere' }))
  expect(screen.queryByRole('menu')).toBeNull()
})

test('the choice it holds does nothing when picked but close', async () => {
  const onSelect = vi.fn()
  render(<PillMenu label="Payment of order #0102" tone="orange" choices={[{ key: 'unpaid', label: 'Unpaid', tone: 'orange', current: true }, { key: 'cash', label: 'Paid by cash', tone: 'green', onSelect }]}>Unpaid</PillMenu>)
  await userEvent.click(pill(/^Payment of order #0102/))
  await userEvent.click(screen.getByRole('menuitemradio', { name: 'Unpaid' }))
  expect(screen.queryByRole('menu')).toBeNull()
  expect(onSelect).not.toHaveBeenCalled()
})

test('a note is one quiet line under the choices, and the menu is described by it', async () => {
  render(<PillMenu label="Payment of order #0102" tone="orange" choices={[{ key: 'unpaid', label: 'Unpaid', tone: 'orange', current: true }]} note="Add an item first.">Unpaid</PillMenu>)
  await userEvent.click(pill(/^Payment of order #0102/))
  const note = screen.getByText('Add an item first.')
  expect(screen.getByRole('menu')).toHaveAttribute('aria-describedby', note.id)
  expect(note.closest('[role="menu"]')).toBeNull()
  expect(labels()).toEqual(['Unpaid'])
})

test('with nothing to choose it is the plain Pill of the same shape: no button, no caret', () => {
  const { container } = render(<PillMenu label="Payment of order #0102" tone="green" choices={[]}>Paid</PillMenu>)
  expect(screen.queryByRole('button')).toBeNull()
  expect(container.querySelector('svg')).toBeNull()
  const plain = screen.getByText('Paid')
  expect(plain.className).toContain('rounded-full')
  expect(plain.className).toContain('text-squarage-green')
})

test('the pill and the plain Pill share one shape', () => {
  const shape = (className: string) => ['rounded-full', 'px-2.5', 'py-0.5', 'text-[12px]', 'font-medium', 'whitespace-nowrap'].filter((one) => className.split(' ').includes(one))
  const { unmount } = render(<PillMenu label="Status" tone="blue" choices={steps('making')}>In production</PillMenu>)
  const withMenu = shape(pill(/^Status/).className)
  unmount()
  render(<PillMenu label="Status" tone="blue" choices={[]}>In production</PillMenu>)
  expect(withMenu).toEqual(shape(screen.getByText('In production').className))
  expect(withMenu).toHaveLength(6)
})

test('in a row that is a link, the pill is not inside the link, and pressing it or picking from it does not follow the link', async () => {
  const followed = vi.fn()
  const onSelect = vi.fn()
  type Row = { id: string; number: string }
  render(
    // a click that reaches the row's link would bubble here
    <div onClick={(e) => (e.target as HTMLElement).closest('a') && followed()}>
      <List<Row>
        columns={[
          { key: 'number', render: (row) => row.number },
          { key: 'money', control: true, render: () => <PillMenu label="Payment of order #0102" tone="orange" choices={[{ key: 'unpaid', label: 'Unpaid', current: true }, { key: 'cash', label: 'Paid by cash', onSelect }]}>Unpaid</PillMenu> },
        ]}
        rows={[{ id: 'o1', number: '#0102' }]}
        rowKey={(row) => row.id}
        rowHref={(row) => `/orders/${row.id}`}
        trailing={() => <PillMenu label="Status of order #0102" tone="blue" choices={steps('making', onSelect)}>In production</PillMenu>}
        empty={{ title: 'None' }}
      />
    </div>,
  )
  const link = screen.getByRole('link', { name: '#0102' })
  for (const name of [/^Payment of order #0102/, /^Status of order #0102/]) {
    const button = pill(name)
    expect(button.closest('a')).toBeNull()
    expect(link.contains(button)).toBe(false)
    // its cell is raised above the link's stretched hit area, and rises further while its menu is open
    const cell = button.closest('[role="cell"]') as HTMLElement
    expect(cell.className).toMatch(/\bz-10\b/)
    expect(cell.className).toContain('has-[[aria-expanded=true]]:z-20')
    expect(cell.className).not.toContain('truncate')
    await userEvent.click(button)
    await userEvent.click(within(cell).getAllByRole('menuitemradio').at(-1) as HTMLElement)
  }
  expect(onSelect).toHaveBeenCalledTimes(2)
  expect(followed).not.toHaveBeenCalled()
})

test('its Escape is its own: a dialog around it stays open', async () => {
  const onClose = vi.fn()
  render(
    <Dialog open onClose={onClose} title="Order">
      <PillMenu label="Status of order #0102" tone="blue" choices={steps('making')}>In production</PillMenu>
    </Dialog>,
  )
  await userEvent.click(pill())
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('menu')).toBeNull()
  expect(onClose).not.toHaveBeenCalled()
})

test('the menu is not announced as a dialog: nothing around it has that role (the Popover keeps it for its other users)', async () => {
  render(<PillMenu label="Status of order #0102" tone="blue" choices={steps('making')}>In production</PillMenu>)
  await userEvent.click(pill())
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('menu').closest('[role="dialog"]')).toBeNull()
})

describe('where the menu opens', () => {
  afterEach(() => vi.restoreAllMocks())

  test('above its pill only when it does not fit below it in the window and does fit above', () => {
    // a window 800 tall, a menu 200 tall, 8px from its pill
    expect(opensUp({ top: 300, bottom: 322 }, 200, 800)).toBe(false)
    expect(opensUp({ top: 570, bottom: 592 }, 200, 800)).toBe(false) // 592 + 8 + 200 = 800: it just fits
    expect(opensUp({ top: 571, bottom: 593 }, 200, 800)).toBe(true)
    expect(opensUp({ top: 760, bottom: 782 }, 200, 800)).toBe(true)
    // no room either way (a short window): it stays below, where the page can scroll to it
    expect(opensUp({ top: 150, bottom: 172 }, 200, 300)).toBe(false)
    expect(opensUp({ top: 208, bottom: 230 }, 200, 300)).toBe(true) // 208 - 8 - 200 = 0: it just fits above
  })

  /** Draws the pill as if it sat at `top` in a window 800 tall, with a menu 200 tall, and opens it. */
  async function openAt(top: number) {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(200)
    vi.spyOn(HTMLButtonElement.prototype, 'getBoundingClientRect').mockReturnValue({ top, bottom: top + 22, left: 0, right: 80, width: 80, height: 22, x: 0, y: top, toJSON: () => ({}) })
    vi.stubGlobal('innerHeight', 800)
    render(<PillMenu label="Status of order #0102" tone="blue" choices={steps('making')}>In production</PillMenu>)
    await userEvent.click(pill())
    return screen.getByRole('menu').parentElement?.parentElement as HTMLElement
  }

  test('with room below it opens below its pill', async () => {
    const panel = await openAt(300)
    expect(panel.className).toContain('top-full')
    expect(panel.className).not.toContain('bottom-full')
    vi.unstubAllGlobals()
  })

  test('the choice takes focus only once the menu is where it stays: focus on a menu still drawn below the window would scroll the page', async () => {
    const focus = HTMLElement.prototype.focus
    const panelAtFocus: string[] = []
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, ...args) {
      if (this.getAttribute('role') === 'menuitemradio') panelAtFocus.push(this.closest('[role="menu"]')?.parentElement?.parentElement?.className ?? '')
      focus.apply(this, args)
    })
    await openAt(760)
    expect(screen.getByRole('menuitemradio', { name: 'In production' })).toHaveFocus()
    expect(panelAtFocus).toHaveLength(1)
    expect(panelAtFocus[0]).toContain('bottom-full')
    vi.unstubAllGlobals()
  })

  test('on the last rows of a window it opens above its pill, and the keys work the same', async () => {
    const panel = await openAt(760)
    expect(panel.className).toContain('bottom-full')
    expect(panel.className).not.toMatch(/(^| )top-full( |$)/)
    expect(screen.getByRole('menuitemradio', { name: 'In production' })).toHaveFocus()
    await userEvent.keyboard('{ArrowDown}')
    expect(screen.getByRole('menuitemradio', { name: 'Built' })).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    expect(pill()).toHaveFocus()
    vi.unstubAllGlobals()
  })
})
