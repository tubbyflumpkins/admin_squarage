import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import OfficeError from './(office)/error'
import NotFound from './not-found'

test('the office error page has one h1, offers Try again, and never prints the error', async () => {
  const reset = vi.fn()
  render(<OfficeError error={Object.assign(new Error('connection to db.internal refused'), { digest: 'abc' })} reset={reset} />)
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  expect(screen.getByText('Something went wrong')).toBeInTheDocument()
  expect(document.body.textContent).not.toMatch(/db\.internal|refused|abc/)
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(reset).toHaveBeenCalledTimes(1)
})

test('the not-found page has one h1 and a link home', () => {
  render(<NotFound />)
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Page not found')
  expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/')
})
