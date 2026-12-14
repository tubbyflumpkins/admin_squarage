import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import FilePicker from './FilePicker'
import InputsDemo from './demos/InputsDemo'

test('FilePicker is a kit Button that opens a hidden file input with the accept and multiple given', async () => {
  const { container } = render(<FilePicker label="Add photos" accept="image/*" multiple onFiles={() => {}} />)
  const button = screen.getByRole('button', { name: 'Add photos' })
  expect(button).toHaveAttribute('type', 'button')
  expect(button.className.split(/\s+/)).toContain('h-[38px]')
  const input = container.querySelector('input[type="file"]') as HTMLInputElement
  expect(input).toHaveAttribute('accept', 'image/*')
  expect(input.multiple).toBe(true)
  expect(input).not.toBeVisible()
  expect(input.tabIndex).toBe(-1)
  const click = vi.spyOn(input, 'click')
  await userEvent.click(button)
  expect(click).toHaveBeenCalledTimes(1)
})

test('FilePicker hands over the files picked, and takes a second pick of the same file', async () => {
  const onFiles = vi.fn()
  const { container } = render(<FilePicker label="Add photos" accept="image/*" multiple onFiles={onFiles} />)
  const input = container.querySelector('input[type="file"]') as HTMLInputElement
  const a = new File(['a'], 'a.jpg', { type: 'image/jpeg' })
  const b = new File(['b'], 'b.png', { type: 'image/png' })
  await userEvent.upload(input, [a, b])
  expect(onFiles).toHaveBeenLastCalledWith([a, b])
  expect(input.value).toBe('')
  await userEvent.upload(input, [a])
  await userEvent.upload(input, [a])
  expect(onFiles).toHaveBeenCalledTimes(3)
  expect(onFiles).toHaveBeenLastCalledWith([a])
})

test('FilePicker takes one file unless multiple, and a disabled one opens nothing', async () => {
  const { container } = render(<FilePicker label="Add a drawing" accept="image/png" disabled onFiles={() => {}} />)
  const input = container.querySelector('input[type="file"]') as HTMLInputElement
  expect(input.multiple).toBe(false)
  expect(input).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Add a drawing' })).toBeDisabled()
})

test('FilePicker is a sm Button when asked, for a card\'s title row', () => {
  render(<FilePicker label="Add photos" accept="image/*" size="sm" onFiles={() => {}} />)
  expect(screen.getByRole('button', { name: 'Add photos' }).className.split(/\s+/)).toContain('h-8')
})

test('InputsDemo shows FilePicker', () => {
  render(<InputsDemo />)
  expect(screen.getByRole('heading', { level: 2, name: 'File picker' })).toBeInTheDocument()
})
