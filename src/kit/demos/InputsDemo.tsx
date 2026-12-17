'use client'

import { useState, type ReactNode } from 'react'
import Card from '../Card'
import CheckCircle from '../CheckCircle'
import DateField from '../DateField'
import FilePicker from '../FilePicker'
import type { Day } from '../days'
import MoneyField from '../MoneyField'
import MeasureField from '../MeasureField'
import NumberField from '../NumberField'
import SectionLabel from '../SectionLabel'
import Segmented from '../Segmented'
import Steps from '../Steps'
import Select from '../Select'
import Text from '../Text'
import TextField from '../TextField'
import TimeField from '../TimeField'
import Toggle from '../Toggle'

function Part({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4">
      <SectionLabel>{name}</SectionLabel>
      {children}
    </section>
  )
}

function Grid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-3 items-start gap-6">{children}</div>
}

function LiveText(props: { label: string; initial?: string; error?: string; type?: 'text' | 'email' | 'password'; placeholder?: string; multiline?: boolean; rows?: number; hideLabel?: boolean }) {
  const { initial = '', ...rest } = props
  const [value, setValue] = useState(initial)
  return <TextField {...rest} value={value} onChange={setValue} />
}

function LiveMoney({ label, initial = null, error }: { label: string; initial?: number | null; error?: string }) {
  const [cents, setCents] = useState(initial)
  return <MoneyField label={label} cents={cents} onChange={setCents} error={error} />
}

function LiveDate({ label, initial = null, error }: { label: string; initial?: Day | null; error?: string }) {
  const [value, setValue] = useState(initial)
  return <DateField label={label} value={value} onChange={setValue} error={error} />
}

function LiveTime({ label, initial = null, error }: { label: string; initial?: string | null; error?: string }) {
  const [value, setValue] = useState(initial)
  return <TimeField label={label} value={value} onChange={setValue} error={error} />
}

function LiveNumber({ label, initial = null, min, max, suffix, error }: { label: string; initial?: number | null; min?: number; max?: number; suffix?: string; error?: string }) {
  const [value, setValue] = useState(initial)
  return <NumberField label={label} value={value} onChange={setValue} min={min} max={max} suffix={suffix} error={error} />
}

function LiveMeasure({ label, initial = '', unit, unitName, invalid }: { label: string; initial?: string; unit: string; unitName: string; invalid?: boolean }) {
  const [value, setValue] = useState(initial)
  return <MeasureField label={label} value={value} onChange={setValue} unit={unit} unitName={unitName} invalid={invalid} />
}

const owners = [
  { value: 'thomas', label: 'Thomas' },
  { value: 'mateo', label: 'Mateo' },
  { value: 'dylan', label: 'Dylan' },
] as const
type Owner = (typeof owners)[number]['value']

function LiveSelect({ label, initial = null, error }: { label: string; initial?: Owner | null; error?: string }) {
  const [value, setValue] = useState<Owner | null>(initial)
  return <Select label={label} value={value} options={owners} placeholder="Nobody" onChange={setValue} error={error} />
}

const states = [
  { value: 'to_build', label: 'To build' },
  { value: 'building', label: 'Building' },
  { value: 'ready', label: 'Ready' },
  { value: 'delivered', label: 'Delivered' },
] as const

/** A Select as a list row holds one: compact, its label for a screen reader only, and no empty choice. */
function RowSelect() {
  const [value, setValue] = useState<(typeof states)[number]['value']>('building')
  return (
    <div className="flex items-center gap-4">
      <Text as="span">Chuck</Text>
      <div className="w-36">
        <Select label="State of the Chuck" hideLabel hideEmpty compact value={value} options={states} onChange={(next) => next && setValue(next)} />
      </div>
    </div>
  )
}

const views = [
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
  { value: 'year', label: 'Year' },
] as const

