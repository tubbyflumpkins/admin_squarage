import { fireEvent, render, screen } from '@testing-library/react'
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
import TimeField from './TimeField'
import MeasureField from './MeasureField'
import NumberField from './NumberField'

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
test('MoneyField says on every change whether its text is an amount, for a button outside a form that reads the last cents handed on', async () => { const onChange = vi.fn(); const onReadable = vi.fn(); render(<MoneyField label="Price" cents={2000} onChange={onChange} onReadable={onReadable} />); const field = screen.getByLabelText('Price'); await userEvent.clear(field); expect(onReadable).toHaveBeenLastCalledWith(true); await userEvent.type(field, '5'); expect(onReadable).toHaveBeenLastCalledWith(true); await userEvent.type(field, ',5'); expect(onReadable).toHaveBeenLastCalledWith(false); expect(onChange).toHaveBeenLastCalledWith(500); await userEvent.tab(); expect(onReadable).toHaveBeenLastCalledWith(false); await userEvent.clear(field); await userEvent.type(field, '5.50'); expect(onReadable).toHaveBeenLastCalledWith(true); expect(onChange).toHaveBeenLastCalledWith(550) })
test('MoneyField hands on null when emptied', async () => { const onChange = vi.fn(); render(<MoneyField label="Price" cents={4500} onChange={onChange} />); await userEvent.clear(screen.getByLabelText('Price')); expect(onChange).toHaveBeenLastCalledWith(null) })
test('MoneyField drops a refused entry when the parent sets a new amount', async () => { const { rerender } = render(<MoneyField label="Price" cents={null} onChange={() => {}} />); await userEvent.type(screen.getByLabelText('Price'), 'abc'); await userEvent.tab(); expect(screen.getByText('Enter an amount')).toBeInTheDocument(); rerender(<MoneyField label="Price" cents={500} onChange={() => {}} />); expect(screen.getByLabelText('Price')).toHaveValue('$5'); expect(screen.queryByText('Enter an amount')).toBeNull() })
test('MoneyField marks unreadable text invalid while it is typed, and clears it once it reads', async () => { const onChange = vi.fn(); render(<MoneyField label="Price" cents={null} onChange={onChange} />); const input = screen.getByLabelText<HTMLInputElement>('Price'); await userEvent.type(input, '1,8'); expect(input.checkValidity()).toBe(false); expect(onChange).toHaveBeenLastCalledWith(100); await userEvent.type(input, '50'); expect(input.checkValidity()).toBe(true); expect(onChange).toHaveBeenLastCalledWith(185000) })
test('MoneyField stops its form submitting an unreadable amount', async () => { const spy = vi.fn((e: React.FormEvent) => e.preventDefault()); function F() { const [cents, setCents] = useState<number | null>(null); return <form onSubmit={spy}><MoneyField label="Price" cents={cents} onChange={setCents} /><Button type="submit">Save</Button></form> } render(<F />); await userEvent.type(screen.getByLabelText('Price'), '1,8{Enter}'); expect(spy).not.toHaveBeenCalled(); await userEvent.click(screen.getByRole('button', { name: 'Save' })); expect(spy).not.toHaveBeenCalled(); await userEvent.type(screen.getByLabelText('Price'), '50{Enter}'); expect(spy).toHaveBeenCalledTimes(1) })
test('MoneyField drops the invalid mark when the parent sets a new amount', async () => { const { rerender } = render(<MoneyField label="Price" cents={null} onChange={() => {}} />); const input = screen.getByLabelText<HTMLInputElement>('Price'); await userEvent.type(input, 'abc'); expect(input.checkValidity()).toBe(false); rerender(<MoneyField label="Price" cents={500} onChange={() => {}} />); expect(input.checkValidity()).toBe(true) })
test('a multiline TextField is 4 lines tall unless given rows', () => { render(<><TextField label="Short" multiline value="" onChange={() => {}} /><TextField label="Long" multiline rows={14} value="" onChange={() => {}} /></>); expect(screen.getByLabelText('Short')).toHaveAttribute('rows', '4'); expect(screen.getByLabelText('Long')).toHaveAttribute('rows', '14') })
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
test('a readOnly TextField shows its value, is focusable, and takes no typing', async () => { const onChange = vi.fn(); render(<TextField label="Link" value="https://example.com/pay/x" onChange={onChange} readOnly />); const field = screen.getByLabelText('Link'); expect(field).toHaveValue('https://example.com/pay/x'); expect(field).toHaveAttribute('readonly'); expect(field).not.toBeDisabled(); await userEvent.type(field, 'abc'); expect(onChange).not.toHaveBeenCalled(); expect(field).toHaveValue('https://example.com/pay/x') })
test('TextField takes type url', () => { render(<TextField label="Site" type="url" value="" onChange={() => {}} />); expect(screen.getByLabelText('Site')).toHaveAttribute('type', 'url') })
test('a disabled Toggle cannot be flipped and wears the disabled look', async () => { const onChange = vi.fn(); render(<Toggle label="On the website" checked={false} onChange={onChange} disabled />); const t = screen.getByRole('switch', { name: 'On the website' }); expect(t).toBeDisabled(); await userEvent.click(t); expect(onChange).not.toHaveBeenCalled(); expect(t.className).toContain(disabledLook) })
test('a disabled CheckCircle wears the same disabled look', () => { render(<CheckCircle label="Paid" checked disabled onChange={() => {}} />); const c = screen.getByRole('checkbox', { name: 'Paid' }); expect(c).toBeDisabled(); expect(c.className).toContain(disabledLook); expect(c.className).not.toContain('opacity-40') })
test('InputsDemo shows every field disabled', () => { render(<InputsDemo />); for (const label of ['Disabled text', 'Disabled amount', 'Disabled day', 'Disabled choice']) expect(screen.getByLabelText(label)).toBeDisabled(); expect(screen.getByRole('switch', { name: 'Locked' })).toBeDisabled() })

