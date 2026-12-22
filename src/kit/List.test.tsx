import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import List, { listTemplate, type ListColumn } from './List'
import ListDemo from './demos/ListDemo'

afterEach(() => vi.restoreAllMocks())

type R = { id: string; title: string; due: string }
const cols: ListColumn<R>[] = [{ key: 'title', render: (r) => r.title }, { key: 'due', header: 'Due', width: '90px', align: 'right', render: (r) => r.due }]
const a = { id: '1', title: 'File sales tax', due: 'Oct 31' }, b = { id: '2', title: 'Print price cards', due: 'Dec 13' }
test('listTemplate', () => { expect(listTemplate(cols, true)).toBe('28px minmax(0,1fr) 90px'); expect(listTemplate([{}, {}], false)).toBe('minmax(0,1fr) max-content') })
test('groups show their label, and an empty group is not drawn', () => { render(<List columns={cols} rowKey={(r) => r.id} empty={{ title: 'Nothing to do' }} groups={[{ key: 'o', label: 'Overdue', rows: [a] }, { key: 't', label: 'Today', rows: [] }, { key: 'w', label: 'This week', rows: [b] }]} />); expect(screen.getByText('Overdue')).toBeInTheDocument(); expect(screen.queryByText('Today')).toBeNull(); expect(screen.getByText('Print price cards')).toBeInTheDocument() })
test('no rows at all shows the empty state', () => { render(<List columns={cols} rowKey={(r) => r.id} empty={{ title: 'Nothing to do', hint: 'Add a task above.' }} groups={[{ key: 'o', label: 'Overdue', rows: [] }]} />); expect(screen.getByText('Nothing to do')).toBeInTheDocument(); expect(screen.queryByText('Overdue')).toBeNull() })
test('one grid carries the template, and the header and every row are subgrids of it', () => { const { container } = render(<List columns={cols} rows={[a, b]} rowKey={(r) => r.id} showHeader empty={{ title: 'x' }} />); expect(container.querySelector<HTMLElement>('[data-list-grid]')!.style.gridTemplateColumns).toBe(listTemplate(cols, false)); const tracks = [...container.querySelectorAll<HTMLElement>('[data-list-row],[data-list-header]')].map((el) => el.style.gridTemplateColumns); expect(tracks).toEqual(['subgrid', 'subgrid', 'subgrid']) })
test('a row opens its page, and the leading control is not inside the link', () => { render(<List columns={cols} rows={[a]} rowKey={(r) => r.id} rowHref={(r) => `/tasks/${r.id}`} leading={() => <button>check</button>} empty={{ title: 'x' }} />); expect(screen.getByRole('link', { name: /File sales tax/ })).toHaveAttribute('href', '/tasks/1'); expect(screen.getByRole('button', { name: 'check' }).closest('a')).toBeNull() })
test('a very long title cannot push the columns', () => { const { container } = render(<List columns={cols} rows={[{ id: '3', title: 'x'.repeat(200), due: 'Dec 13' }]} rowKey={(r) => r.id} empty={{ title: 'x' }} />); expect(container.querySelector('[data-list-cell="title"]')!.className).toMatch(/min-w-0/) })

