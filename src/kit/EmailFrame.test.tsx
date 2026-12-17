import { render, screen } from '@testing-library/react'
import DisplayDemo from './demos/DisplayDemo'
import EmailFrame from './EmailFrame'
import Pager from './Pager'

beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }))
afterEach(() => vi.unstubAllGlobals())

test('EmailFrame shows the document in a sandbox that allows nothing, as wide as a phone or a desktop reader', () => {
  const { rerender } = render(<EmailFrame title="Order confirmation" html="<p>Hi</p>" width="phone" />)
  const frame = screen.getByTitle('Order confirmation') as HTMLIFrameElement
  expect(frame.getAttribute('sandbox')).toBe('')
  expect(frame.getAttribute('srcdoc')).toBe('<p>Hi</p>')
  expect(frame.style.width).toBe('390px')
  rerender(<EmailFrame title="Order confirmation" html="<p>Hi</p>" />)
  expect((screen.getByTitle('Order confirmation') as HTMLIFrameElement).style.width).toBe('680px')
})

test('Pager: nothing for one page; Newer and Older as links, the end one drawn disabled', () => {
  const { container, rerender } = render(<Pager label="Sent" page={1} pages={1} hrefFor={(n) => `/x?p=${n}`} />)
  expect(container).toBeEmptyDOMElement()
  rerender(<Pager label="Sent" page={1} pages={3} hrefFor={(n) => `/x?p=${n}`} />)
  expect(screen.getByText('Page 1 of 3')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Newer' })).toBeDisabled()
  expect(screen.getByRole('link', { name: 'Older' })).toHaveAttribute('href', '/x?p=2')
  rerender(<Pager label="Sent" page={3} pages={3} hrefFor={(n) => `/x?p=${n}`} />)
  expect(screen.getByRole('link', { name: 'Newer' })).toHaveAttribute('href', '/x?p=2')
  expect(screen.getByRole('button', { name: 'Older' })).toBeDisabled()
})

test('DisplayDemo shows both', () => {
  render(<DisplayDemo />)
  expect(screen.getByRole('heading', { level: 2, name: 'EmailFrame' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { level: 2, name: 'Pager' })).toBeInTheDocument()
})
