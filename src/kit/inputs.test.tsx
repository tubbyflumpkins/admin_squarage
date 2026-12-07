import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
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
