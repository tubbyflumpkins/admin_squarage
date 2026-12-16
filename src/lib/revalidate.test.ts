import { revalidatePath } from 'next/cache'
import { revalidateOffice } from './revalidate'

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

test('revalidateOffice revalidates everything under the root layout, once', () => {
  revalidateOffice()
  expect(revalidatePath).toHaveBeenCalledTimes(1)
  expect(revalidatePath).toHaveBeenCalledWith('/', 'layout')
})