test('it is a table: header cells are column headers, rows are rows', () => { render(<List columns={cols} rows={[a, b]} rowKey={(r) => r.id} showHeader empty={{ title: 'x' }} />); expect(screen.getByRole('table')).toBeInTheDocument(); expect(screen.getByRole('columnheader', { name: 'Due' })).toBeInTheDocument(); expect(screen.getAllByRole('row')).toHaveLength(3); expect(screen.getByRole('cell', { name: 'Oct 31' })).toBeInTheDocument() })
test('group labels are h4, never above', () => { render(<List columns={cols} rowKey={(r) => r.id} empty={{ title: 'x' }} groups={[{ key: 'o', label: 'Overdue', rows: [a], tone: 'danger' }]} />); const h = screen.getByRole('heading', { name: 'Overdue' }); expect(h.tagName).toBe('H4'); expect(h.className).toContain('text-squarage-red') })
test('the footer shows under the rows', () => { render(<List columns={cols} rows={[a]} rowKey={(r) => r.id} empty={{ title: 'x' }} footer={<span>Done (14)</span>} />); expect(screen.getByText('Done (14)')).toBeInTheDocument() })
test('roomy rows are at least 56px tall and grow, where the others are a fixed 44px', () => { const rowClass = (props: { roomy?: boolean }) => { const { container, unmount } = render(<List columns={cols} rows={[a]} rowKey={(r) => r.id} empty={{ title: 'x' }} {...props} />); const row = container.querySelector('[data-list-row]')!.className; unmount(); return row }; expect(rowClass({})).toContain('h-11'); expect(rowClass({})).not.toContain('min-h-14'); expect(rowClass({ roomy: true })).toContain('min-h-14'); expect(rowClass({ roomy: true })).not.toContain('h-11') })
test('a column with wrap is not cut with an ellipsis: its cell wraps a long word, where the others truncate', () => { const wrapCols: ListColumn<R>[] = [{ key: 'title', render: (r) => r.title }, { key: 'due', wrap: true, render: (r) => r.due }]; const { container } = render(<List columns={wrapCols} rows={[{ id: '9', title: 'x', due: '9334620845500003244033' }]} rowKey={(r) => r.id} empty={{ title: 'x' }} />); expect(container.querySelector('[data-list-cell="due"]')!.className).toContain('overflow-wrap:anywhere'); expect(container.querySelector('[data-list-cell="due"]')!.className).not.toContain('truncate') })
test('ListDemo renders no h1 and logs no errors', () => { const err = vi.spyOn(console, 'error'); render(<ListDemo />); expect(screen.queryAllByRole('heading', { level: 1 })).toHaveLength(0); expect(err).not.toHaveBeenCalled() })
test('the grid template includes the leading slot, and grouped rows are subgrids too', () => { const { container } = render(<List columns={cols} rowKey={(r) => r.id} leading={() => null} showHeader empty={{ title: 'x' }} groups={[{ key: 'o', label: 'Overdue', rows: [a] }, { key: 'w', label: 'This week', rows: [b] }]} />); expect(container.querySelector<HTMLElement>('[data-list-grid]')!.style.gridTemplateColumns).toBe('28px minmax(0,1fr) 90px'); const subs = [...container.querySelectorAll<HTMLElement>('[role=rowgroup],[role=row]')]; expect(subs).toHaveLength(8); for (const el of subs) expect(el.style.gridTemplateColumns).toBe('subgrid') })
test('footer={null} draws nothing', () => { const { container } = render(<List columns={cols} rows={[a]} rowKey={(r) => r.id} empty={{ title: 'x' }} footer={null} />); expect(container.querySelector('[data-list-footer]')).toBeNull(); expect(container.firstElementChild!.children).toHaveLength(1) })
test('a footer that is there is marked', () => { const { container } = render(<List columns={cols} rows={[a]} rowKey={(r) => r.id} empty={{ title: 'x' }} footer={<span>Done (14)</span>} />); expect(container.querySelector('[data-list-footer]')).toHaveTextContent('Done (14)') })

