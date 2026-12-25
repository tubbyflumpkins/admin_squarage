import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { clearVariantShipping, saveProductShipping } from './setupActions'
import type { CardProduct } from './shippingDraft'
import ShippingCard from './ShippingCard'
import { TOO_BIG } from './shippingSetup'

vi.mock('./setupActions', () => ({ saveProductShipping: vi.fn(), clearVariantShipping: vi.fn() }))

const box = (lengthIn: number, widthIn: number, heightIn: number, weightLb: number) => ({ lengthIn, widthIn, heightIn, weightLb })
const parcel = (...boxes: ReturnType<typeof box>[]) => ({ kind: 'parcel' as const, boxes })
const v = (id: string, optionValues: string[], shipping: unknown = null, weightLb: number | null = 25) => ({ id, optionValues, shipping, weightLb })

const rackVariants = [v('1', ['Birch', 'Small']), v('2', ['Birch', 'Large'], null, 45), v('3', ['Oak', 'Small']), v('4', ['Oak', 'Large'], null, 45)]
const rack = (over: Partial<CardProduct> = {}): CardProduct => ({ optionNames: ['Color', 'Size'], shipping: null, sizeText: '', variants: rackVariants, ...over })
const chair = (over: Partial<CardProduct> = {}): CardProduct => ({
  optionNames: ['Color'],
  shipping: null,
  sizeText: '28 x 18 x 29 inches ',
  variants: [v('c1', ['Rose']), v('c2', ['Sky'])],
  ...over,
})

const draw = (product: CardProduct) => render(<ShippingCard productId="p1" product={product} />)
const field = (box: HTMLElement | null, label: string) => within(box ?? document.body).getByLabelText(new RegExp(`^${label}, `))
const boxNumber = (n: number) => screen.getAllByText(new RegExp(`^Box ${n}$`))[0].parentElement!.parentElement!

beforeEach(() => {
  vi.mocked(saveProductShipping).mockReset().mockResolvedValue({ ok: true, data: undefined })
  vi.mocked(clearVariantShipping).mockReset().mockResolvedValue({ ok: true, data: undefined })
})

test('a product never set says Not set and has no save until Boxes or Freight is picked', async () => {
  draw(chair())
  expect(screen.getByText("Not set. This product can't be bought on the website until shipping is set.")).toBeInTheDocument()
  expect(screen.getAllByText('Not set')).toHaveLength(1)
  expect(screen.getByRole('button', { name: 'Boxes' })).toHaveAttribute('aria-pressed', 'false')
  expect(screen.getByRole('button', { name: 'Freight' })).toHaveAttribute('aria-pressed', 'false')
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
})

test('Boxes opens the suggestion with its banner; saving sends the typed boxes as numbers', async () => {
  draw(chair())
  await userEvent.click(screen.getByRole('button', { name: 'Boxes' }))
  expect(screen.getByText('From Shopify: the weight, and the size of the piece plus 2 in a side. Shopify never had box sizes. Check before you save.')).toBeInTheDocument()
  const first = boxNumber(1)
  expect(field(first, 'Length')).toHaveValue('30')
  expect(field(first, 'Width')).toHaveValue('20')
  expect(field(first, 'Height')).toHaveValue('31')
  expect(field(first, 'Weight')).toHaveValue('25')
  expect(screen.getByText('Ships as 1 box, 25 lb. Each one a customer buys ships as this box.')).toBeInTheDocument()
  expect(saveProductShipping).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(vi.mocked(saveProductShipping).mock.calls).toEqual([[{ id: 'p1', kind: 'parcel', differBy: null, groups: [{ value: null, boxes: [box(30, 20, 31, 25)] }] }]])
  expect(await screen.findByText('Saved')).toBeInTheDocument()
})

test('a size that is not plain leaves the sides blank, and the weight is the only thing the banner stands on', async () => {
  draw(chair({ sizeText: '45L x 24H x 10D' }))
  await userEvent.click(screen.getByRole('button', { name: 'Boxes' }))
  expect(field(boxNumber(1), 'Length')).toHaveValue('')
  expect(field(boxNumber(1), 'Weight')).toHaveValue('25')
  // Saving with blanks says which, and sends nothing
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(screen.getByText('Enter the length.')).toBeInTheDocument()
  expect(saveProductShipping).not.toHaveBeenCalled()
})

