'use client'

import { useCallback, useState, type ReactNode } from 'react'
import Button from '../Button'
import Card from '../Card'
import ConfirmButton from '../ConfirmButton'
import DateField from '../DateField'
import type { Day } from '../days'
import Dialog, { DialogActions, DialogBody } from '../Dialog'
import Menu from '../Menu'
import MoneyField from '../MoneyField'
import PersonChip from '../PersonChip'
import PillMenu from '../PillMenu'
import SectionLabel from '../SectionLabel'
import Tabs from '../Tabs'
import Text from '../Text'
import TextField from '../TextField'
import { ToastProvider, useToast } from '../Toast'

function Part({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4">
      <SectionLabel>{name}</SectionLabel>
      {children}
    </section>
  )
}

function Row({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-3">{children}</div>
}

const DEMO_STEPS = [
  { key: 'placed', label: 'Placed', tone: 'neutral' },
  { key: 'making', label: 'In production', tone: 'blue' },
  { key: 'built', label: 'Built', tone: 'orange' },
  { key: 'shipped', label: 'Shipped', tone: 'blue' },
  { key: 'delivered', label: 'Delivered', tone: 'green' },
] as const

/** A status that is pressed to change it, its money beside it, and the plain Pill it becomes with nothing to choose. */
function PillMenuExample() {
  const [step, setStep] = useState<(typeof DEMO_STEPS)[number]['key']>('making')
  const [paid, setPaid] = useState(false)
  const held = DEMO_STEPS.find((one) => one.key === step) ?? DEMO_STEPS[0]
  return (
    <Row>
      <PillMenu
        label="Payment of order #0102"
        tone={paid ? 'green' : 'orange'}
        align="left"
        choices={
          paid
            ? [{ key: 'paid', label: 'Paid', tone: 'green', current: true }, { key: 'unpaid', label: 'Not paid after all...', tone: 'orange', onSelect: () => setPaid(false) }]
            : [{ key: 'unpaid', label: 'Unpaid', tone: 'orange', current: true }, { key: 'cash', label: 'Paid by cash', tone: 'green', onSelect: () => setPaid(true) }, { key: 'transfer', label: 'Paid by transfer', tone: 'green', onSelect: () => setPaid(true) }]
        }
      >
        {paid ? 'Paid' : 'Unpaid'}
      </PillMenu>
      <PillMenu label="Status of order #0102" tone={held.tone} align="left" choices={DEMO_STEPS.map((one) => ({ ...one, current: one.key === step, onSelect: () => setStep(one.key) }))}>
        {held.label}
      </PillMenu>
      <PillMenu label="Payment of order #0103" tone="orange" align="left" choices={[{ key: 'unpaid', label: 'Unpaid', tone: 'orange', current: true }]} note="Add an item first.">
        Unpaid
      </PillMenu>
      <PillMenu label="Payment of order #0104" tone="green" choices={[]}>
        Paid
      </PillMenu>
    </Row>
  )
}

function DialogExample() {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [price, setPrice] = useState<number | null>(null)
  const [due, setDue] = useState<Day | null>(null)
  const close = useCallback(() => setOpen(false), [])
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}>
        New order
      </Button>
      <Dialog open={open} onClose={close} title="New order">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            close()
          }}
        >
          <DialogBody>
            <TextField label="Who is it for?" value={name} onChange={setName} autoFocus />
            <MoneyField label="Price" cents={price} onChange={setPrice} />
            <DateField label="Due" value={due} onChange={setDue} />
          </DialogBody>
          <DialogActions>
            <Button onClick={close}>Cancel</Button>
            <Button variant="primary" type="submit">
              Add order
            </Button>
          </DialogActions>
        </form>
      </Dialog>
    </>
  )
}

const LONG_FORM_FIELDS = ['Name', 'Email', 'Phone', 'Street', 'City', 'State', 'Zip', 'Company', 'Website', 'How they found us']

/** A form taller than the screen: the body scrolls, the title and the buttons stay. */
function LongDialogExample() {
  const [open, setOpen] = useState(false)
  const [values, setValues] = useState<Record<string, string>>({})
  const [notes, setNotes] = useState('')
  const close = useCallback(() => setOpen(false), [])
  return (
    <>
      <Button onClick={() => setOpen(true)}>Long form</Button>
      <Dialog open={open} onClose={close} title="New customer">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            close()
          }}
        >
          <DialogBody>
            {LONG_FORM_FIELDS.map((label) => (
              <TextField key={label} label={label} value={values[label] ?? ''} onChange={(v) => setValues((all) => ({ ...all, [label]: v }))} />
            ))}
            <TextField label="Notes" multiline value={notes} onChange={setNotes} />
          </DialogBody>
          <DialogActions>
            <Button onClick={close}>Cancel</Button>
            <Button variant="primary" type="submit">
              Add customer
            </Button>
          </DialogActions>
        </form>
      </Dialog>
    </>
  )
}