const stages = [
  { key: 'placed', label: 'Placed', note: 'Dec 5' },
  { key: 'in_production', label: 'In production' },
  { key: 'built', label: 'Built' },
  { key: 'ready_for_pickup', label: 'Ready for pickup' },
  { key: 'picked_up', label: 'Picked up' },
] as const

function LiveSteps() {
  const [value, setValue] = useState<(typeof stages)[number]['key']>('in_production')
  return <Steps label="Status" steps={stages} current={value} onPick={setValue} />
}

function LiveSegmented({ compact = false }: { compact?: boolean }) {
  const [value, setValue] = useState<(typeof views)[number]['value']>('month')
  return <Segmented label="View" options={views} value={value} onChange={setValue} compact={compact} />
}

function LiveToggle({ label, initial, disabled }: { label: string; initial: boolean; disabled?: boolean }) {
  const [checked, setChecked] = useState(initial)
  return <Toggle label={label} checked={checked} onChange={setChecked} disabled={disabled} />
}

/** A picker that lists what it was handed, and counts the picks, so a second pick of the same file shows. */
function LiveFiles() {
  const [picks, setPicks] = useState<{ count: number; names: string[] }>({ count: 0, names: [] })
  return (
    <div className="flex items-center gap-4">
      <FilePicker label="Add photos" accept="image/*" multiple onFiles={(files) => setPicks((p) => ({ count: p.count + 1, names: files.map((f) => f.name) }))} />
      <Text size="sm" tone="muted">
        {picks.count === 0 ? 'Nothing picked yet.' : `Pick ${picks.count}: ${picks.names.join(', ')}`}
      </Text>
    </div>
  )
}

function LiveCheck({ label, initial, disabled }: { label: string; initial: boolean; disabled?: boolean }) {
  const [checked, setChecked] = useState(initial)
  return (
    <div className="flex items-center gap-3">
      <CheckCircle label={label} checked={checked} onChange={setChecked} disabled={disabled} />
      <Text as="span" tone={disabled ? 'muted' : 'default'}>{label}</Text>
    </div>
  )
}

/**
 * The form inputs, each in every state: the second half of the /kit page.
 * Every one is live, so it can be typed into and clicked. No h1 here.
 */
