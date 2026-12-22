import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { saveOrderDetails } from './actions'
import CustomerCard from './CustomerCard'
import { hydrationProblems } from '@/lib/hydrates'

vi.mock('./actions', () => ({ saveOrderDetails: vi.fn() }))
afterEach(() => vi.clearAllMocks())

type Customer = ComponentProps<typeof CustomerCard>['customer']
const customer = (over: Partial<Customer> = {}): Customer => ({
  id: 'o1', customerName: 'Sam Example', customerEmail: '', delivery: 'pickup', address: '', channel: 'Market', customerPhone: null, shippingService: null, shipTo: null, ...over,
})
const website = customer({
  customerEmail: 'sam@example.com',
  customerPhone: '512-555-0100',
  delivery: 'shipping',
  shippingService: 'Standard shipping',
  channel: 'Website',
  address: '12 Invented Street\nApt 4\nAustin, TX 78701',
  shipTo: { name: 'Sam Example', address: { line1: '12 Invented Street', line2: 'Apt 4', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } },
})
const valueOf = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling as HTMLElement

async function openForm(of: Customer) {
  render(<CustomerCard customer={of} />)
  await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
  return screen.getByRole('dialog', { name: 'Customer' })
}

test('the card says None for what is empty; a pickup has no address line', () => {
  render(<CustomerCard customer={customer()} />)
  expect(valueOf('Email')).toHaveTextContent('None')
  expect(valueOf('Phone')).toHaveTextContent('None')
  expect(valueOf('Delivery')).toHaveTextContent('Pickup')
  expect(valueOf('Came from')).toHaveTextContent('Market')
  expect(screen.queryByText('Address', { selector: 'dt' })).toBeNull()
})

test('a website order shows what the customer typed at checkout: email, phone, the delivery they picked, and the address a line each', () => {
  render(<CustomerCard customer={website} />)
  expect(valueOf('Name')).toHaveTextContent('Sam Example')
  expect(valueOf('Email')).toHaveTextContent('sam@example.com')
  expect(valueOf('Phone')).toHaveTextContent('512-555-0100')
  expect(valueOf('Delivery')).toHaveTextContent('Standard shipping')
  expect(valueOf('Address').textContent).toBe('12 Invented Street\nApt 4\nAustin, TX 78701')
})

test('an address that goes to another name says the name; an order that ships with no address says None', () => {
  const { unmount } = render(<CustomerCard customer={{ ...website, customerName: 'Alex Buyer' }} />)
  expect(valueOf('Address').textContent).toBe('Sam Example\n12 Invented Street\nApt 4\nAustin, TX 78701')
  unmount()
  render(<CustomerCard customer={customer({ delivery: 'shipping' })} />)
  expect(valueOf('Address')).toHaveTextContent('None')
  expect(valueOf('Delivery')).toHaveTextContent('Shipping')
})

test('one Edit opens every field, the address as its own fields filled from the address as data', async () => {
  const dialog = await openForm(website)
  const value = (label: string) => (within(dialog).getByLabelText(label) as HTMLInputElement).value
  expect(['Name', 'Email', 'Phone', 'Ship to', 'Street', 'Apartment', 'City', 'State', 'ZIP', 'Came from'].map(value)).toEqual([
    'Sam Example', 'sam@example.com', '512-555-0100', 'Sam Example', '12 Invented Street', 'Apt 4', 'Austin', 'TX', '78701', 'Website',
  ])
  // No one-line address text anywhere in the form
  expect(within(dialog).queryByRole('textbox', { name: 'Address' })).toBeNull()
})

