// The SDK's browser upload and the action are stood in: these tests never reach the store or the server.
const stand = vi.hoisted(() => ({ upload: vi.fn(), addPhoto: vi.fn() }))
vi.mock('@vercel/blob/client', () => ({ upload: stand.upload }))
vi.mock('./actions', () => ({ addPhoto: stand.addPhoto }))

import { UPLOAD_ROUTE, measure, sendPhotos } from './upload'

const P = '0b6c1a8e-1111-4222-8333-944455556666'
const STORE = 'https://teststore123.public.blob.vercel-storage.com'

/** A picked file of this type and size (its bytes are not read: the stand-in decoder says what it holds). */
function file(name: string, type = 'image/jpeg', bytes = 1_000): File {
  const picked = new File(['x'], name, { type })
  Object.defineProperty(picked, 'size', { value: bytes })
  return picked
}

/** What the browser's decoder makes of each file, by name: its size, or null when it cannot read it. */
let decoded: Record<string, { width: number; height: number } | null>
const closed: string[] = []

beforeEach(() => {
  decoded = {}
  closed.length = 0
  vi.stubGlobal('createImageBitmap', async (picked: File) => {
    const size = decoded[picked.name]
    if (!size) throw new DOMException('The source image could not be decoded.', 'InvalidStateError')
    return { ...size, close: () => closed.push(picked.name) }
  })
  stand.upload.mockReset().mockImplementation(async (pathname: string) => ({ url: `${STORE}/${pathname.replace(/(\.\w+)$/, '-Rnd123$1')}`, pathname }))
  stand.addPhoto.mockReset().mockResolvedValue({ ok: true, data: { id: 'ph1' } })
})
afterEach(() => vi.unstubAllGlobals())

test("measure: the picture's width and height as the browser decodes it, the decoded picture let go", async () => {
  decoded['a.jpg'] = { width: 4032, height: 3024 }
  expect(await measure(file('a.jpg'))).toEqual({ width: 4032, height: 3024 })
  expect(closed).toEqual(['a.jpg'])
  expect(await measure(file('broken.jpg'))).toBeNull()
})

test('each file measured, uploaded to its own path through the token route, then recorded, one at a time, the line counting along', async () => {
  decoded = { 'Desk front.JPG': { width: 4032, height: 3024 }, 'b.png': { width: 800, height: 600 } }
  const order: string[] = []
  stand.upload.mockImplementation(async (pathname: string) => {
    order.push(`upload ${pathname}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
    return { url: `${STORE}/${pathname}`, pathname }
  })
  stand.addPhoto.mockImplementation(async (input: { url: string }) => {
    order.push(`add ${input.url}`)
    return { ok: true, data: { id: 'x' } }
  })
  const steps: [number, number][] = []
  const failures = await sendPhotos(P, [file('Desk front.JPG'), file('b.png', 'image/png')], (at, total) => steps.push([at, total]))
  expect(failures).toEqual([])
  expect(steps).toEqual([
    [1, 2],
    [2, 2],
  ])
  expect(order).toEqual([
    `upload catalog/${P}/desk-front.jpg`,
    `add ${STORE}/catalog/${P}/desk-front.jpg`,
    `upload catalog/${P}/b.png`,
    `add ${STORE}/catalog/${P}/b.png`,
  ])
  expect(stand.upload.mock.calls[0][1]).toBeInstanceOf(File)
  expect(stand.upload.mock.calls[0][2]).toEqual({ access: 'public', handleUploadUrl: UPLOAD_ROUTE, contentType: 'image/jpeg' })
  expect(UPLOAD_ROUTE).toBe('/api/catalog/upload')
  expect(stand.addPhoto.mock.calls[0][0]).toEqual({ productId: P, url: `${STORE}/catalog/${P}/desk-front.jpg`, width: 4032, height: 3024 })
})

test('a file that fails is named with why, and the rest carry on', async () => {
  decoded = { 'ok.jpg': { width: 10, height: 10 }, 'huge.jpg': { width: 10, height: 10 }, 'wide.png': { width: 20_001, height: 10 }, 'lost.jpg': { width: 10, height: 10 }, 'refused.webp': { width: 10, height: 10 } }
  stand.upload.mockImplementation(async (pathname: string) => {
    if (pathname.endsWith('lost.jpg')) throw new Error('Vercel Blob: Failed to  retrieve the client token')
    return { url: `${STORE}/${pathname}`, pathname }
  })
  stand.addPhoto.mockImplementation(async (input: { url: string }) =>
    input.url.endsWith('refused.webp') ? { ok: false, message: 'That file is not in the photo store.' } : { ok: true, data: { id: 'x' } },
  )
  const files = [
    file('IMG_1.HEIC', 'image/heic'),
    file('huge.jpg', 'image/jpeg', 25 * 1024 * 1024 + 1),
    file('broken.jpg'),
    file('wide.png', 'image/png'),
    file('lost.jpg'),
    file('refused.webp', 'image/webp'),
    file('ok.jpg'),
  ]
  const steps: number[] = []
  expect(await sendPhotos(P, files, (at) => steps.push(at))).toEqual([
    { name: 'IMG_1.HEIC', why: 'It is not a JPEG, PNG or WebP.' },
    { name: 'huge.jpg', why: 'It is over 25 MB.' },
    { name: 'broken.jpg', why: 'It could not be read as a picture.' },
    { name: 'wide.png', why: 'It is over 20,000 pixels on a side.' },
    { name: 'lost.jpg', why: 'It did not upload. Try again.' },
    { name: 'refused.webp', why: 'That file is not in the photo store.' },
  ])
  expect(steps).toEqual([1, 2, 3, 4, 5, 6, 7])
  // Only the files that could go were sent; the one refused on its type, size or picture never left the browser
  expect(stand.upload.mock.calls.map(([pathname]) => pathname)).toEqual([`catalog/${P}/lost.jpg`, `catalog/${P}/refused.webp`, `catalog/${P}/ok.jpg`])
  expect(stand.addPhoto).toHaveBeenCalledTimes(2)
})

test('an action that throws (the request never came back) is a failure, not a throw', async () => {
  decoded = { 'a.jpg': { width: 10, height: 10 } }
  stand.addPhoto.mockRejectedValue(new Error('network'))
  expect(await sendPhotos(P, [file('a.jpg')], () => {})).toEqual([{ name: 'a.jpg', why: 'That did not save. Try again.' }])
})
