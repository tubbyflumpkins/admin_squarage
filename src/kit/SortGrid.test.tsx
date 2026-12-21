import { createEvent, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import SortGrid, { type SortBox, type SortDrop } from './SortGrid'

type P = { id: string; name: string; note?: string }
const a = { id: 'a', name: 'Front', note: 'Birch' }
const b = { id: 'b', name: 'Side' }
const c = { id: 'c', name: 'Back' }
const d = { id: 'd', name: 'Oak front' }

function grid(boxes: SortBox<P>[], extra: { menu?: boolean; across?: 'place' | 'box' } = {}) {
  const onMove = vi.fn<(key: string, to: SortDrop) => void>()
  const onSelect = vi.fn<(item: P) => void>()
  const view = render(
    <SortGrid
      label="Photos"
      boxes={boxes}
      itemKey={(p) => p.id}
      photoOf={() => null}
      titleOf={(p) => p.name}
      metaOf={(p) => p.note}
      menuOf={extra.menu ? (p) => ({ label: `Move ${p.name}`, items: [{ label: 'Move earlier', onSelect: () => onMove(p.id, { box: 'x', before: null }) }] }) : undefined}
      onSelect={onSelect}
      onMove={onMove}
      across={extra.across}
    />,
  )
  const tile = (key: string) => view.container.querySelector(`[data-sort-tile="${key}"]`) as HTMLElement
  const box = (key: string) => view.container.querySelector(`[data-sort-box="${key}"]`) as HTMLElement
  return { ...view, onMove, onSelect, tile, box }
}
// jsdom has no layout: every tile is 100 wide at x 0, so a pointer at 10 is its left half and at 90 its right
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}) })
})
afterEach(() => vi.restoreAllMocks())
const transfer = () => ({ dataTransfer: { effectAllowed: '', dropEffect: '', setData: vi.fn(), setDragImage: vi.fn() } })
/** A dragover at this x. jsdom has no DragEvent, so the pointer's place is put on the event by hand. Answers false when the grid accepted it (prevented). */
function over(element: HTMLElement, x: number): boolean {
  const event = createEvent.dragOver(element, transfer())
  Object.defineProperty(event, 'clientX', { value: x })
  return fireEvent(element, event)
}

test('one box with no label is a plain grid: no heading, no box around it; the group is named', () => {
  const { box } = grid([{ key: 'all', items: [a, b] }])
  expect(screen.getByRole('group', { name: 'Photos' })).toBeInTheDocument()
  expect(screen.queryAllByRole('heading')).toHaveLength(0)
  expect(box('all').tagName).toBe('DIV')
  expect(box('all').className).toBe('')
})

test('boxes are sections named by an h4, with the mark and note beside the label; an empty box says so', () => {
  grid([
    { key: 'birch', label: 'Birch', mark: <i data-testid="mark" />, items: [a] },
    { key: 'oak', label: 'Oak', note: 'No colour on file', items: [], empty: 'No photos for Oak yet.' },
  ])
  const birch = screen.getByRole('region', { name: 'Birch' })
  expect(within(birch).getByRole('heading', { level: 4, name: 'Birch' })).toBeInTheDocument()
  expect(within(birch).getByTestId('mark')).toBeInTheDocument()
  const oak = screen.getByRole('region', { name: /Oak/ })
  expect(within(oak).getByText('No colour on file')).toBeInTheDocument()
  expect(within(oak).getByText('No photos for Oak yet.')).toBeInTheDocument()
})

test('a tile is a button named by its title and described by its meta; a press, Enter and Space select it', async () => {
  const user = userEvent.setup()
  const { onSelect } = grid([{ key: 'all', items: [a, b] }])
  const front = screen.getByRole('button', { name: 'Front' })
  expect(front).toHaveAccessibleDescription('Birch')
  expect(screen.getByRole('button', { name: 'Side' })).not.toHaveAttribute('aria-describedby')
  await user.click(front)
  front.focus()
  await user.keyboard('{Enter}')
  await user.keyboard(' ')
  expect(onSelect.mock.calls).toEqual([[a], [a], [a]])
})

