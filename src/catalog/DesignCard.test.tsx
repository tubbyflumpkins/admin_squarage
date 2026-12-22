import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { setProductDesign } from './actions'
import DesignCard from './DesignCard'
import type { DesignRef } from './designs'

// The action is stood in: nothing leaves the page
vi.mock('./actions', () => ({ setProductDesign: vi.fn() }))

afterEach(() => vi.clearAllMocks())

const preset = (id: string, name: string): DesignRef => ({ id, kind: 'preset', name, collection: 'warped', variant: null, thumbUrl: null })
const designs = [preset('preset-tall', 'Tall Warped'), preset('preset-wide', 'Wide Warped')]

async function openPicker(designId: string | null = null) {
  render(<DesignCard productId="p1" designId={designId} design={designs.find((d) => d.id === designId) ?? null} designs={designs} />)
  await userEvent.click(screen.getByRole('button', { name: designId === null ? 'Choose' : 'Change' }))
  return screen.getByRole('dialog', { name: 'Labs design' })
}

test('a pick the search hides is no pick: the primary uses no design, and clearing the search does not bring it back', async () => {
  vi.mocked(setProductDesign).mockResolvedValue({ ok: true, data: undefined })
  const dialog = await openPicker()
  await userEvent.click(within(dialog).getByRole('button', { name: /Tall Warped/ }))
  expect(within(dialog).getByRole('button', { name: 'Use this design' })).toBeInTheDocument()
  await userEvent.type(within(dialog).getByLabelText('Search designs'), 'wide')
  expect(within(dialog).queryByRole('button', { name: /Tall Warped/ })).toBeNull()
  expect(within(dialog).getByRole('button', { name: 'Use no design' })).toBeInTheDocument()
  await userEvent.clear(within(dialog).getByLabelText('Search designs'))
  expect(within(dialog).getByRole('button', { name: /Tall Warped/ })).toHaveAttribute('aria-pressed', 'false')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Use no design' }))
  expect(setProductDesign).toHaveBeenCalledWith({ id: 'p1', designId: null })
})

test('a stored design the filter hides is dropped too: Saved shows none of the presets, and the primary uses none', async () => {
  const dialog = await openPicker('preset-wide')
  expect(within(dialog).getByRole('button', { name: /Wide Warped/ })).toHaveAttribute('aria-pressed', 'true')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Saved' }))
  expect(within(dialog).getByRole('button', { name: 'Use no design' })).toBeInTheDocument()
  await userEvent.click(within(dialog).getByRole('button', { name: 'All' }))
  expect(within(dialog).getByRole('button', { name: /Wide Warped/ })).toHaveAttribute('aria-pressed', 'false')
})

test('while the design saves the dialog is held open, No design and Cancel wait, and a refusal shows in it', async () => {
  let answer!: (result: { ok: false; message: string }) => void
  vi.mocked(setProductDesign).mockReturnValue(new Promise((resolve) => (answer = resolve)))
  const dialog = await openPicker()
  await userEvent.click(within(dialog).getByRole('button', { name: /Tall Warped/ }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Use this design' }))
  await userEvent.keyboard('{Escape}')
  expect(screen.getByRole('dialog', { name: 'Labs design' })).toBeInTheDocument()
  for (const name of ['No design', 'Cancel']) expect(within(dialog).getByRole('button', { name })).toBeDisabled()
  await act(async () => answer({ ok: false, message: 'That design is no longer in labs.' }))
  expect(within(screen.getByRole('dialog', { name: 'Labs design' })).getByText('That design is no longer in labs.')).toBeInTheDocument()
  // Settled, it closes as before
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('under the design, one quiet line of what choosing a labs design does: nothing on the website', () => {
  render(<DesignCard productId="p1" designId={null} design={null} designs={designs} />)
  expect(screen.getByText('No labs design.')).toBeInTheDocument()
  expect(screen.getByText('This ties the product to the labs design it is made from. Its drawing shows here. Open labs opens labs, where the design can be picked. It changes nothing on the website.')).toBeInTheDocument()
})
