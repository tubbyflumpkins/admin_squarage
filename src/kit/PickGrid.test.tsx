import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import PickGrid from './PickGrid'
import ListDemo from './demos/ListDemo'

beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }))
afterEach(() => vi.unstubAllGlobals())

type Design = { id: string; name: string; size: string; thumb: string | null }
const designs: Design[] = [
  { id: 'd1', name: 'Tall shelf', size: '36 by 72', thumb: '/images/kit/shelf.svg' },
  { id: 'd2', name: 'Low table', size: '48 by 18', thumb: null },
  { id: 'd3', name: 'Stool', size: '14 by 18', thumb: 'javascript:alert(1)' },
]

function Picker({ onSelect }: { onSelect: (d: Design) => void }) {
  const [selected, setSelected] = useState<string | null>('d1')
  return (
    <PickGrid
      label="Labs designs"
      items={designs}
      itemKey={(d) => d.id}
      photoOf={(d) => d.thumb}
      titleOf={(d) => d.name}
      metaOf={(d) => d.size}
      selected={selected}
      onSelect={(d) => {
        setSelected(d.id)
        onSelect(d)
      }}
      empty={{ title: 'No designs yet.' }}
    />
  )
}

test('PickGrid is a named group of buttons, one per item, the selected one pressed', () => {
  render(<Picker onSelect={() => {}} />)
  const group = screen.getByRole('group', { name: 'Labs designs' })
  const buttons = screen.getAllByRole('button')
  expect(buttons).toHaveLength(3)
  expect(group).toContainElement(buttons[0])
  expect(screen.getByRole('button', { name: 'Tall shelf' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('button', { name: 'Low table' })).toHaveAttribute('aria-pressed', 'false')
  // a tile is named by its title and described by its meta; its thumbnail is decorative and drawn to fit
  expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-pressed') !== null)).toEqual([true, true, true])
  expect(screen.getByRole('button', { name: 'Tall shelf' })).toHaveAccessibleDescription('36 by 72')
  const img = screen.getByRole('button', { name: 'Tall shelf' }).querySelector('img')!
  expect(img).toHaveAttribute('alt', '')
  expect(img.className.split(/\s+/)).toContain('object-contain')
  // a refused thumbnail is never loaded
  expect(screen.getByRole('button', { name: 'Stool' }).querySelector('img')).toBeNull()
})

test('PickGrid selects with a click, Enter and Space, and reports the item', async () => {
  const onSelect = vi.fn()
  render(<Picker onSelect={onSelect} />)
  await userEvent.click(screen.getByRole('button', { name: 'Low table' }))
  expect(onSelect).toHaveBeenLastCalledWith(designs[1])
  expect(screen.getByRole('button', { name: 'Low table' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('button', { name: 'Tall shelf' })).toHaveAttribute('aria-pressed', 'false')
  screen.getByRole('button', { name: 'Stool' }).focus()
  await userEvent.keyboard('{Enter}')
  expect(onSelect).toHaveBeenLastCalledWith(designs[2])
  screen.getByRole('button', { name: 'Tall shelf' }).focus()
  await userEvent.keyboard(' ')
  expect(onSelect).toHaveBeenLastCalledWith(designs[0])
  expect(onSelect).toHaveBeenCalledTimes(3)
})

test('PickGrid: every tile is reached by Tab, and the left and right arrows move between tiles without selecting', async () => {
  const onSelect = vi.fn()
  render(<Picker onSelect={onSelect} />)
  const [a, b, c] = screen.getAllByRole('button')
  await userEvent.tab()
  expect(a).toHaveFocus()
  await userEvent.tab()
  expect(b).toHaveFocus()
  await userEvent.keyboard('{ArrowRight}')
  expect(c).toHaveFocus()
  await userEvent.keyboard('{ArrowRight}')
  expect(c).toHaveFocus()
  await userEvent.keyboard('{ArrowLeft}{ArrowLeft}')
  expect(a).toHaveFocus()
  await userEvent.keyboard('{ArrowLeft}')
  expect(a).toHaveFocus()
  expect(onSelect).not.toHaveBeenCalled()
})

test('PickGrid with no items shows its empty state', () => {
  render(
    <PickGrid label="Products" items={[]} itemKey={(d: Design) => d.id} photoOf={(d) => d.thumb} titleOf={(d) => d.name} selected={null} onSelect={() => {}} empty={{ title: 'No products yet.', hint: 'Add one on the Products page.' }} />,
  )
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.getByText('No products yet.')).toBeInTheDocument()
})

test('ListDemo shows PickGrid', () => {
  render(<ListDemo />)
  expect(screen.getByRole('heading', { level: 2, name: 'Pick grid' })).toBeInTheDocument()
})
