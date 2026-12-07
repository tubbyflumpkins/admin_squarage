import { render, screen } from '@testing-library/react'
import { Field, controlProps, disabledLook, inputClass } from './Field'
import DateField from './DateField'
import { secondaryPill } from './pillClasses'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import Button from './Button'
import TextField from './TextField'
import MoneyField from './MoneyField'
import Select from './Select'
import Toggle from './Toggle'
import CheckCircle from './CheckCircle'
import InputsDemo from './demos/InputsDemo'

afterEach(() => vi.restoreAllMocks())

test('TextField is found by its label and shows its error', () => { render(<TextField label="Email" value="" onChange={() => {}} error="Required" />); expect(screen.getByLabelText('Email')).toBeInTheDocument(); expect(screen.getByText('Required')).toBeInTheDocument() })
test('MoneyField hands on exact cents on blur', async () => { const onChange = vi.fn(); render(<MoneyField label="Price" cents={null} onChange={onChange} />); await userEvent.type(screen.getByLabelText('Price'), '1,850.50'); await userEvent.tab(); expect(onChange).toHaveBeenLastCalledWith(185050) })
test('MoneyField refuses what is not an amount', async () => { const onChange = vi.fn(); render(<MoneyField label="Price" cents={null} onChange={onChange} />); await userEvent.type(screen.getByLabelText('Price'), 'abc'); await userEvent.tab(); expect(onChange).not.toHaveBeenCalled(); expect(screen.getByText('Enter an amount')).toBeInTheDocument() })
test('Select hands on null for the empty choice', async () => { const onChange = vi.fn(); render(<Select label="Owner" value="a" options={[{ value: 'a', label: 'A' }]} placeholder="Nobody" onChange={onChange} />); await userEvent.selectOptions(screen.getByLabelText('Owner'), ''); expect(onChange).toHaveBeenCalledWith(null) })
test('Toggle and CheckCircle work from the keyboard', async () => { const a = vi.fn(), b = vi.fn(); render(<><Toggle checked={false} onChange={a} label="On the website" /><CheckCircle checked={false} onChange={b} label="Print price cards" /></>); await userEvent.tab(); await userEvent.keyboard(' '); expect(a).toHaveBeenCalledWith(true); await userEvent.tab(); await userEvent.keyboard(' '); expect(b).toHaveBeenCalledWith(true) })
test('InputsDemo renders no h1 and logs no errors', () => { const err = vi.spyOn(console, 'error'); render(<InputsDemo />); expect(screen.queryAllByRole('heading', { level: 1 })).toHaveLength(0); expect(err).not.toHaveBeenCalled() })
test('Field, controlProps and inputClass live in Field.tsx and tie a control to its label and error', () => { render(<Field id="f" label="Name" error="Required"><input {...controlProps('f', 'Required')} className={inputClass} /></Field>); const input = screen.getByLabelText('Name'); expect(input).toHaveAttribute('aria-invalid', 'true'); expect(input).toHaveAttribute('aria-describedby', 'f-error'); expect(input.className).toContain('h-[38px]') })
test('A field error is announced when it appears', () => { render(<TextField label="Email" value="" onChange={() => {}} error="Required" />); expect(screen.getByRole('alert')).toHaveTextContent('Required') })
test('MoneyField hands on cents as they are typed, before any blur', async () => { const onChange = vi.fn(); render(<MoneyField label="Price" cents={null} onChange={onChange} />); await userEvent.type(screen.getByLabelText('Price'), '45'); expect(onChange).toHaveBeenLastCalledWith(4500); expect(screen.queryByText('Enter an amount')).toBeNull() })
test('MoneyField hands on null when emptied', async () => { const onChange = vi.fn(); render(<MoneyField label="Price" cents={4500} onChange={onChange} />); await userEvent.clear(screen.getByLabelText('Price')); expect(onChange).toHaveBeenLastCalledWith(null) })
test('MoneyField drops a refused entry when the parent sets a new amount', async () => { const { rerender } = render(<MoneyField label="Price" cents={null} onChange={() => {}} />); await userEvent.type(screen.getByLabelText('Price'), 'abc'); await userEvent.tab(); expect(screen.getByText('Enter an amount')).toBeInTheDocument(); rerender(<MoneyField label="Price" cents={500} onChange={() => {}} />); expect(screen.getByLabelText('Price')).toHaveValue('$5'); expect(screen.queryByText('Enter an amount')).toBeNull() })
test('MoneyField marks unreadable text invalid while it is typed, and clears it once it reads', async () => { const onChange = vi.fn(); render(<MoneyField label="Price" cents={null} onChange={onChange} />); const input = screen.getByLabelText<HTMLInputElement>('Price'); await userEvent.type(input, '1,8'); expect(input.checkValidity()).toBe(false); expect(onChange).toHaveBeenLastCalledWith(100); await userEvent.type(input, '50'); expect(input.checkValidity()).toBe(true); expect(onChange).toHaveBeenLastCalledWith(185000) })
test('MoneyField stops its form submitting an unreadable amount', async () => { const spy = vi.fn((e: React.FormEvent) => e.preventDefault()); function F() { const [cents, setCents] = useState<number | null>(null); return <form onSubmit={spy}><MoneyField label="Price" cents={cents} onChange={setCents} /><Button type="submit">Save</Button></form> } render(<F />); await userEvent.type(screen.getByLabelText('Price'), '1,8{Enter}'); expect(spy).not.toHaveBeenCalled(); await userEvent.click(screen.getByRole('button', { name: 'Save' })); expect(spy).not.toHaveBeenCalled(); await userEvent.type(screen.getByLabelText('Price'), '50{Enter}'); expect(spy).toHaveBeenCalledTimes(1) })
test('MoneyField drops the invalid mark when the parent sets a new amount', async () => { const { rerender } = render(<MoneyField label="Price" cents={null} onChange={() => {}} />); const input = screen.getByLabelText<HTMLInputElement>('Price'); await userEvent.type(input, 'abc'); expect(input.checkValidity()).toBe(false); rerender(<MoneyField label="Price" cents={500} onChange={() => {}} />); expect(input.checkValidity()).toBe(true) })
test('TextField hands autoComplete to its input', () => { render(<TextField label="Password" type="password" autoComplete="current-password" value="" onChange={() => {}} />); expect(screen.getByLabelText('Password')).toHaveAttribute('autocomplete', 'current-password') })