test('TimeField is the browser time input, found by its label, handing on HH:MM or null', async () => {
  const onChange = vi.fn()
  const { rerender } = render(<TimeField label="Starts" value="09:30" onChange={onChange} />)
  const input = screen.getByLabelText('Starts')
  expect(input).toHaveAttribute('type', 'time')
  expect(input).toHaveValue('09:30')
  expect(input.className).toContain('h-[38px]')
  await userEvent.clear(input)
  expect(onChange).toHaveBeenLastCalledWith(null)
  rerender(<TimeField label="Starts" value={null} onChange={onChange} />)
  // jsdom cannot type into a time input key by key; the browser hands on the whole time at once
  fireEvent.change(screen.getByLabelText('Starts'), { target: { value: '14:05' } })
  expect(onChange).toHaveBeenLastCalledWith('14:05')
})
test('TimeField shows its error', () => { render(<TimeField label="Ends" value={null} onChange={() => {}} error="Ends before it starts" />); expect(screen.getByLabelText('Ends')).toHaveAttribute('aria-invalid', 'true'); expect(screen.getByRole('alert')).toHaveTextContent('Ends before it starts') })

test('NumberField takes whole numbers, hands on null when emptied, and passes min and max', async () => {
  const onChange = vi.fn()
  function F() { const [n, setN] = useState<number | null>(3); return <NumberField label="Remind me" value={n} onChange={(v) => { onChange(v); setN(v) }} min={0} max={30} /> }
  render(<F />)
  const input = screen.getByLabelText('Remind me')
  expect(input).toHaveValue(3)
  expect(input).toHaveAttribute('min', '0')
  expect(input).toHaveAttribute('max', '30')
  expect(input).toHaveAttribute('step', '1')
  expect(input.className).toContain('h-[38px]')
  await userEvent.clear(input)
  expect(onChange).toHaveBeenLastCalledWith(null)
  await userEvent.type(input, '14')
  expect(onChange).toHaveBeenLastCalledWith(14)
})
test('NumberField never hands on a fraction', async () => {
  const onChange = vi.fn()
  render(<NumberField label="Count" value={null} onChange={onChange} />)
  await userEvent.type(screen.getByLabelText('Count'), '2.5')
  expect(onChange).not.toHaveBeenCalledWith(2.5)
  for (const [n] of onChange.mock.calls) expect(n === null || Number.isInteger(n)).toBe(true)
})
test('NumberField shows its suffix beside it, tied to the input, and its error', () => {
  render(<NumberField label="Repeat every" value={2} onChange={() => {}} suffix="days" error="At least 1" />)
  const input = screen.getByLabelText('Repeat every')
  expect(input).toHaveAccessibleDescription(/days/)
  expect(input).toHaveAccessibleDescription(/At least 1/)
  expect(input).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getByRole('alert')).toHaveTextContent('At least 1')
})
test('TimeField and NumberField hand name, required and disabled to their control, with the disabled look', () => {
  render(<><TimeField label="Starts" name="starts" required disabled value={null} onChange={() => {}} /><NumberField label="Days" name="days" required disabled value={null} onChange={() => {}} /></>)
  for (const [label, name] of [['Starts', 'starts'], ['Days', 'days']]) {
    const control = screen.getByLabelText(label)
    expect(control).toHaveAttribute('name', name)
    expect(control).toBeRequired()
    expect(control).toBeDisabled()
    expect(control.className).toContain(disabledLook)
  }
})
test('InputsDemo shows the time and number fields, and each disabled', () => {
  render(<InputsDemo />)
  for (const name of ['Time field', 'Number field']) expect(screen.getByRole('heading', { level: 2, name })).toBeInTheDocument()
  for (const label of ['Disabled time', 'Disabled number']) expect(screen.getByLabelText(label)).toBeDisabled()
})
test('NumberField marks the box invalid while it holds no whole number in range, and clears it once it does', () => {
  const onChange = vi.fn()
  render(<NumberField label="Days" value={3} onChange={onChange} min={1} max={30} />)
  const input = screen.getByLabelText('Days') as HTMLInputElement
  fireEvent.change(input, { target: { value: '2.5' } })
  expect(input.validity.customError).toBe(true)
  expect(input.checkValidity()).toBe(false)
  fireEvent.change(input, { target: { value: '40' } })
  expect(input.validity.customError).toBe(true)
  expect(input.validationMessage).toBe('Enter a whole number from 1 to 30')
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: '12' } })
  expect(input.validity.customError).toBe(false)
  expect(onChange).toHaveBeenLastCalledWith(12)
  fireEvent.change(input, { target: { value: '2.5' } })
  fireEvent.change(input, { target: { value: '' } })
  expect(input.validity.customError).toBe(false)
  expect(onChange).toHaveBeenLastCalledWith(null)
})
test('NumberField drops the invalid mark when the parent sets a new value', () => {
  const { rerender } = render(<NumberField label="Days" value={3} onChange={() => {}} />)
  const input = screen.getByLabelText('Days') as HTMLInputElement
  fireEvent.change(input, { target: { value: '2.5' } })
  expect(input.validity.customError).toBe(true)
  rerender(<NumberField label="Days" value={4} onChange={() => {}} />)
  expect(input.validity.customError).toBe(false)
})
test('NumberField stops its form submitting what is not a whole number', () => {
  const submit = vi.fn((e: React.FormEvent) => e.preventDefault())
  render(<form onSubmit={submit}><NumberField label="Days" value={3} onChange={() => {}} /><button type="submit">Save</button></form>)
  fireEvent.change(screen.getByLabelText('Days'), { target: { value: '2.5' } })
  expect((screen.getByLabelText('Days').closest('form') as HTMLFormElement).checkValidity()).toBe(false)
})
test('Select hideLabel keeps its name for a screen reader and draws no label above', () => { render(<Select label="State of Chuck" hideLabel value="a" options={[{ value: 'a', label: 'A' }]} onChange={() => {}} />); expect(screen.getByLabelText('State of Chuck')).toBeInTheDocument(); expect(screen.getByText('State of Chuck').className).toBe('sr-only') })
test('Select hideEmpty offers no empty choice while it holds a value, and keeps it while it holds none', () => { const options = [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]; const { rerender } = render(<Select label="State" hideEmpty value="a" options={options} onChange={() => {}} />); expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['A', 'B']); rerender(<Select label="State" hideEmpty value={null} options={options} onChange={() => {}} />); expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['', 'A', 'B']); expect(screen.getByLabelText('State')).toHaveValue('') })
test('Select compact is a sm Button tall, for a list row; otherwise it is the fields 38px', () => { render(<><Select label="Row" compact value="a" options={[{ value: 'a', label: 'A' }]} onChange={() => {}} /><Select label="Form" value="a" options={[{ value: 'a', label: 'A' }]} onChange={() => {}} /></>); expect(screen.getByLabelText('Row').className).toContain('h-8'); expect(screen.getByLabelText('Row').className).not.toContain('h-[38px]'); expect(screen.getByLabelText('Form').className).toContain('h-[38px]') })
test('InputsDemo shows a Select for a list row: compact, its label hidden, no empty choice', () => { render(<InputsDemo />); const select = screen.getByLabelText('State of the Chuck'); expect(select.className).toContain('h-8'); expect(screen.getByText('State of the Chuck').className).toBe('sr-only'); expect(Array.from(select.querySelectorAll('option')).map((o) => o.textContent)).toEqual(['To build', 'Building', 'Ready', 'Delivered']) })