test('the menu is the keyboard and touch way: its button is beside the tile, and choosing an item neither selects the tile nor is swallowed', async () => {
  const user = userEvent.setup()
  const { onMove, onSelect } = grid([{ key: 'all', items: [a, b] }], { menu: true })
  await user.click(screen.getByRole('button', { name: 'Move Side' }))
  await user.click(screen.getByRole('menuitem', { name: 'Move earlier' }))
  expect(onMove).toHaveBeenCalledWith('b', { box: 'x', before: null })
  expect(onSelect).not.toHaveBeenCalled()
  // Enter on the menu's button opens the menu, not the tile
  screen.getByRole('button', { name: 'Move Front' }).focus()
  await user.keyboard('{Enter}')
  expect(onSelect).not.toHaveBeenCalled()
})

test('dragged onto the left half of a tile it goes before it; onto the right half, before the next', () => {
  const { tile, box, onMove, container } = grid([{ key: 'all', items: [a, b, c] }])
  fireEvent.dragStart(tile('c'), transfer())
  over(tile('a'), 10)
  // a green line shows where it lands
  expect(tile('a').querySelector('[data-sort-line]')).not.toBeNull()
  expect(container.querySelectorAll('[data-sort-line]')).toHaveLength(1)
  fireEvent.drop(box('all'), transfer())
  expect(onMove).toHaveBeenLastCalledWith('c', { box: 'all', before: 'a' })
  expect(container.querySelectorAll('[data-sort-line]')).toHaveLength(0)

  fireEvent.dragStart(tile('c'), transfer())
  over(tile('a'), 90)
  fireEvent.drop(box('all'), transfer())
  expect(onMove).toHaveBeenLastCalledWith('c', { box: 'all', before: 'b' })
})

test('onto the right half of the last tile, or the empty part of the box, it goes last', () => {
  const { tile, box, onMove } = grid([{ key: 'all', items: [a, b, c] }])
  fireEvent.dragStart(tile('a'), transfer())
  over(tile('c'), 90)
  expect(tile('c').querySelector('[data-sort-line]')).not.toBeNull()
  fireEvent.drop(box('all'), transfer())
  expect(onMove).toHaveBeenLastCalledWith('a', { box: 'all', before: null })
  fireEvent.dragStart(tile('a'), transfer())
  fireEvent.dragOver(box('all'), transfer())
  fireEvent.drop(box('all'), transfer())
  expect(onMove).toHaveBeenLastCalledWith('a', { box: 'all', before: null })
  expect(onMove).toHaveBeenCalledTimes(2)
})

test('dropped where it already is, nothing is called: on itself, before the tile after it, or last when it is last', () => {
  const { tile, box, onMove } = grid([{ key: 'all', items: [a, b, c] }])
  const tries: [string, string, number][] = [['b', 'b', 10], ['b', 'b', 90], ['b', 'c', 10], ['b', 'a', 90], ['c', 'c', 90]]
  for (const [moved, onto, x] of tries) {
    fireEvent.dragStart(tile(moved), transfer())
    over(tile(onto), x)
    fireEvent.drop(box('all'), transfer())
  }
  fireEvent.dragStart(tile('c'), transfer())
  fireEvent.dragOver(box('all'), transfer())
  fireEvent.drop(box('all'), transfer())
  expect(onMove).not.toHaveBeenCalled()
})

test('into another box: before a tile of it, or last; an empty box takes it too, and the box it is over turns green', () => {
  const { tile, box, onMove } = grid([
    { key: 'birch', label: 'Birch', items: [a, b] },
    { key: 'oak', label: 'Oak', items: [d] },
    { key: 'walnut', label: 'Walnut', items: [] },
  ])
  fireEvent.dragStart(tile('a'), transfer())
  over(tile('d'), 10)
  expect(box('oak').className).toContain('border-squarage-green/60')
  expect(box('birch').className).not.toContain('border-squarage-green/60')
  fireEvent.drop(box('oak'), transfer())
  expect(onMove).toHaveBeenLastCalledWith('a', { box: 'oak', before: 'd' })
  // the same place in another box is a move: last of Oak, though it is last of Birch
  fireEvent.dragStart(tile('b'), transfer())
  fireEvent.dragOver(box('oak'), transfer())
  fireEvent.drop(box('oak'), transfer())
  expect(onMove).toHaveBeenLastCalledWith('b', { box: 'oak', before: null })
  fireEvent.dragStart(tile('a'), transfer())
  fireEvent.dragOver(box('walnut'), transfer())
  fireEvent.drop(box('walnut'), transfer())
  expect(onMove).toHaveBeenLastCalledWith('a', { box: 'walnut', before: null })
})