test('listTemplate takes a trailing slot, and keeps its two-argument form', () => { expect(listTemplate(cols, true, true)).toBe('28px minmax(0,1fr) 90px max-content'); expect(listTemplate(cols, false, true)).toBe('minmax(0,1fr) 90px max-content'); expect(listTemplate(cols, false)).toBe('minmax(0,1fr) 90px') })
test('listTemplate keeps any fractional track from widening', () => { expect(listTemplate([{ width: '2fr' }, { width: '1.5fr' }, { width: '.5fr' }, { width: '120px' }], false)).toBe('minmax(0,2fr) minmax(0,1.5fr) minmax(0,.5fr) 120px') })
test('the trailing slot is its own cell at the end, outside the row link, raised and not clipped', () => {
  const { container } = render(<List columns={cols} rows={[a]} rowKey={(r) => r.id} rowHref={(r) => `/tasks/${r.id}`} trailing={() => <button>more</button>} showHeader empty={{ title: 'x' }} />)
  expect(container.querySelector<HTMLElement>('[data-list-grid]')!.style.gridTemplateColumns).toBe('minmax(0,1fr) 90px max-content')
  const button = screen.getByRole('button', { name: 'more' })
  expect(button.closest('a')).toBeNull()
  const cell = button.closest<HTMLElement>('[role=cell]')!
  expect(cell).toHaveAttribute('data-list-trailing')
  expect(cell.parentElement!.lastElementChild).toBe(cell)
  expect(cell.className).toMatch(/\brelative\b/)
  expect(cell.className).toMatch(/\bz-10\b/)
  expect(cell.className).not.toMatch(/truncate|overflow-/)
  expect(screen.getAllByRole('columnheader')).toHaveLength(3)
})
test('in a linked row, a link in a later column sits above the row link; a button there does not', () => {
  const c: ListColumn<R>[] = [cols[0], { key: 'who', render: () => <><a href="/people/1">Ana</a><button>x</button></> }]
  const { container } = render(<List columns={c} rows={[a]} rowKey={(r) => r.id} rowHref={() => '/t'} empty={{ title: 'x' }} />)
  const cls = container.querySelector('[data-list-cell="who"]')!.className
  expect(cls).toContain('[&_a]:relative')
  expect(cls).not.toContain('[&_button]')
})
test('ListDemo has a row menu in the to-do list', () => { render(<ListDemo />); expect(screen.getAllByRole('button', { name: /^Actions: File sales tax$/ }).length).toBeGreaterThan(0) })
test('ListDemo styles nothing itself: its footer is a TextLink and its totals are numeric Text', () => { render(<ListDemo />); expect(screen.getAllByRole('link', { name: 'Done (14)' })[0].className).toContain('hover:text-squarage-green'); for (const el of screen.getAllByText('$1,280.00')) expect(el.className).toContain('tabular-nums') })

test('onRowSelect: the whole row is pressable, by click, Enter and Space', async () => {
  const onRowSelect = vi.fn()
  render(<List columns={cols} rows={[a, b]} rowKey={(r) => r.id} onRowSelect={onRowSelect} empty={{ title: 'x' }} />)
  const first = screen.getByRole('button', { name: /File sales tax/ })
  expect(first.closest('[data-list-cell="title"]')).not.toBeNull()
  await userEvent.click(first)
  expect(onRowSelect).toHaveBeenLastCalledWith(a)
  screen.getByRole('button', { name: /Print price cards/ }).focus()
  await userEvent.keyboard('{Enter}')
  expect(onRowSelect).toHaveBeenLastCalledWith(b)
  await userEvent.keyboard(' ')
  expect(onRowSelect).toHaveBeenCalledTimes(3)
  expect(screen.queryAllByRole('link')).toHaveLength(0)
})
test('onRowSelect: the leading and trailing controls work and do not select the row', async () => {
  const onRowSelect = vi.fn(), onCheck = vi.fn(), onMore = vi.fn()
  render(<List columns={cols} rows={[a]} rowKey={(r) => r.id} onRowSelect={onRowSelect} leading={() => <button onClick={onCheck}>check</button>} trailing={() => <button onClick={onMore}>more</button>} empty={{ title: 'x' }} />)
  await userEvent.click(screen.getByRole('button', { name: 'check' }))
  await userEvent.click(screen.getByRole('button', { name: 'more' }))
  expect(onCheck).toHaveBeenCalledTimes(1)
  expect(onMore).toHaveBeenCalledTimes(1)
  expect(onRowSelect).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'check' }).closest('[data-list-select]')).toBeNull()
})
test('rowHref and onRowSelect together do not typecheck', () => {
  // @ts-expect-error a row either opens a page or is selected, never both
  render(<List columns={cols} rows={[a]} rowKey={(r) => r.id} rowHref={() => '/x'} onRowSelect={() => {}} empty={{ title: 'x' }} />)
})
test('ListDemo has a list whose rows are selected', () => { render(<ListDemo />); expect(screen.getByRole('heading', { level: 2, name: 'List, rows that select' })).toBeInTheDocument() })
test('canSelect: a row it refuses is plain, with no button and no hover; the others still select', async () => {
  const onRowSelect = vi.fn()
  const { container } = render(<List columns={cols} rows={[a, b]} rowKey={(r) => r.id} onRowSelect={onRowSelect} canSelect={(r) => r.id !== '1'} leading={() => <button>check</button>} empty={{ title: 'x' }} />)
  expect(screen.queryByRole('button', { name: /File sales tax/ })).toBeNull()
  expect(screen.getByText('File sales tax').closest('[data-list-select]')).toBeNull()
  const rows = container.querySelectorAll<HTMLElement>('[data-list-row]')
  expect(rows[0].className).not.toContain('hover:bg-gray-50')
  expect(rows[1].className).toContain('hover:bg-gray-50')
  await userEvent.click(screen.getByText('File sales tax'))
  expect(onRowSelect).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: /Print price cards/ }))
  expect(onRowSelect).toHaveBeenLastCalledWith(b)
  expect(screen.getAllByRole('button', { name: 'check' })).toHaveLength(2)
})

