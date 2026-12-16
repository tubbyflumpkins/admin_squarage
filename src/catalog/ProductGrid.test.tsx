import { render, screen } from '@testing-library/react'
import type { ProductSummary } from './catalog'
import ProductGrid from './ProductGrid'

const product = (id: string, title: string, over: Partial<ProductSummary> = {}): ProductSummary => ({
  id,
  handle: id,
  title,
  collectionTitle: null,
  onWebsite: true,
  leadPhoto: null,
  variantCount: 1,
  prices: [45000],
  ...over,
})

test('with no shipping states a card is as it was: its title and price', () => {
  render(<ProductGrid products={[product('a', 'Chuck')]} empty={{ title: 'None' }} />)
  expect(screen.getByRole('link', { name: 'Chuck' })).toHaveAccessibleDescription('$450')
})

test('each card says how it ships, quietly; only not set has a colour', () => {
  const states = new Map([
    ['a', 'parcel'],
    ['b', 'freight'],
    ['c', 'not_set'],
    ['d', 'mixed'],
  ] as const)
  render(<ProductGrid products={[product('a', 'Chuck'), product('b', 'Harper'), product('c', 'Holly'), product('d', 'Rack')]} empty={{ title: 'None' }} shipping={states} />)
  expect(screen.getByRole('link', { name: 'Chuck' })).toHaveAccessibleDescription('$450 Boxes')
  expect(screen.getByRole('link', { name: 'Harper' })).toHaveAccessibleDescription('$450 Freight')
  expect(screen.getByRole('link', { name: 'Holly' })).toHaveAccessibleDescription('$450 Shipping not set')
  expect(screen.getByRole('link', { name: 'Rack' })).toHaveAccessibleDescription('$450 Boxes and freight')
  expect(screen.getByText('Shipping not set').className).toContain('text-squarage-orange')
  expect(screen.getByText('Boxes').className).not.toContain('orange')
})

test('a product the states do not know says nothing about shipping', () => {
  render(<ProductGrid products={[product('z', 'Odd')]} empty={{ title: 'None' }} shipping={new Map()} />)
  expect(screen.getByRole('link', { name: 'Odd' })).toHaveAccessibleDescription('$450')
})
