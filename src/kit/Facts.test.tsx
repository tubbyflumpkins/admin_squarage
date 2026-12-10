import { render, screen } from '@testing-library/react'
import Facts from './Facts'

test('Facts is a description list: each label a term, each value its description, in order', () => {
  render(<Facts rows={[{ label: 'Email', value: 'sarah@example.com' }, { label: 'Delivery', value: <span>Pickup</span> }]} />)
  const terms = screen.getAllByRole('term').map((t) => t.textContent)
  const values = screen.getAllByRole('definition').map((d) => d.textContent)
  expect(terms).toEqual(['Email', 'Delivery'])
  expect(values).toEqual(['sarah@example.com', 'Pickup'])
})

test('Facts keeps the line breaks a value was typed with, such as an address', () => {
  render(<Facts rows={[{ label: 'Address', value: '12 Main St\nPortland' }]} />)
  expect(screen.getByRole('definition').className).toContain('whitespace-pre-line')
})

test('Facts labels are quiet and values plain', () => {
  render(<Facts rows={[{ label: 'Total', value: '$1,040.50' }]} />)
  expect(screen.getByRole('term').className).toContain('text-squarage-black/60')
  expect(screen.getByRole('definition').className).toContain('text-squarage-black')
})