/** Cancel and a danger button side by side, the same size. */
function DeleteDialogExample() {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  return (
    <>
      <Button variant="danger" onClick={() => setOpen(true)}>
        Delete order
      </Button>
      <Dialog open={open} onClose={close} title="Delete this order?">
        <DialogBody>
          <Text tone="muted">It cannot be brought back.</Text>
        </DialogBody>
        <DialogActions>
          <Button onClick={close}>Cancel</Button>
          <Button variant="danger" onClick={close}>
            Delete
          </Button>
        </DialogActions>
      </Dialog>
    </>
  )
}

function ToastButtons() {
  const { show } = useToast()
  return (
    <Row>
      <Button onClick={() => show('Saved')}>Show a saved toast</Button>
      <Button variant="danger" onClick={() => show('Could not save. Try again.', 'danger')}>
        Show an error toast
      </Button>
    </Row>
  )
}

/**
 * The overlays: a dialog, a menu, tabs and toasts, each live. Mounted on the /kit page. No h1 here.
 * It carries its own ToastProvider for the toast example, because it cannot assume one above it.
 */
export default function OverlaysDemo() {
  const [picked, setPicked] = useState('Nothing yet')
  const [confirmed, setConfirmed] = useState(0)
  return (
    <div className="flex flex-col gap-12">
      <Part name="Dialog">
        <Card>
          <Row>
            <DialogExample />
            <LongDialogExample />
            <DeleteDialogExample />
            <Text as="span" tone="muted">Escape, the X or a click outside closes it.</Text>
          </Row>
        </Card>
      </Part>

      <Part name="Menu">
        <Card>
          <Row>
            <Menu
              label="Account"
              trigger={<span className="px-2 py-1"><PersonChip name="Dylan Selden" /></span>}
              align="left"
              items={[
                { label: 'Settings', onSelect: () => setPicked('Settings') },
                { label: 'Kit', href: '/kit' },
                { label: 'Sign out', onSelect: () => setPicked('Sign out'), tone: 'danger' },
              ]}
            />
            <Text as="span" tone="muted">Picked: {picked}</Text>
          </Row>
          <div className="flex justify-end">
            <Menu
              label="Order actions"
              trigger={<span className="px-3 py-1"><Text as="span" size="sm">More</Text></span>}
              align="right"
              items={[
                { label: 'Duplicate', onSelect: () => setPicked('Duplicate') },
                { label: 'Delete', onSelect: () => setPicked('Delete'), tone: 'danger' },
              ]}
            />
          </div>
        </Card>
      </Part>

      <Part name="Pill menu">
        <Card>
          <PillMenuExample />
        </Card>
      </Part>

      <Part name="Confirm button">
        <Card>
          <Row>
            <ConfirmButton label="Delete" confirmLabel="Delete for good?" onConfirm={() => setConfirmed((n) => n + 1)} />
            <ConfirmButton label="Remove" confirmLabel="Remove for good?" tone="plain" onConfirm={() => setConfirmed((n) => n + 1)} />
            <ConfirmButton label="Delete" confirmLabel="Delete for good?" busy onConfirm={() => {}} />
            <Text as="span" tone="muted">Confirmed {confirmed} times. Escape, a press elsewhere or four seconds puts it back.</Text>
          </Row>
        </Card>
      </Part>

      <Part name="Tabs">
        <Card>
          <Tabs
            label="Kit views"
            current="/kit"
            tabs={[
              { label: 'Kit', href: '/kit' },
              { label: 'Orders', href: '/orders' },
              { label: 'Schedule', href: '/orders/schedule' },
            ]}
          />
          <div className="mt-4">
            <Tabs
              label="Kit views, compact with counts"
              compact
              current="/kit"
              tabs={[
                { label: 'Open', href: '/kit', count: 9 },
                { label: 'Unpaid', href: '/kit?tab=unpaid', count: 2 },
                { label: 'Done', href: '/kit?tab=done' },
              ]}
            />
          </div>
        </Card>
      </Part>

      <Part name="Toast">
        <Card>
          <ToastProvider>
            <ToastButtons />
          </ToastProvider>
        </Card>
      </Part>
    </div>
  )
}