test('MeasureField hands on exactly what is typed, a half-typed number too, and shows its unit inside the box', async () => {
  const onChange = vi.fn()
  function F() {
    const [text, setText] = useState('')
    return <MeasureField label="Length" value={text} onChange={(t) => { onChange(t); setText(t) }} unit="in" unitName="inches" />
  }
  render(<F />)
  const input = screen.getByLabelText('Length, inches')
  expect(input).toHaveAttribute('inputmode', 'decimal')
  expect(input.className).toContain('h-[38px]')
  await userEvent.type(input, '12.')
  expect(onChange.mock.calls.map(([t]) => t)).toEqual(['1', '12', '12.'])
  expect(input).toHaveValue('12.')
  expect(screen.getByText('in')).toHaveAttribute('aria-hidden', 'true')
})
test('MeasureField marks itself invalid and names the words that say why, only while it is invalid', () => {
  const { rerender } = render(<><MeasureField label="Height" value="200" onChange={() => {}} unit="in" unitName="inches" invalid describedBy="why" /><p id="why">Too big.</p></>)
  expect(screen.getByLabelText('Height, inches')).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getByLabelText('Height, inches')).toHaveAccessibleDescription('Too big.')
  rerender(<><MeasureField label="Height" value="20" onChange={() => {}} unit="in" unitName="inches" describedBy="why" /><p id="why">Too big.</p></>)
  expect(screen.getByLabelText('Height, inches')).not.toHaveAttribute('aria-invalid')
  expect(screen.getByLabelText('Height, inches')).not.toHaveAttribute('aria-describedby')
})
