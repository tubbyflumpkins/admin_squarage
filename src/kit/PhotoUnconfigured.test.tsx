import { render } from '@testing-library/react'
import Photo from './Photo'

// next/image refuses a host its config does not name (in development it throws: a dev server whose
// NEXT_PUBLIC_PHOTO_HOST changed after it read next.config.ts). Photo then draws the address as it is: slower,
// never a broken page.
vi.mock('next/image', () => ({
  getImageProps: () => {
    throw new Error('hostname is not configured under images')
  },
}))

afterEach(() => vi.unstubAllEnvs())

test('Photo draws a store photo as it is when the optimizer refuses its host', () => {
  const host = 'teststore123.public.blob.vercel-storage.com'
  vi.stubEnv('NEXT_PUBLIC_PHOTO_HOST', host)
  const src = `https://${host}/catalog/shopify/the-holly/1-holly.png`
  const { container } = render(<Photo src={src} alt="The Holly" />)
  const img = container.querySelector('img')!
  expect(img).toHaveAttribute('src', src)
  expect(img).not.toHaveAttribute('srcset')
})