test('every field hands name, required and disabled to its control', () => {
  render(
    <>
      <TextField label="Name" name="name" required disabled value="" onChange={() => {}} />
      <TextField label="Notes" name="notes" required disabled multiline value="" onChange={() => {}} />
      <MoneyField label="Price" name="price" required disabled cents={null} onChange={() => {}} />
      <DateField label="Due" name="due" required disabled value={null} onChange={() => {}} />
      <Select label="Owner" name="owner" required disabled value={null} options={[{ value: 'a', label: 'A' }]} onChange={() => {}} />
    </>,
  )
  for (const [label, name] of [['Name', 'name'], ['Notes', 'notes'], ['Price', 'price'], ['Due', 'due'], ['Owner', 'owner']]) {
    const control = screen.getByLabelText(label)
    expect(control).toHaveAttribute('name', name)
    expect(control).toBeRequired()
    expect(control).toBeDisabled()
    expect(control.className).toContain(disabledLook)
  }
})
test('fields are enabled and optional unless told', () => { render(<><MoneyField label="Price" cents={null} onChange={() => {}} /><DateField label="Due" value={null} onChange={() => {}} /></>); expect(screen.getByLabelText('Price')).toBeEnabled(); expect(screen.getByLabelText('Price')).not.toBeRequired(); expect(screen.getByLabelText('Due')).toBeEnabled() })
test('the disabled look is the secondary button\'s', () => { expect(secondaryPill).toContain(disabledLook) })
test('TextField takes type url', () => { render(<TextField label="Site" type="url" value="" onChange={() => {}} />); expect(screen.getByLabelText('Site')).toHaveAttribute('type', 'url') })
test('a disabled Toggle cannot be flipped and wears the disabled look', async () => { const onChange = vi.fn(); render(<Toggle label="On the website" checked={false} onChange={onChange} disabled />); const t = screen.getByRole('switch', { name: 'On the website' }); expect(t).toBeDisabled(); await userEvent.click(t); expect(onChange).not.toHaveBeenCalled(); expect(t.className).toContain(disabledLook) })
test('a disabled CheckCircle wears the same disabled look', () => { render(<CheckCircle label="Paid" checked disabled onChange={() => {}} />); const c = screen.getByRole('checkbox', { name: 'Paid' }); expect(c).toBeDisabled(); expect(c.className).toContain(disabledLook); expect(c.className).not.toContain('opacity-40') })
test('InputsDemo shows every field disabled', () => { render(<InputsDemo />); for (const label of ['Disabled text', 'Disabled amount', 'Disabled day', 'Disabled choice']) expect(screen.getByLabelText(label)).toBeDisabled(); expect(screen.getByRole('switch', { name: 'Locked' })).toBeDisabled() })