test('across="box": a tile from another box is dropped on the box as a whole: no line among its tiles, the box green, no place handed on; in its own box it is placed as ever', () => {
  const { tile, box, onMove, container } = grid(
    [
      { key: 'birch', label: 'Birch', items: [a, b] },
      { key: 'oak', label: 'Oak', items: [d, c] },
      { key: 'walnut', label: 'Walnut', items: [] },
    ],
    { across: 'box' },
  )
  const lines = () => container.querySelectorAll('[data-sort-line]').length
  fireEvent.dragStart(tile('a'), transfer())
  // over the left half of a tile of another box, then the right half of its last: the box, never a place
  expect(over(tile('d'), 10)).toBe(false)
  expect(box('oak').className).toContain('border-squarage-green/60')
  expect(lines()).toBe(0)
  over(tile('c'), 90)
  expect(lines()).toBe(0)
  fireEvent.drop(box('oak'), transfer())
  expect(onMove).toHaveBeenLastCalledWith('a', { box: 'oak', before: null })
  // over the box's own empty part, and an empty box, the same
  fireEvent.dragStart(tile('a'), transfer())
  fireEvent.dragOver(box('walnut'), transfer())
  expect(lines()).toBe(0)
  fireEvent.drop(box('walnut'), transfer())
  expect(onMove).toHaveBeenLastCalledWith('a', { box: 'walnut', before: null })
  // back over its own box after passing over another: a place again, with its line
  fireEvent.dragStart(tile('c'), transfer())
  over(tile('a'), 10)
  expect(lines()).toBe(0)
  over(tile('d'), 10)
  expect(lines()).toBe(1)
  fireEvent.drop(box('oak'), transfer())
  expect(onMove).toHaveBeenLastCalledWith('c', { box: 'oak', before: 'd' })
  expect(onMove).toHaveBeenCalledTimes(3)
})

test('a drop in one box never uses the place pointed at in another', () => {
  const { tile, box, onMove } = grid([{ key: 'birch', label: 'Birch', items: [a, b] }, { key: 'oak', label: 'Oak', items: [d] }])
  fireEvent.dragStart(tile('a'), transfer())
  over(tile('d'), 10)
  // let go over Birch with no dragover there first (a fast pointer)
  fireEvent.drop(box('birch'), transfer())
  expect(onMove).toHaveBeenLastCalledWith('a', { box: 'birch', before: null })
})

test('a fixed box: its tiles do not drag and it takes no drop', () => {
  const { tile, box, onMove } = grid([{ key: 'all', label: 'Every colour', items: [a, b] }, { key: 'drawing', label: 'Dimensions drawing', items: [c], fixed: true }])
  expect(tile('c')).toHaveAttribute('draggable', 'false')
  expect(tile('a')).toHaveAttribute('draggable', 'true')
  // a drag that began on its picture is stopped
  expect(fireEvent.dragStart(tile('c'), transfer())).toBe(false)
  fireEvent.dragStart(tile('a'), transfer())
  // dragover on it is not accepted (not prevented), so a browser shows no drop
  expect(over(tile('c'), 10)).toBe(true)
  expect(fireEvent.dragOver(box('drawing'), transfer())).toBe(true)
  fireEvent.drop(box('drawing'), transfer())
  expect(onMove).not.toHaveBeenCalled()
})

test('with nothing being dragged from this grid (a file from the desktop), a drop does nothing', () => {
  const { tile, box, onMove } = grid([{ key: 'all', items: [a, b] }])
  expect(over(tile('a'), 10)).toBe(true)
  fireEvent.drop(box('all'), transfer())
  expect(onMove).not.toHaveBeenCalled()
})

test('a drag given up (dragend with no drop) clears the line, and the next drop is not this one', () => {
  const { tile, box, onMove, container } = grid([{ key: 'all', items: [a, b, c] }])
  fireEvent.dragStart(tile('c'), transfer())
  over(tile('a'), 10)
  fireEvent.dragEnd(tile('c'), transfer())
  expect(container.querySelectorAll('[data-sort-line]')).toHaveLength(0)
  fireEvent.drop(box('all'), transfer())
  expect(onMove).not.toHaveBeenCalled()
})

test('the drag carries data (Firefox starts none without) and the whole tile as its picture', () => {
  const { tile } = grid([{ key: 'all', items: [a, b] }])
  const t = transfer()
  fireEvent.dragStart(tile('a'), t)
  expect(t.dataTransfer.setData).toHaveBeenCalledWith('text/plain', 'Front')
  expect(t.dataTransfer.setDragImage).toHaveBeenCalledWith(tile('a'), expect.any(Number), expect.any(Number))
})
