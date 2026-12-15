import { act, fireEvent, render, screen } from '@testing-library/react'
import Photo from './Photo'
import DisplayDemo from './demos/DisplayDemo'

beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }))
afterEach(() => vi.unstubAllGlobals())

test('Photo draws an http, https or site-relative address as a lazy image named by its alt, sending no referrer', () => {
  const { container, rerender } = render(<Photo src="https://store.example/p/a.jpg" alt="The Warped shelf in walnut" />)
  const img = screen.getByRole('img', { name: 'The Warped shelf in walnut' })
  expect(img.tagName).toBe('IMG')
  expect(img).toHaveAttribute('src', 'https://store.example/p/a.jpg')
  expect(img).toHaveAttribute('loading', 'lazy')
  expect(img).toHaveAttribute('referrerpolicy', 'no-referrer')
  rerender(<Photo src="/images/kit/stool.svg" alt="A stool" />)
  expect(container.querySelector('img')).toHaveAttribute('src', '/images/kit/stool.svg')
})

test.each([null, '', 'javascript:alert(1)', 'data:image/png;base64,AAAA', '//evil.example/x.png', '/\\evil.example', 'ftp://example.com/a.png', 'images/a.png'])(
  'Photo never loads %j: a quiet gray box with no icon, still named by its alt',
  (src) => {
    const { container } = render(<Photo src={src} alt="The Holly table" />)
    expect(container.querySelector('img')).toBeNull()
    const box = screen.getByRole('img', { name: 'The Holly table' })
    expect(box.tagName).toBe('SPAN')
    expect(box).toBeEmptyDOMElement()
  },
)

test('Photo with an empty alt is decorative, its fallback hidden from a screen reader', () => {
  const { container } = render(<Photo src={null} alt="" />)
  expect(screen.queryByRole('img')).toBeNull()
  expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true')
})

test('Photo falls back to the gray box when the image fails to load, and tries a new address after', () => {
  const { container, rerender } = render(<Photo src="https://store.example/a.jpg" alt="A" />)
  fireEvent.error(container.querySelector('img')!)
  expect(container.querySelector('img')).toBeNull()
  expect(screen.getByRole('img', { name: 'A' })).toBeEmptyDOMElement()
  rerender(<Photo src="https://store.example/b.jpg" alt="A" />)
  expect(container.querySelector('img')).toHaveAttribute('src', 'https://store.example/b.jpg')
})

test('Photo sets its shape by ratio, its fit, and rounds its corners unless told not to', () => {
  const classes = (el: Element | null) => (el as HTMLElement).className.split(/\s+/)
  const { container, rerender } = render(<Photo src="/a.png" alt="" />)
  expect(classes(container.firstElementChild)).toEqual(expect.arrayContaining(['aspect-square', 'rounded-xl']))
  expect(classes(container.querySelector('img'))).toContain('object-cover')
  rerender(<Photo src="/a.png" alt="" ratio="portrait" fit="contain" rounded={false} />)
  expect(classes(container.firstElementChild)).toContain('aspect-[4/5]')
  expect(classes(container.firstElementChild)).not.toContain('rounded-xl')
  expect(classes(container.querySelector('img'))).toContain('object-contain')
  rerender(<Photo src="/a.png" alt="" ratio="wide" />)
  expect(classes(container.firstElementChild)).toContain('aspect-[3/2]')
})

