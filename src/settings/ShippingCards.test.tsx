import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ToastProvider } from '@/kit/Toast'
import { saveLocalDelivery, saveShipFrom, saveShippingHandling } from './actions'
import HandlingCard from './HandlingCard'
import LocalDeliveryCard from './LocalDeliveryCard'
import ShipFromCard from './ShipFromCard'
import type { ShipFrom } from './shippingValues'

vi.mock('./actions', () => ({ saveShipFrom: vi.fn(), saveLocalDelivery: vi.fn(), saveShippingHandling: vi.fn() }))

// A made-up address, as every test uses
const studio: ShipFrom = { name: 'Test Studio', street1: '1 Test St', street2: '', city: 'Los Angeles', state: 'CA', zip: '90012', phone: '555-0100' }

const wrap = (node: React.ReactNode) => render(<ToastProvider>{node}</ToastProvider>)

beforeEach(() => {
  for (const action of [saveShipFrom, saveLocalDelivery, saveShippingHandling]) vi.mocked(action).mockReset().mockResolvedValue({ ok: true, data: undefined })
})

describe('Ships from', () => {
  test('until it is saved it says so, and nothing is filled in', () => {
    wrap(<ShipFromCard shipFrom={null} />)
    expect(screen.getByText('Not set. Carrier prices and local delivery need this.')).toBeInTheDocument()
    for (const label of ['Business name', 'Street', 'Line 2', 'City', 'ZIP', 'Phone']) expect(screen.getByLabelText(label)).toHaveValue('')
    expect(screen.getByLabelText('State')).toHaveValue('')
  })

  test('the state is a pick from the states and DC', () => {
    wrap(<ShipFromCard shipFrom={null} />)
    const options = within(screen.getByLabelText('State')).getAllByRole('option')
    expect(options).toHaveLength(52)
    expect(options.map((o) => o.textContent)).toContain('District of Columbia (DC)')
  })

  test('saving sends the fields as typed (the email is left out when not typed) and says so', async () => {
    wrap(<ShipFromCard shipFrom={null} />)
    await userEvent.type(screen.getByLabelText('Business name'), 'Test Studio')
    await userEvent.type(screen.getByLabelText('Street'), '1 Test St')
    await userEvent.type(screen.getByLabelText('City'), 'Los Angeles')
    await userEvent.selectOptions(screen.getByLabelText('State'), 'CA')
    await userEvent.type(screen.getByLabelText('ZIP'), '90012')
    await userEvent.type(screen.getByLabelText('Phone'), '555-0100')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(vi.mocked(saveShipFrom).mock.calls).toEqual([[studio]])
    expect(await screen.findByText('Ship-from saved.')).toBeInTheDocument()
  })

  test('the studio\'s email is typed beside the phone and sent with the rest; one stored before it existed opens with it empty', async () => {
    wrap(<ShipFromCard shipFrom={studio} />)
    expect(screen.getByLabelText('Email')).toHaveValue('')
    await userEvent.type(screen.getByLabelText('Email'), 'studio@example.test')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(vi.mocked(saveShipFrom).mock.calls).toEqual([[{ ...studio, email: 'studio@example.test' }]])
  })

  test('what is saved is shown, and no Not set line', () => {
    wrap(<ShipFromCard shipFrom={studio} />)
    expect(screen.queryByText(/^Not set/)).toBeNull()
    expect(screen.getByLabelText('ZIP')).toHaveValue('90012')
    expect(screen.getByLabelText('State')).toHaveValue('CA')
  })

  test("the action's field messages stand under their fields", async () => {
    vi.mocked(saveShipFrom).mockResolvedValue({ ok: false, message: 'Check the marked fields.', fields: { zip: 'Enter a 5 digit ZIP.' } })
    wrap(<ShipFromCard shipFrom={studio} />)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Enter a 5 digit ZIP.')).toBeInTheDocument()
    expect(screen.getByLabelText('ZIP')).toHaveAttribute('aria-invalid', 'true')
  })
})