export default function InputsDemo() {
  return (
    <div className="flex flex-col gap-12">
      <Part name="Text field">
        <Card>
          <div className="flex flex-col gap-6">
            <Grid>
              <LiveText label="Name" placeholder="Who is it for?" />
              <LiveText label="Email" type="email" initial="thomas@example.com" />
              <LiveText label="Phone" initial="555" error="Enter a whole phone number" />
            </Grid>
            <Grid>
              <LiveText label="Password" type="password" initial="secret" />
              <LiveText label="Search" hideLabel placeholder="Search, label hidden" />
              <LiveText label="Notes" multiline placeholder="Anything to remember" />
            </Grid>
            <LiveText label="A long note" multiline rows={10} placeholder="Ten lines tall, for a note's body" />
          </div>
        </Card>
      </Part>

      <Part name="Money field">
        <Card>
          <Grid>
            <LiveMoney label="Price" />
            <LiveMoney label="Deposit" initial={69216} />
            <LiveMoney label="Balance" initial={185000} error="More than the price" />
          </Grid>
        </Card>
      </Part>

      <Part name="Date field">
        <Card>
          <Grid>
            <LiveDate label="Due" />
            <LiveDate label="Ships" initial="2026-12-13" />
            <LiveDate label="Delivered" initial="2026-10-31" error="Before it shipped" />
          </Grid>
        </Card>
      </Part>

      <Part name="Time field">
        <Card>
          <Grid>
            <LiveTime label="Starts" />
            <LiveTime label="Ends" initial="14:30" />
            <LiveTime label="Pick up" initial="08:00" error="Before the shop opens" />
          </Grid>
        </Card>
      </Part>

      <Part name="Measure field">
        <Card>
          <div className="flex flex-col gap-4">
            <Grid>
              <LiveMeasure label="Length" initial="28.5" unit="in" unitName="inches" />
              <LiveMeasure label="Weight" unit="lb" unitName="pounds" />
              <LiveMeasure label="Height" initial="200" unit="in" unitName="inches" invalid />
            </Grid>
            <Text size="sm" tone="muted">
              Typed text, one decimal place. The unit sits inside the box. What is wrong with it is said under the row of boxes, not here.
            </Text>
          </div>
        </Card>
      </Part>

      <Part name="Number field">
        <Card>
          <div className="flex flex-col gap-6">
            <Grid>
              <LiveNumber label="Count" />
              <LiveNumber label="Pieces" initial={12} min={1} />
              <LiveNumber label="Copies" initial={0} min={1} error="At least 1" />
            </Grid>
            <Grid>
              <LiveNumber label="Repeat every" initial={2} min={1} max={365} suffix="weeks" />
              <LiveNumber label="Remind me" suffix="days before" />
              <LiveNumber label="Lead time" initial={400} max={365} suffix="days" error="At most 365" />
            </Grid>
          </div>
        </Card>
      </Part>

      <Part name="Select">
        <Card>
          <Grid>
            <LiveSelect label="Owner" />
            <LiveSelect label="Maker" initial="mateo" />
            <LiveSelect label="Driver" error="Pick who delivers it" />
          </Grid>
          <div className="mt-6">
            <RowSelect />
          </div>
        </Card>
      </Part>

      <Part name="Disabled">
        <Card>
          <Grid>
            <TextField label="Disabled text" value="Ana Ruiz" onChange={() => {}} disabled />
            <MoneyField label="Disabled amount" cents={185000} onChange={() => {}} disabled />
            <DateField label="Disabled day" value="2026-12-13" onChange={() => {}} disabled />
            <Select label="Disabled choice" value="mateo" options={owners} onChange={() => {}} disabled />
            <TimeField label="Disabled time" value="09:30" onChange={() => {}} disabled />
            <NumberField label="Disabled number" value={3} onChange={() => {}} suffix="days" disabled />
          </Grid>
        </Card>
      </Part>

      <Part name="Read only">
        <Card>
          <Grid>
            <TextField label="Read only text" value="https://admin.squarage.com/pay/example" onChange={() => {}} readOnly />
          </Grid>
        </Card>
      </Part>

      <Part name="Segmented">
        <Card>
          <div className="flex flex-col gap-4">
            <div className="w-80">
              <LiveSegmented />
            </div>
            <LiveSegmented compact />
          </div>
        </Card>
      </Part>

      <Part name="Steps">
        <Card>
          <div className="flex flex-col gap-3">
            <LiveSteps />
            <Text size="sm" tone="muted">Press a step to stand there, forward or back.</Text>
          </div>
        </Card>
      </Part>

      <Part name="Toggle">
        <Card>
          <div className="flex flex-col items-start gap-4">
            <LiveToggle label="On the website" initial={false} />
            <LiveToggle label="Taking orders" initial />
            <LiveToggle label="Locked" initial disabled />
            <LiveToggle label="Locked off" initial={false} disabled />
          </div>
        </Card>
      </Part>

      <Part name="File picker">
        <Card>
          <div className="flex flex-col gap-4">
            <LiveFiles />
            <div>
              <FilePicker label="Add a drawing" accept="image/png" disabled onFiles={() => {}} />
            </div>
            <div>
              <FilePicker label="Add files" accept="image/*" size="sm" multiple onFiles={() => {}} />
            </div>
          </div>
        </Card>
      </Part>

      <Part name="Check">
        <Card>
          <div className="flex flex-col gap-3">
            <LiveCheck label="Print price cards" initial={false} />
            <LiveCheck label="Order the plywood" initial />
            <LiveCheck label="Waiting on the client" initial={false} disabled />
            <LiveCheck label="Paid in full" initial disabled />
          </div>
        </Card>
      </Part>
    </div>
  )
}
