import Button from './Button'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import userEvent from '@testing-library/user-event'
import Dialog, { DialogActions, DialogBody } from './Dialog'
import Menu from './Menu'
import Tabs from './Tabs'
import { ToastProvider, useToast } from './Toast'
import OverlaysDemo from './demos/OverlaysDemo'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

test('Escape closes only the newest dialog', async () => { const a = vi.fn(), b = vi.fn(); render(<><Dialog open onClose={a} title="One">x</Dialog><Dialog open onClose={b} title="Two">y</Dialog></>); await userEvent.keyboard('{Escape}'); expect(b).toHaveBeenCalledTimes(1); expect(a).not.toHaveBeenCalled() })
test('a click on the backdrop closes, a click inside does not', async () => { const onClose = vi.fn(); render(<Dialog open onClose={onClose} title="Add task"><p>body</p></Dialog>); await userEvent.click(screen.getByText('body')); expect(onClose).not.toHaveBeenCalled(); await userEvent.click(screen.getByRole('dialog').parentElement!); expect(onClose).toHaveBeenCalledTimes(1) })
test('a closed dialog renders nothing', () => { render(<Dialog open={false} onClose={() => {}} title="Hidden">x</Dialog>); expect(screen.queryByRole('dialog')).toBeNull() })
test('Menu opens, runs the item and closes', async () => { const onSelect = vi.fn(); render(<Menu label="Account" trigger={<span>Dylan</span>} items={[{ label: 'Sign out', onSelect }]} />); await userEvent.click(screen.getByRole('button', { name: 'Account' })); await userEvent.click(screen.getByRole('menuitem', { name: 'Sign out' })); expect(onSelect).toHaveBeenCalled(); expect(screen.queryByRole('menuitem')).toBeNull() })
test('Tabs marks the current tab', () => { render(<Tabs label="Orders" current="/orders/schedule" tabs={[{ label: 'List', href: '/orders' }, { label: 'Schedule', href: '/orders/schedule' }]} />); expect(screen.getByRole('link', { name: 'Schedule' })).toHaveAttribute('aria-current', 'page'); expect(screen.getByRole('link', { name: 'List' })).not.toHaveAttribute('aria-current') })
test('Tabs says a count after its label, in the link\'s name, and a tab with none says only its label', () => {
  render(<Tabs label="Views" compact current="/orders" tabs={[{ label: 'Open', href: '/orders', count: 9 }, { label: 'Unpaid', href: '/orders?tab=unpaid', count: 0 }, { label: 'Done', href: '/orders?tab=done' }]} />)
  expect(screen.getByRole('link', { name: 'Open 9' })).toHaveAttribute('aria-current', 'page')
  expect(screen.getByRole('link', { name: 'Unpaid 0' })).toHaveAttribute('href', '/orders?tab=unpaid')
  expect(screen.getByRole('link', { name: 'Done' })).toBeInTheDocument()
})
test('a toast shows and leaves after 4 seconds', () => { vi.useFakeTimers(); function T() { const { show } = useToast(); return <button onClick={() => show('Saved')}>go</button> } render(<ToastProvider><T /></ToastProvider>); fireEvent.click(screen.getByText('go')); expect(screen.getByText('Saved')).toBeInTheDocument(); act(() => { vi.advanceTimersByTime(4100) }); expect(screen.queryByText('Saved')).toBeNull(); vi.useRealTimers() })

test('the dialog is modal and named by its title', () => { render(<Dialog open onClose={() => {}} title="Add task">x</Dialog>); const d = screen.getByRole('dialog', { name: 'Add task' }); expect(d).toHaveAttribute('aria-modal', 'true') })
test('Menu closes on Escape and works from the keyboard', async () => { const onSelect = vi.fn(); render(<Menu label="Account" trigger={<span>Dylan</span>} items={[{ label: 'Profile', href: '/profile' }, { label: 'Sign out', onSelect, tone: 'danger' }]} />); await userEvent.tab(); await userEvent.keyboard('{Enter}'); expect(screen.getByRole('menuitem', { name: 'Profile' })).toHaveAttribute('href', '/profile'); await userEvent.keyboard('{Escape}'); expect(screen.queryByRole('menuitem')).toBeNull(); await userEvent.keyboard('{Enter}'); screen.getByRole('menuitem', { name: 'Sign out' }).focus(); await userEvent.keyboard('{Enter}'); expect(onSelect).toHaveBeenCalledTimes(1); expect(screen.queryByRole('menuitem')).toBeNull() })

