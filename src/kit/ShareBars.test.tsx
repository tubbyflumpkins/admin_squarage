import { render, screen } from '@testing-library/react'
import { formatMoney } from './money'
import ShareBars from './ShareBars'
import DisplayDemo from './demos/DisplayDemo'

test('each row is a named list item, its bar sized against the largest, zero drawing none', () => {
  const { container } = render(
    <ShareBars
      label="Money out by category"
      rows={[
        { label: 'Materials', value: 40000 },
        { label: 'Tools', value: 10000 },
        { label: 'Snacks', value: 0 },
      ]}
      format={formatMoney}
    />,
  )
  expect(screen.getByRole('list', { name: 'Money out by category' })).toBeInTheDocument()
  expect(screen.getAllByRole('listitem').map((li) => li.getAttribute('aria-label'))).toEqual(['Materials: $400', 'Tools: $100', 'Snacks: $0'])
  const bars = [...container.querySelectorAll<HTMLElement>('[data-bar]')]
  expect(bars.map((b) => b.style.width)).toEqual(['100%', '25%', '0%'])
  expect(bars[1].style.minWidth).toBe('2px')
})

test('no rows at all draws an empty list without failing', () => {
  render(<ShareBars label="Nothing" rows={[]} format={formatMoney} />)
  expect(screen.queryAllByRole('listitem')).toHaveLength(0)
})

test('DisplayDemo shows share bars', () => {
  // jsdom has no ResizeObserver; the demo's AnimatedLogo measures itself with one
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  render(<DisplayDemo />)
  expect(screen.getByRole('heading', { level: 2, name: 'Share bars' })).toBeInTheDocument()
  vi.unstubAllGlobals()
})