describe('Local delivery', () => {
  const known = { state: 'CA', zip: '90012', zipKnown: true }

  test('says what it does, true to the rule, with the state by name and the distance as typed', async () => {
    wrap(<LocalDeliveryCard localDelivery={{ enabled: true, radiusMiles: 25, feeCents: 4500 }} shipFrom={known} />)
    expect(screen.getByText('$45 for every order. Offered to addresses in California within 25 miles of the ship-from ZIP, measured in a straight line.')).toBeInTheDocument()
    await userEvent.clear(screen.getByLabelText('Distance'))
    await userEvent.type(screen.getByLabelText('Distance'), '40')
    expect(screen.getByText(/within 40 miles of the ship-from ZIP/)).toBeInTheDocument()
  })

  test('switched off, the sentence says it is off, and the rule only once it is on', async () => {
    wrap(<LocalDeliveryCard localDelivery={{ enabled: false, radiusMiles: 25, feeCents: 0 }} shipFrom={known} />)
    expect(screen.getByText('Off. No local delivery is offered.')).toBeInTheDocument()
    expect(screen.queryByText(/Offered to addresses/)).toBeNull()
    await userEvent.click(screen.getByRole('switch', { name: 'Offer local delivery' }))
    expect(screen.getByText(/Offered to addresses in California within 25 miles/)).toBeInTheDocument()
    expect(screen.queryByText('Off. No local delivery is offered.')).toBeNull()
  })

  test('a fee of 0 is said to show as Free', async () => {
    wrap(<LocalDeliveryCard localDelivery={{ enabled: true, radiusMiles: 25, feeCents: 0 }} shipFrom={known} />)
    expect(screen.getByText(/^A fee of \$0 shows as Free\. Offered to addresses/)).toBeInTheDocument()
  })

  test('never saved: off, 10 miles, free, and Not set', () => {
    wrap(<LocalDeliveryCard localDelivery={null} shipFrom={known} />)
    expect(screen.getByText('Not set. Nothing is offered.')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Offer local delivery' })).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByLabelText('Distance')).toHaveValue(10)
  })

  test('a ship-from ZIP that is not in the table is told plainly; so is no ship-from', () => {
    const { unmount } = wrap(<LocalDeliveryCard localDelivery={{ enabled: true, radiusMiles: 10, feeCents: 0 }} shipFrom={{ state: 'NY', zip: '10001', zipKnown: false }} />)
    expect(screen.getByText('Local delivery cannot be worked out for ZIP 10001. Only California ZIPs are known, so it is never offered.')).toBeInTheDocument()
    expect(screen.getByText(/in New York within/)).toBeInTheDocument()
    unmount()
    wrap(<LocalDeliveryCard localDelivery={null} shipFrom={null} />)
    expect(screen.getByText('Set where it ships from first. Local delivery is measured from that ZIP.')).toBeInTheDocument()
  })

  test('free from an amount: the field, and the rule said plainly under it', async () => {
    wrap(<LocalDeliveryCard localDelivery={{ enabled: true, radiusMiles: 10, feeCents: 2000, freeFromCents: 25_000 }} shipFrom={known} />)
    expect(screen.getByLabelText('Free from')).toHaveValue('$250')
    expect(screen.getByText(/^Free for orders of \$250 or more\. \$20 below that\. Offered to addresses in California within 10 miles/)).toBeInTheDocument()
    await userEvent.clear(screen.getByLabelText('Free from'))
    expect(screen.getByText(/^\$20 for every order\. Offered to addresses/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(vi.mocked(saveLocalDelivery).mock.calls.at(-1)).toEqual([{ enabled: true, radiusMiles: 10, feeCents: 2000 }])
    await userEvent.type(screen.getByLabelText('Free from'), '300')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(vi.mocked(saveLocalDelivery).mock.calls.at(-1)).toEqual([{ enabled: true, radiusMiles: 10, feeCents: 2000, freeFromCents: 30_000 }])
  })

  test('saving sends on or off, the miles and the fee in cents', async () => {
    wrap(<LocalDeliveryCard localDelivery={null} shipFrom={known} />)
    await userEvent.click(screen.getByRole('switch', { name: 'Offer local delivery' }))
    await userEvent.clear(screen.getByLabelText('Distance'))
    await userEvent.type(screen.getByLabelText('Distance'), '30')
    await userEvent.clear(screen.getByLabelText('Fee'))
    await userEvent.type(screen.getByLabelText('Fee'), '45.50')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(vi.mocked(saveLocalDelivery).mock.calls).toEqual([[{ enabled: true, radiusMiles: 30, feeCents: 4550 }]])
    expect(await screen.findByText('Local delivery saved.')).toBeInTheDocument()
  })
})

describe('Handling', () => {
  test('says where it is added and where it is not, and saves cents', async () => {
    wrap(<HandlingCard handling={{ cents: 0 }} />)
    expect(screen.getByText('Added once to each carrier price a customer sees. Not added to local delivery or freight.')).toBeInTheDocument()
    await userEvent.clear(screen.getByLabelText('Added to each carrier price'))
    await userEvent.type(screen.getByLabelText('Added to each carrier price'), '7.25')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(vi.mocked(saveShippingHandling).mock.calls).toEqual([[{ cents: 725 }]])
    expect(await screen.findByText('Handling saved.')).toBeInTheDocument()
  })

  test('a refusal is shown under the field', async () => {
    vi.mocked(saveShippingHandling).mockResolvedValue({ ok: false, message: 'Check the marked fields.', fields: { cents: 'That amount is too high.' } })
    wrap(<HandlingCard handling={{ cents: 500 }} />)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('That amount is too high.')).toBeInTheDocument()
  })
})