test('OverlaysDemo renders no h1 and logs no errors', () => { const err = vi.spyOn(console, 'error'); render(<OverlaysDemo />); expect(screen.queryAllByRole('heading', { level: 1 })).toHaveLength(0); expect(err).not.toHaveBeenCalled() })
test('opening a dialog moves focus into it, closing hands focus back to the opener', async () => { function T() { const [open, setOpen] = useState(false); return <><button onClick={() => setOpen(true)}>Open</button><Dialog open={open} onClose={() => setOpen(false)} title="Add task">x</Dialog></> } render(<T />); await userEvent.click(screen.getByRole('button', { name: 'Open' })); expect(screen.getByRole('dialog')).toHaveFocus(); await userEvent.keyboard('{Escape}'); expect(screen.queryByRole('dialog')).toBeNull(); expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus() })
test('Menu arrow keys move between the items', async () => { render(<Menu label="Account" trigger={<span>Dylan</span>} items={[{ label: 'Settings' }, { label: 'Sign out' }]} />); await userEvent.click(screen.getByRole('button', { name: 'Account' })); expect(screen.getByRole('menuitem', { name: 'Settings' })).toHaveFocus(); await userEvent.keyboard('{ArrowDown}'); expect(screen.getByRole('menuitem', { name: 'Sign out' })).toHaveFocus(); await userEvent.keyboard('{ArrowDown}'); expect(screen.getByRole('menuitem', { name: 'Settings' })).toHaveFocus() })
test('the toast timers are cleared when the provider goes', () => { vi.useFakeTimers(); function T() { const { show } = useToast(); return <button onClick={() => show('Saved')}>go</button> } const { unmount } = render(<ToastProvider><T /></ToastProvider>); fireEvent.click(screen.getByText('go')); unmount(); expect(vi.getTimerCount()).toBe(0) })
test('the demo dialog opens with its fields and closes from Cancel, with no errors', async () => { const err = vi.spyOn(console, 'error'); render(<OverlaysDemo />); await userEvent.click(screen.getByRole('button', { name: 'New order' })); expect(screen.getByLabelText('Who is it for?')).toHaveFocus(); await userEvent.click(screen.getByRole('button', { name: 'Cancel' })); expect(screen.queryByRole('dialog')).toBeNull(); expect(err).not.toHaveBeenCalled() })
test('Tab and Shift+Tab stay inside the dialog', async () => { render(<><button>Behind</button><Dialog open onClose={() => {}} title="Add task" hideClose><button>One</button><button>Two</button></Dialog></>); screen.getByRole('button', { name: 'Two' }).focus(); await userEvent.tab(); expect(screen.getByRole('button', { name: 'One' })).toHaveFocus(); await userEvent.tab({ shift: true }); expect(screen.getByRole('button', { name: 'Two' })).toHaveFocus() })
test('the close button is the first stop of the trap', async () => { render(<Dialog open onClose={() => {}} title="Add task"><button>One</button><button>Two</button></Dialog>); screen.getByRole('button', { name: 'Two' }).focus(); await userEvent.tab(); expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus(); await userEvent.tab({ shift: true }); expect(screen.getByRole('button', { name: 'Two' })).toHaveFocus() })
test('only the newest dialog traps Tab', async () => { render(<><Dialog open onClose={() => {}} title="One" hideClose><button>A1</button><button>A2</button></Dialog><Dialog open onClose={() => {}} title="Two" hideClose><button>B1</button><button>B2</button></Dialog></>); screen.getByRole('button', { name: 'B2' }).focus(); await userEvent.tab(); expect(screen.getByRole('button', { name: 'B1' })).toHaveFocus(); screen.getByRole('button', { name: 'A2' }).focus(); await userEvent.tab(); expect(screen.getByRole('button', { name: 'B1' })).toHaveFocus() })
test('a re-render of the older dialog with a new inline onClose does not make it the newest', async () => {
  const a = vi.fn(), b = vi.fn()
  const view = (n: number) => <><Dialog open onClose={() => a(n)} title="One" hideClose><button>A1</button><button>A2</button></Dialog><Dialog open onClose={b} title="Two" hideClose><button>B1</button><button>B2</button></Dialog></>
  const { rerender } = render(view(1))
  rerender(view(2))
  screen.getByRole('button', { name: 'B2' }).focus()
  await userEvent.tab()
  expect(screen.getByRole('button', { name: 'B1' })).toHaveFocus()
  await userEvent.keyboard('{Escape}')
  expect(b).toHaveBeenCalledTimes(1)
  expect(a).not.toHaveBeenCalled()
})
test('Escape in a menu inside a dialog closes the menu only; a second Escape closes the dialog', async () => {
  const onClose = vi.fn()
  render(<Dialog open onClose={onClose} title="Order"><Menu label="Actions" trigger={<span>More</span>} items={[{ label: 'Duplicate' }]} /></Dialog>)
  await userEvent.click(screen.getByRole('button', { name: 'Actions' }))
  expect(screen.getByRole('menuitem', { name: 'Duplicate' })).toHaveFocus()
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('menuitem')).toBeNull()
  expect(onClose).not.toHaveBeenCalled()
  await userEvent.keyboard('{Escape}')
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('an open dialog locks the page scroll; it comes back when the last one closes', () => {
  document.body.style.overflow = 'scroll'
  const view = (one: boolean, two: boolean) => <><Dialog open={one} onClose={() => {}} title="One">x</Dialog><Dialog open={two} onClose={() => {}} title="Two">y</Dialog></>
  const { rerender, unmount } = render(view(true, false))
  expect(document.body.style.overflow).toBe('hidden')
  rerender(view(true, true))
  expect(document.body.style.overflow).toBe('hidden')
  rerender(view(false, true))
  expect(document.body.style.overflow).toBe('hidden')
  rerender(view(false, false))
  expect(document.body.style.overflow).toBe('scroll')
  rerender(view(true, false))
  unmount()
  expect(document.body.style.overflow).toBe('scroll')
  document.body.style.overflow = ''
})
test('the dialog frame is capped at the screen, its body scrolls, its title and actions stay', () => {
  render(<Dialog open onClose={() => {}} title="Long"><form><DialogBody><p>fields</p></DialogBody><DialogActions><button>Save</button></DialogActions></form></Dialog>)
  const frame = screen.getByRole('dialog')
  expect(frame.className).toMatch(/max-h-\[/)
  expect(screen.getByText('fields').parentElement!.className).toMatch(/overflow-y-auto/)
  expect(screen.getByText('fields').parentElement!.className).toMatch(/min-h-0/)
  expect(screen.getByRole('button', { name: 'Save' }).parentElement!.className).toMatch(/shrink-0/)
})
test('the close button wears the focus ring', () => { render(<Dialog open onClose={() => {}} title="T">x</Dialog>); expect(screen.getByRole('button', { name: 'Close' }).className).toContain('focus-visible:outline-squarage-green') })
test('a press that starts inside and ends on the backdrop does not close the dialog', () => {
  const onClose = vi.fn()
  render(<Dialog open onClose={onClose} title="T"><input aria-label="Name" /></Dialog>)
  const backdrop = screen.getByRole('dialog').parentElement!
  fireEvent.pointerDown(screen.getByLabelText('Name'))
  fireEvent.click(backdrop)
  expect(onClose).not.toHaveBeenCalled()
  fireEvent.pointerDown(backdrop)
  fireEvent.click(backdrop)
  expect(onClose).toHaveBeenCalledTimes(1)
})
test('a danger toast is an alert', () => { function T() { const { show } = useToast(); return <button onClick={() => show('Could not save', 'danger')}>go</button> } render(<ToastProvider><T /></ToastProvider>); fireEvent.click(screen.getByText('go')); expect(screen.getByRole('alert')).toHaveTextContent('Could not save') })
test('OverlaysDemo has a long dialog and a delete dialog', async () => { render(<OverlaysDemo />); await userEvent.click(screen.getByRole('button', { name: 'Long form' })); expect(screen.getByRole('dialog', { name: 'New customer' })).toBeInTheDocument(); await userEvent.keyboard('{Escape}'); await userEvent.click(screen.getByRole('button', { name: 'Delete order' })); expect(screen.getByRole('dialog', { name: 'Delete this order?' })).toBeInTheDocument() })
test('a press that starts on the backdrop and ends inside does not close the dialog', () => {
  const onClose = vi.fn()
  render(<Dialog open onClose={onClose} title="T"><input aria-label="Name" /></Dialog>)
  const backdrop = screen.getByRole('dialog').parentElement!
  // The browser sends the click to the nearest element holding both ends of the press: the backdrop
  fireEvent.pointerDown(backdrop)
  fireEvent.pointerUp(screen.getByLabelText('Name'))
  fireEvent.click(backdrop)
  expect(onClose).not.toHaveBeenCalled()
  fireEvent.pointerDown(backdrop)
  fireEvent.pointerUp(backdrop)
  fireEvent.click(backdrop)
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('Menu with no trigger draws the kit\'s round more icon, named by its label', async () => { const onSelect = vi.fn(); render(<Menu label="Link actions: Venue" items={[{ label: 'Edit', onSelect }]} />); const button = screen.getByRole('button', { name: 'Link actions: Venue' }); expect(button.querySelector('svg circle')).not.toBeNull(); expect(button.className).toContain('size-[38px]'); await userEvent.click(button); await userEvent.click(screen.getByRole('menuitem', { name: 'Edit' })); expect(onSelect).toHaveBeenCalled() })
test('the demo pill menus change what their pills say: a status picked, an order paid and not paid after all', async () => { const err = vi.spyOn(console, 'error'); render(<OverlaysDemo />); await userEvent.click(screen.getByRole('button', { name: 'Status of order #0102: In production' })); await userEvent.click(screen.getByRole('menuitemradio', { name: 'Delivered' })); expect(screen.getByRole('button', { name: 'Status of order #0102: Delivered' }).className).toContain('text-squarage-green'); await userEvent.click(screen.getByRole('button', { name: 'Payment of order #0102: Unpaid' })); await userEvent.click(screen.getByRole('menuitemradio', { name: 'Paid by cash' })); await userEvent.click(screen.getByRole('button', { name: 'Payment of order #0102: Paid' })); await userEvent.click(screen.getByRole('menuitemradio', { name: 'Not paid after all...' })); expect(screen.getByRole('button', { name: 'Payment of order #0102: Unpaid' })).toBeInTheDocument(); expect(err).not.toHaveBeenCalled() })
test('a Button with autoFocus takes focus when its dialog opens, so Enter presses it and not the action beside it', async () => { const onCancel = vi.fn(); const onGo = vi.fn(); const { rerender } = render(<Dialog open={false} onClose={onCancel} title="Sure?"><Button onClick={onCancel} autoFocus>Cancel</Button><Button variant="primary" onClick={onGo}>Go</Button></Dialog>); rerender(<Dialog open onClose={onCancel} title="Sure?"><Button onClick={onCancel} autoFocus>Cancel</Button><Button variant="primary" onClick={onGo}>Go</Button></Dialog>); expect(await screen.findByRole('button', { name: 'Cancel' })).toHaveFocus(); await userEvent.keyboard('{Enter}'); expect(onCancel).toHaveBeenCalledTimes(1); expect(onGo).not.toHaveBeenCalled() })