describe("Photo asks Next's optimizer for a photo in our store, at a size that fits where it is drawn", () => {
  // Invented: the store's real host is never written in this repo
  const HOST = 'teststore123.public.blob.vercel-storage.com'
  const OURS = `https://${HOST}/catalog/shopify/the-holly/1-holly.png`
  afterEach(() => vi.unstubAllEnvs())

  test('our host: the optimizer at widths it serves, the browser picking by sizes; never the original', () => {
    vi.stubEnv('NEXT_PUBLIC_PHOTO_HOST', HOST)
    const { container } = render(<Photo src={OURS} alt="The Holly" sizes="16rem" />)
    const img = container.querySelector('img')!
    const optimized = `/_next/image?url=${encodeURIComponent(OURS)}`
    expect(img.getAttribute('src')!.startsWith(`${optimized}&w=`)).toBe(true)
    expect(img.getAttribute('src')).toMatch(/&w=\d+&q=75$/)
    expect(img).toHaveAttribute('sizes', '16rem')
    const candidates = img.getAttribute('srcset')!.split(', ')
    expect(candidates.length).toBeGreaterThan(1)
    for (const candidate of candidates) expect(candidate).toMatch(/^\/_next\/image\?url=[^ ]+&w=\d+&q=75 \d+w$/)
    expect(container.innerHTML).not.toContain(`"${OURS}"`)
    expect(img).toHaveAttribute('loading', 'lazy')
    expect(img).toHaveAttribute('referrerpolicy', 'no-referrer')
    expect(img).toHaveAttribute('alt', 'The Holly')
  })

  test('a size where none is given: about a grid tile', () => {
    vi.stubEnv('NEXT_PUBLIC_PHOTO_HOST', HOST)
    const { container } = render(<Photo src={OURS} alt="" />)
    expect(container.querySelector('img')).toHaveAttribute('sizes', '16rem')
  })

  test.each([
    ['another host', 'https://cdn.shopify.com/s/files/1/holly.png?v=1&width=1600', HOST],
    ['a path on this site', '/presets/preset-warped.svg', HOST],
    ['a repo backup of a store photo (PHOTO_BACKUP)', '/photo-backup/catalog/shopify/the-holly/1-holly.png.jpg', HOST],
    ['a host only ending like ours', `https://evil${HOST}/catalog/a.jpg`, HOST],
    ['our address with the variable unset', OURS, undefined],
    ['our address with the variable not a host', OURS, `https://${HOST}`],
  ])('as it is: %s', (_, src, host) => {
    if (host !== undefined) vi.stubEnv('NEXT_PUBLIC_PHOTO_HOST', host)
    else vi.stubEnv('NEXT_PUBLIC_PHOTO_HOST', undefined)
    const { container } = render(<Photo src={src} alt="" />)
    const img = container.querySelector('img')!
    expect(img).toHaveAttribute('src', src)
    expect(img).not.toHaveAttribute('srcset')
    expect(img).not.toHaveAttribute('sizes')
  })

  test("the optimizer failing (402 past the plan's limit, a 5xx, its fetch timing out) falls back to the plain address once, then the gray box; a new src starts over", () => {
    vi.stubEnv('NEXT_PUBLIC_PHOTO_HOST', HOST)
    const { container, rerender } = render(<Photo src={OURS} alt="The Holly" />)
    expect(container.querySelector('img')!.getAttribute('src')).toMatch(/^\/_next\/image\?/)
    fireEvent.error(container.querySelector('img')!)
    const plain = container.querySelector('img')!
    expect(plain).toHaveAttribute('src', OURS)
    expect(plain).not.toHaveAttribute('srcset')
    expect(plain).not.toHaveAttribute('sizes')
    fireEvent.error(plain)
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByRole('img', { name: 'The Holly' })).toBeEmptyDOMElement()
    // Gray for good: nothing more is tried for that address
    rerender(<Photo src={OURS} alt="The Holly" />)
    expect(container.querySelector('img')).toBeNull()
    const next = OURS.replace('1-holly', '2-holly')
    rerender(<Photo src={next} alt="The Holly" />)
    expect(container.querySelector('img')!.getAttribute('src')).toMatch(/^\/_next\/image\?url=/)
    expect(new URL(container.querySelector('img')!.getAttribute('src')!, 'http://x').searchParams.get('url')).toBe(next)
  })

  test('a loaded image with no width is asked to decode; only a rejection while it is still on the page, loaded and widthless falls back', async () => {
    vi.stubEnv('NEXT_PUBLIC_PHOTO_HOST', HOST)
    let width = 0
    const rejections: ((error: Error) => void)[] = []
    const spies = [
      vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true),
      vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockImplementation(() => width),
    ]
    const before = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'decode')
    Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: () => new Promise((_, reject) => rejections.push(reject)) })
    try {
      // It loaded after all by the time decode() rejected: nothing changes
      const { container, unmount } = render(<Photo src={OURS} alt="A" />)
      const optimized = container.querySelector('img')!.getAttribute('src')
      width = 800
      await act(async () => rejections.shift()!(new Error('EncodingError')))
      expect(container.querySelector('img')!.getAttribute('src')).toBe(optimized)
      unmount()
      // Still widthless: the plain address, as for a failed load
      width = 0
      const again = render(<Photo src={OURS} alt="A" />)
      await act(async () => rejections.shift()!(new Error('EncodingError')))
      expect(again.container.querySelector('img')!.getAttribute('src')).toBe(OURS)
    } finally {
      for (const spy of spies) spy.mockRestore()
      if (before) Object.defineProperty(HTMLImageElement.prototype, 'decode', before)
      else delete (HTMLImageElement.prototype as { decode?: unknown }).decode
    }
  })

  test('an address drawn as it is goes straight to the gray box on its one failure: there is nothing plainer to try', () => {
    vi.stubEnv('NEXT_PUBLIC_PHOTO_HOST', HOST)
    const { container } = render(<Photo src="https://cdn.shopify.com/s/files/1/holly.png" alt="A" />)
    fireEvent.error(container.querySelector('img')!)
    expect(container.querySelector('img')).toBeNull()
  })

  test('the box is reserved as before, and a failed load still falls back to the gray box', () => {
    vi.stubEnv('NEXT_PUBLIC_PHOTO_HOST', HOST)
    const { container } = render(<Photo src={OURS} alt="A" ratio="portrait" />)
    expect((container.firstElementChild as HTMLElement).className.split(/\s+/)).toEqual(expect.arrayContaining(['relative', 'aspect-[4/5]']))
    expect((container.querySelector('img') as HTMLElement).className.split(/\s+/)).toEqual(expect.arrayContaining(['absolute', 'inset-0', 'size-full']))
    fireEvent.error(container.querySelector('img')!)
    fireEvent.error(container.querySelector('img')!)
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByRole('img', { name: 'A' })).toBeEmptyDOMElement()
  })
})

test('DisplayDemo shows Photo and MediaCard', () => {
  render(<DisplayDemo />)
  expect(screen.getByRole('heading', { level: 2, name: 'Photo' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { level: 2, name: 'Media card' })).toBeInTheDocument()
})