test('a box past the carriers is told under that box at once, and cannot be saved; Freight is the way out', async () => {
  draw(chair({ shipping: parcel(box(20, 10, 8, 12)) }))
  expect(screen.queryByText(/From Shopify/)).toBeNull()
  const first = boxNumber(1)
  await userEvent.clear(field(first, 'Length'))
  await userEvent.type(field(first, 'Length'), '120')
  expect(screen.getByText(TOO_BIG)).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(saveProductShipping).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Freight' }))
  expect(screen.queryByText(TOO_BIG)).toBeNull()
})

test('a suggestion the limit refuses still opens, with its message', async () => {
  draw(chair({ sizeText: '75 x 75 x 10 in', variants: [v('c1', ['Walnut'], null, 60)] }))
  await userEvent.click(screen.getByRole('button', { name: 'Boxes' }))
  expect(field(boxNumber(1), 'Length')).toHaveValue('77')
  expect(screen.getByText(TOO_BIG)).toBeInTheDocument()
})

test('boxes are added and removed; the first of several can be removed, the last cannot', async () => {
  draw(chair({ shipping: parcel(box(20, 10, 8, 30)) }))
  expect(screen.queryByRole('button', { name: /Remove box/ })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Add a box' }))
  expect(screen.getAllByRole('button', { name: /^Remove box/ })).toHaveLength(2)
  await userEvent.type(field(boxNumber(2), 'Weight'), '40')
  expect(screen.getByText(/^Ships as 2 boxes\b/)).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Remove box 1' }))
  expect(screen.queryByRole('button', { name: /Remove box/ })).toBeNull()
  expect(field(boxNumber(1), 'Weight')).toHaveValue('40')
})

test('ten boxes is the most', async () => {
  draw(chair({ shipping: parcel(...Array.from({ length: 10 }, () => box(1, 1, 1, 1))) }))
  expect(screen.getByRole('button', { name: 'Add a box' })).toBeDisabled()
})

test('Freight takes a price in dollars and saves it as cents, for the whole product', async () => {
  draw(chair())
  await userEvent.click(screen.getByRole('button', { name: 'Freight' }))
  expect(screen.getByText('Charged once for each one a customer buys. No carrier price is looked up.')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(screen.getByText('Enter the price.')).toBeInTheDocument()
  expect(saveProductShipping).not.toHaveBeenCalled()
  await userEvent.type(screen.getByLabelText('Freight price, each'), '350.50')
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(vi.mocked(saveProductShipping).mock.calls).toEqual([[{ id: 'p1', kind: 'freight', priceCents: 35050 }]])
})

test('a freight price of $0 is allowed and says so', async () => {
  draw(chair())
  await userEvent.click(screen.getByRole('button', { name: 'Freight' }))
  expect(screen.queryByText('Freight is free for this product.')).toBeNull()
  await userEvent.type(screen.getByLabelText('Freight price, each'), '0')
  expect(screen.getByText('Freight is free for this product.')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(vi.mocked(saveProductShipping).mock.calls).toEqual([[{ id: 'p1', kind: 'freight', priceCents: 0 }]])
})

test('each measure is named with its unit for a screen reader', () => {
  draw(chair({ shipping: parcel(box(20, 10, 8, 12)) }))
  for (const name of ['Length, inches', 'Width, inches', 'Height, inches', 'Weight, pounds']) expect(screen.getByLabelText(name)).toBeInTheDocument()
})

test('stored freight opens as freight, and its pill says so', () => {
  draw(chair({ shipping: { kind: 'freight', priceCents: 35000 } }))
  expect(screen.getByLabelText('Freight price, each')).toHaveValue('$350')
  expect(screen.getAllByText('Freight').length).toBeGreaterThan(1)
})

describe('boxes that differ by an option', () => {
  test('only options with more than one value are offered, and the first pick gives each value the boxes showing', async () => {
    draw(rack({ shipping: parcel(box(20, 10, 8, 12)) }))
    const select = screen.getByLabelText('Which boxes')
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Same boxes for every variant', 'Boxes differ by: Color', 'Boxes differ by: Size'])
    await userEvent.selectOptions(select, 'Boxes differ by: Size')
    expect(screen.getByRole('group', { name: 'Small' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Large' })).toBeInTheDocument()
    expect(field(screen.getByRole('group', { name: 'Large' }), 'Length')).toHaveValue('20')
    // each value its own list
    await userEvent.clear(within(screen.getByRole('group', { name: 'Large' })).getByLabelText(/^Length, /))
    await userEvent.type(within(screen.getByRole('group', { name: 'Large' })).getByLabelText(/^Length, /), '30')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(vi.mocked(saveProductShipping).mock.calls[0][0]).toEqual({
      id: 'p1',
      kind: 'parcel',
      differBy: 1,
      groups: [
        { value: 'Small', boxes: [box(20, 10, 8, 12)] },
        { value: 'Large', boxes: [box(30, 10, 8, 12)] },
      ],
    })
  })

  test('a product with one value of each option has nothing to differ by', () => {
    draw(chair({ shipping: parcel(box(20, 10, 8, 12)), variants: [v('c1', ['Rose'])] }))
    expect(screen.queryByLabelText('Which boxes')).toBeNull()
  })

  test('stored lists open by their option, and going back to the same boxes saves the first value as one list', async () => {
    const variants = [
      v('1', ['Birch', 'Small'], parcel(box(1, 1, 1, 1))),
      v('2', ['Birch', 'Large'], parcel(box(2, 2, 2, 2))),
      v('3', ['Oak', 'Small'], parcel(box(1, 1, 1, 1))),
      v('4', ['Oak', 'Large'], parcel(box(2, 2, 2, 2))),
    ]
    draw(rack({ shipping: parcel(box(1, 1, 1, 1)), variants }))
    expect(screen.getByLabelText('Which boxes')).toHaveValue('1')
    expect(field(screen.getByRole('group', { name: 'Large' }), 'Length')).toHaveValue('2')
    await userEvent.selectOptions(screen.getByLabelText('Which boxes'), 'Same boxes for every variant')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(vi.mocked(saveProductShipping).mock.calls[0][0]).toEqual({ id: 'p1', kind: 'parcel', differBy: null, groups: [{ value: null, boxes: [box(1, 1, 1, 1)] }] })
  })

  test('the Shoe Rack suggestion opens by Size with each size its weight', async () => {
    draw(rack())
    await userEvent.click(screen.getByRole('button', { name: 'Boxes' }))
    expect(screen.getByLabelText('Which boxes')).toHaveValue('1')
    expect(field(screen.getByRole('group', { name: 'Small' }), 'Weight')).toHaveValue('25')
    expect(field(screen.getByRole('group', { name: 'Large' }), 'Weight')).toHaveValue('45')
  })
})

describe('a product set by hand', () => {
  const byHand = rack({
    shipping: parcel(box(1, 1, 1, 1)),
    variants: [v('1', ['Birch', 'Small'], parcel(box(1, 1, 1, 1))), v('2', ['Birch', 'Large'], parcel(box(2, 2, 2, 2))), v('3', ['Oak', 'Small'], parcel(box(2, 2, 2, 2))), v('4', ['Oak', 'Large'], parcel(box(1, 1, 1, 1)))],
  })

  test('is shown, each variant told, and cannot be edited', () => {
    draw(byHand)
    expect(screen.getAllByText('Set by hand').length).toBeGreaterThan(0)
    expect(screen.getByText('Birch / Small')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(screen.queryByLabelText(/^Length, /)).toBeNull()
  })

  test('Start over asks first, then clears', async () => {
    draw(byHand)
    await userEvent.click(screen.getByRole('button', { name: 'Start over' }))
    expect(clearVariantShipping).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Clear them all?' }))
    expect(vi.mocked(clearVariantShipping).mock.calls).toEqual([[{ id: 'p1' }]])
  })
})

test('a refused save shows its message and no Saved', async () => {
  vi.mocked(saveProductShipping).mockResolvedValue({ ok: false, message: 'The options have changed. Close this and look again.' })
  draw(chair({ shipping: parcel(box(20, 10, 8, 12)) }))
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('The options have changed. Close this and look again.')).toBeInTheDocument()
  expect(screen.queryByText('Saved')).toBeNull()
})

test('Saved goes away when anything is edited', async () => {
  draw(chair({ shipping: parcel(box(20, 10, 8, 12)) }))
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('Saved')).toBeInTheDocument()
  await userEvent.type(field(boxNumber(1), 'Weight'), '1')
  expect(screen.queryByText('Saved')).toBeNull()
})

test('a refusal stays when the page refreshes under the card and the form opens afresh', async () => {
  vi.mocked(saveProductShipping).mockResolvedValue({ ok: false, message: 'The options have changed. Close this and look again.' })
  const start = chair({ shipping: parcel(box(20, 10, 8, 12)) })
  const { rerender } = draw(start)
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('The options have changed. Close this and look again.')).toBeInTheDocument()
  // the refresh brings a variant that was not there
  rerender(<ShippingCard productId="p1" product={{ ...start, variants: [...start.variants, v('c3', ['Mint'])] }} />)
  expect(screen.getByText('The options have changed. Close this and look again.')).toBeInTheDocument()
  // typing in the fresh form clears it
  await userEvent.type(field(boxNumber(1), 'Weight'), '1')
  expect(screen.queryByText('The options have changed. Close this and look again.')).toBeNull()
})

describe('where a box is bought', () => {
  const url = 'https://www.uline.com/Product/Detail/S-19096/Corrugated-Boxes-200-Test/48-x-12-x-6-Long-Corrugated-Boxes'

  test('a box with a link shows it by name, opening in a new tab, and a save keeps it', async () => {
    draw(chair({ shipping: { kind: 'parcel', boxes: [{ ...box(48, 12, 6, 30), buyUrl: url }] } }))
    const link = screen.getByRole('link', { name: /Uline S-19096, 48 x 12 x 6 Long Corrugated Boxes/ })
    expect(link).toHaveAttribute('href', url)
    expect(link).toHaveAttribute('target', '_blank')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(vi.mocked(saveProductShipping).mock.calls).toEqual([[{ id: 'p1', kind: 'parcel', differBy: null, groups: [{ value: null, boxes: [{ ...box(48, 12, 6, 30), buyUrl: url }] }] }]])
  })

  test('one is added by pasting it; a bad one is said on save and nothing is sent', async () => {
    draw(chair({ shipping: parcel(box(48, 12, 6, 30)) }))
    expect(screen.queryByRole('link')).toBeNull()
    const typed = screen.getByLabelText('Link to buy this box (optional)')
    await userEvent.type(typed, 'uline.com')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByText('The link must start with https://.')).toBeInTheDocument()
    expect(saveProductShipping).not.toHaveBeenCalled()
    await userEvent.clear(typed)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(vi.mocked(saveProductShipping).mock.calls).toEqual([[{ id: 'p1', kind: 'parcel', differBy: null, groups: [{ value: null, boxes: [box(48, 12, 6, 30)] }] }]])
  })
})

test('boxes that differ by an option: each value shows its own box link', () => {
  const url = 'https://www.uline.com/Product/Detail/S-14224/Moving-Boxes/18-x-6-x-45-275-lb-FOL-Side-Loading-Corrugated-Guitar-Boxes'
  const boxed = (weightLb: number) => ({ kind: 'parcel' as const, boxes: [{ ...box(46.2, 18.5, 6.5, weightLb), buyUrl: url }] })
  const sizes = [['Small', 31], ['Medium', 40], ['Large', 49]] as const
  const variants = ['Birch', 'Oak'].flatMap((finish) => sizes.map(([size, weight]) => v(`${finish} ${size}`, [finish, size], boxed(weight))))
  draw(rack({ shipping: boxed(31), variants }))
  const links = screen.getAllByRole('link', { name: /^Uline S-14224, 18 x 6 x 45/ })
  expect(links).toHaveLength(3)
  for (const link of links) expect(link).toHaveAttribute('href', url)
})