test('markedKey tints that one row and marks it; no key marks none', () => {
  const { container, rerender } = render(<List columns={cols} rows={[a, b]} rowKey={(r) => r.id} markedKey="2" empty={{ title: 'x' }} />)
  const rows = [...container.querySelectorAll<HTMLElement>('[data-list-row]')]
  expect(rows[0]).not.toHaveAttribute('data-marked')
  expect(rows[1]).toHaveAttribute('data-marked')
  expect(rows[1].className).toContain('bg-squarage-green/10')
  rerender(<List columns={cols} rows={[a, b]} rowKey={(r) => r.id} empty={{ title: 'x' }} />)
  expect(container.querySelector('[data-marked]')).toBeNull()
})
test('ListDemo shows a row just added', () => { render(<ListDemo />); expect(screen.getByRole('heading', { level: 2, name: 'List, a row just added' })).toBeInTheDocument() })
test('ListDemo shows a cell that wraps', () => { render(<ListDemo />); expect(screen.getByRole('heading', { level: 2, name: 'List, a cell that wraps' })).toBeInTheDocument(); expect(screen.getByText('9400111899223197428490123456').closest('[role=cell]')!.className).toContain('[overflow-wrap:anywhere]') })
test('a column marked control is raised above the row link and not clipped, like the trailing slot; a plain column is neither', () => {
  const controlCols: ListColumn<R>[] = [{ key: 'title', render: (r) => r.title }, { key: 'state', control: true, render: () => <button>state</button> }, { key: 'due', align: 'right', control: true, render: (r) => <button>{r.due}</button> }, { key: 'plain', render: (r) => r.due }]
  const { container } = render(<List columns={controlCols} rows={[a]} rowKey={(r) => r.id} rowHref={(r) => `/tasks/${r.id}`} empty={{ title: 'x' }} />)
  const cell = (key: string) => container.querySelector(`[data-list-cell="${key}"]`) as HTMLElement
  for (const key of ['state', 'due']) {
    expect(cell(key).className).toMatch(/\bz-10\b/)
    expect(cell(key).className).toContain('has-[[aria-expanded=true]]:z-20')
    expect(cell(key).className).not.toContain('truncate')
    expect(cell(key).closest('a')).toBeNull()
  }
  expect(cell('due').className).toContain('justify-end')
  expect(cell('state').className).not.toContain('justify-end')
  expect(cell('plain').className).toContain('truncate')
  expect(cell('plain').className).not.toMatch(/(^| )z-10\b/)
  // it is still a cell of the table, on its own track
  expect(cell('state')).toHaveAttribute('role', 'cell')
  expect(screen.getByRole('table').style.gridTemplateColumns).toBe('minmax(0,1fr) max-content max-content max-content')
})