test('saving hands over every field, the address as its fields', async () => {
  vi.mocked(saveOrderDetails).mockResolvedValue({ ok: true, data: undefined })
  const dialog = await openForm(website)
  await userEvent.clear(within(dialog).getByLabelText('Street'))
  await userEvent.type(within(dialog).getByLabelText('Street'), '99 Other Road')
  await userEvent.clear(within(dialog).getByLabelText('Apartment'))
  await userEvent.clear(within(dialog).getByLabelText('Phone'))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(saveOrderDetails).toHaveBeenCalledWith({
    id: 'o1', customerName: 'Sam Example', customerEmail: 'sam@example.com', customerPhone: '', delivery: 'shipping', channel: 'Website',
    shipName: 'Sam Example', line1: '99 Other Road', line2: '', city: 'Austin', state: 'TX', postalCode: '78701',
    // what the form opened with, so a save over an order that changed in between is refused
    opened: {
      customerName: 'Sam Example', customerEmail: 'sam@example.com', customerPhone: '512-555-0100', delivery: 'shipping', channel: 'Website',
      shipName: 'Sam Example', line1: '12 Invented Street', line2: 'Apt 4', city: 'Austin', state: 'TX', postalCode: '78701',
    },
  })
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('a save refused because the order changed while the form was open stays in the form, with the words', async () => {
  vi.mocked(saveOrderDetails).mockResolvedValue({ ok: false, message: 'This order changed. Close this and open it again.' })
  const dialog = await openForm(website)
  await userEvent.type(within(dialog).getByLabelText('Phone'), '9')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(await within(dialog).findByText('This order changed. Close this and open it again.')).toBeInTheDocument()
  expect(screen.getByRole('dialog')).toBeInTheDocument()
})

test('the name the address goes to follows the customer\'s name while they are the same, and stays once it is its own', async () => {
  const dialog = await openForm(website)
  await userEvent.type(within(dialog).getByLabelText('Name'), 's')
  expect(within(dialog).getByLabelText('Ship to')).toHaveValue('Sam Examples')
  await userEvent.clear(within(dialog).getByLabelText('Ship to'))
  await userEvent.type(within(dialog).getByLabelText('Ship to'), 'Front desk')
  await userEvent.type(within(dialog).getByLabelText('Name'), '!')
  expect(within(dialog).getByLabelText('Name')).toHaveValue('Sam Examples!')
  expect(within(dialog).getByLabelText('Ship to')).toHaveValue('Front desk')
})

test('an older order\'s typed address fills the fields when it is plainly an address', async () => {
  const dialog = await openForm(customer({ delivery: 'shipping', address: '12 Invented Street\nAustin, TX 78701' }))
  expect(within(dialog).getByLabelText('Street')).toHaveValue('12 Invented Street')
  expect(within(dialog).getByLabelText('City')).toHaveValue('Austin')
  expect(within(dialog).getByLabelText('State')).toHaveValue('TX')
  expect(within(dialog).getByLabelText('ZIP')).toHaveValue('78701')
  expect(within(dialog).queryByText(/The address on file is/)).toBeNull()
})

test('a typed address of another shape is shown above empty fields, to retype', async () => {
  const dialog = await openForm(customer({ delivery: 'local_delivery', address: 'the blue house\npast the bridge' }))
  expect(within(dialog).getByText('The address on file is the blue house, past the bridge. Type it into the fields to replace it.')).toBeInTheDocument()
  expect(within(dialog).getByLabelText('Street')).toHaveValue('')
})

test('a pickup has no address fields; picking a delivery brings them', async () => {
  const dialog = await openForm(customer())
  expect(within(dialog).queryByRole('group', { name: 'Address' })).toBeNull()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Local delivery' }))
  expect(within(dialog).getByRole('group', { name: 'Address' })).toBeInTheDocument()
  expect(within(dialog).getByLabelText('Ship to')).toHaveValue('Sam Example')
})

test('a refusal marks its fields, the address\'s own among them, and the dialog stays', async () => {
  vi.mocked(saveOrderDetails).mockResolvedValue({
    ok: false,
    message: 'Check the marked fields.',
    fields: { customerEmail: 'Use an email address like name@example.com.', state: 'Write the two-letter state.', postalCode: 'Write a 5 digit ZIP.', name: 'Write a name.' },
  })
  const dialog = await openForm(website)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  for (const text of ['Use an email address like name@example.com.', 'Write the two-letter state.', 'Write a 5 digit ZIP.', 'Write a name.', 'Check the marked fields.']) {
    expect(await within(dialog).findByText(text)).toBeInTheDocument()
  }
})

test('a stored channel the list lacks stays choosable', async () => {
  const dialog = await openForm(customer())
  expect(within(within(dialog).getByLabelText('Came from')).getAllByRole('option').map((o) => o.textContent)).toEqual(['', 'Flea', 'Personal', 'Outreach', 'Ads', 'Website', 'Market'])
})

test('closing with a change asks first; Discard closes without saving', async () => {
  const dialog = await openForm(website)
  await userEvent.type(within(dialog).getByLabelText('City'), 'x')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  expect(within(dialog).getByText('You have unsaved changes.')).toBeInTheDocument()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Discard' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(saveOrderDetails).not.toHaveBeenCalled()
})

test('drawn by the server on one day and zone and by the browser on another: the same page, no hydration error', async () => {
  expect((await hydrationProblems(() => <CustomerCard customer={website} />)).problems).toEqual([])
  expect((await hydrationProblems(() => <CustomerCard customer={customer()} />)).problems).toEqual([])
})
