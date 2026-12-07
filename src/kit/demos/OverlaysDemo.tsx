'use client'

import { useCallback, useState, type ReactNode } from 'react'
import Button from '../Button'
import Card from '../Card'
import DateField from '../DateField'
import type { Day } from '../days'
import Dialog, { DialogActions, DialogBody } from '../Dialog'
import Menu from '../Menu'
import MoneyField from '../MoneyField'
import PersonChip from '../PersonChip'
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

function ToastButtons() {
  const { show } = useToast()
  return (
    <Row>
      <Button onClick={() => show('Saved')}>Show a saved toast</Button>
      <Button variant="danger" onClick={() => show('Could not save. Try again.', 'error')}>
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
  return (
    <div className="flex flex-col gap-12">
      <Part name="Dialog">
        <Card>
          <Row>
            <DialogExample />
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
