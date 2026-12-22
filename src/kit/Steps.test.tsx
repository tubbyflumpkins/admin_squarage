import { fireEvent, render, screen, within } from '@testing-library/react'
import Steps from './Steps'

const steps = [
  { key: 'placed', label: 'Placed', note: 'Dec 5' },
  { key: 'in_production', label: 'In production', note: 'Dec 8' },
  { key: 'built', label: 'Built' },
  { key: 'shipped', label: 'Shipped' },
] as const

test('Steps is an ordered list named for what it shows: each step in order with its note, the one it stands at said so', () => {
  render(<Steps label="Where the order stands" steps={steps} current="in_production" />)
  const list = screen.getByRole('list', { name: 'Where the order stands' })
  const items = within(list).getAllByRole('listitem')
  expect(items.map((item) => item.textContent)).toEqual(['PlacedDec 5', 'In productionDec 8', 'Built', 'Shipped'])
  expect(items.map((item) => item.getAttribute('aria-current'))).toEqual([null, 'step', null, null])
  // Showing only: nothing to press
  expect(screen.queryAllByRole('button')).toEqual([])
})

test('Steps draws the step it stands at and every one before it green, and the rest quiet', () => {
  render(<Steps label="Status" steps={steps} current="in_production" />)
  const names = ['Placed', 'In production', 'Built', 'Shipped'].map((name) => screen.getByText(name))
  expect(names.map((name) => name.className.includes('text-squarage-black/60'))).toEqual([false, false, true, true])
  const dots = names.map((name) => name.previousElementSibling as HTMLElement)
  expect(dots.map((dot) => dot.className.includes('bg-squarage-green'))).toEqual([true, true, false, false])
  // An earlier step carries a tick; the one it stands at a ring
  expect(dots.map((dot) => dot.querySelector('svg') !== null)).toEqual([true, false, false, false])
  expect(dots.map((dot) => dot.className.includes('ring-4'))).toEqual([false, true, false, false])
})

test('Steps standing at none draws every step quiet', () => {
  render(<Steps label="Status" steps={steps} current={null} />)
  expect(screen.getAllByRole('listitem').map((item) => item.getAttribute('aria-current'))).toEqual([null, null, null, null])
  expect((screen.getByText('Placed').previousElementSibling as HTMLElement).className).not.toContain('bg-squarage-green')
})

test('Steps with onPick makes each step a button named for the step alone, the current one said so, and hands on the key pressed', () => {
  const onPick = vi.fn()
  render(<Steps label="Status" steps={steps} current="in_production" onPick={onPick} />)
  const buttons = screen.getAllByRole('button')
  expect(buttons.map((button) => button.textContent)).toEqual(['Placed', 'In production', 'Built', 'Shipped'])
  expect(buttons.map((button) => button.getAttribute('aria-current'))).toEqual([null, 'step', null, null])
  // The note stays beside the button, never in its name
  expect(screen.getByRole('button', { name: 'Placed' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Built' }))
  fireEvent.click(screen.getByRole('button', { name: 'Placed' }))
  expect(onPick.mock.calls).toEqual([['built'], ['placed']])
})

test('Steps disabled holds every button: said to be disabled and deaf to a press, but still where the keyboard is', () => {
  const onPick = vi.fn()
  const view = render(<Steps label="Status" steps={steps} current="placed" onPick={onPick} />)
  const built = screen.getByRole('button', { name: 'Built' })
  built.focus()
  view.rerender(<Steps label="Status" steps={steps} current="placed" onPick={onPick} disabled />)
  for (const button of screen.getAllByRole('button')) {
    expect(button).toHaveAttribute('aria-disabled', 'true')
    // not the disabled attribute: that would drop the keyboard's place to the page
    expect((button as HTMLButtonElement).disabled).toBe(false)
  }
  expect(built).toHaveFocus()
  fireEvent.click(built)
  expect(onPick).not.toHaveBeenCalled()
  view.rerender(<Steps label="Status" steps={steps} current="placed" onPick={onPick} />)
  for (const button of screen.getAllByRole('button')) expect(button).not.toHaveAttribute('aria-disabled')
  fireEvent.click(built)
  expect(onPick).toHaveBeenCalledWith('built')
})

test('Steps tells a screen reader which steps are done, as a description: a step\'s name and text stay the step alone', () => {
  const view = render(<Steps label="Status" steps={steps} current="built" onPick={() => {}} />)
  const buttons = screen.getAllByRole('button')
  expect(buttons.map((button) => button.getAttribute('aria-description'))).toEqual(['Done', 'Done', null, null])
  expect(buttons.map((button) => button.textContent)).toEqual(['Placed', 'In production', 'Built', 'Shipped'])
  // The showing kind says it on the list item
  view.rerender(<Steps label="Status" steps={steps} current="built" />)
  expect(screen.getAllByRole('listitem').map((item) => item.getAttribute('aria-description'))).toEqual(['Done', 'Done', null, null])
})
