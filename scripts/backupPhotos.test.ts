import type { ShopifyImage, ShopifyProduct, ShopifyVariant } from '@/catalog/shopifyImport'
import { importPath, type NewImportPhoto } from '@/catalog/shopifyImport'
import { BACKUP_LIMIT_BYTES, backupFile, backupPhoto, jpegSize, pngSize, runBackup, type BackupDeps } from './backupPhotos'
import type { StorefrontCatalog } from './importShopify'
import { RunnerError } from './migrations'

// Invented catalog only: no real handle, id, store or address. Shopify, the CDN and the files are stood in.
const CDN = 'https://cdn.shopify.com/invented/files'
let next = 1
function image(file: string): ShopifyImage {
  const url = `${CDN}/${file}?v=9`
  return { id: `gid://shopify/ProductImage/${next++}`, url, pngUrl: url, jpgUrl: url, altText: null, width: 2140, height: 2700 }
}
function variant(color: string): ShopifyVariant {
  return {
    id: `gid://shopify/ProductVariant/${next++}`,
    selectedOptions: [{ name: 'Color', value: color }],
    price: { amount: '450.0' },
    availableForSale: true,
    weight: 40,
    weightUnit: 'POUNDS',
    image: null,
  }
}
function table(): ShopifyProduct {
  return {
    id: 'gid://shopify/Product/101', handle: 'invented-table', title: 'Invented Table', description: '', productType: '', tags: [], size: null, multisize: null,
    options: [{ name: 'Color', values: ['Red', 'Blue'] }],
    variants: [variant('Red'), variant('Blue')],
    images: [image('Table_Red.png'), image('table_blue.jpg')],
  }
}
function catalog(): StorefrontCatalog {
  next = 1
  const product = table()
  return { collections: [{ handle: 'tables', title: 'Tables', productIds: [product.id] }], products: [product] }
}

/** A PNG's signature and IHDR chunk of width × height, then padding. */
function png(width: number, height: number, padding = 0): Uint8Array {
  const be = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...be(width), ...be(height), 8, 6, 0, 0, 0, ...new Array(padding).fill(0)])
}

/** The smallest JPEG header that names its size: SOI, an APP0 segment, then a baseline frame of width × height. */
function jpeg(width: number, height: number, padding = 0): Uint8Array {
  const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]
  const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]
  return new Uint8Array([0xff, 0xd8, ...app0, ...sof, ...new Array(padding).fill(0), 0xff, 0xd9])
}

function deps(over: Partial<BackupDeps> = {}) {
  const out: string[] = []
  const files = new Map<string, Uint8Array>()
  const shopify = catalog()
  const d: BackupDeps = {
    readShopify: vi.fn(async () => shopify),
    fetchPhoto: vi.fn(async () => ({ contentType: 'image/jpeg', body: jpeg(1600, 2019, 100) })),
    readFile: vi.fn(async (path: string) => files.get(path) ?? null),
    writeFile: vi.fn(async (path: string, body: Uint8Array) => void files.set(path, body)),
    log: (line) => out.push(line),
    ...over,
  }
  return { d, out, files, text: () => out.join('\n') }
}

const paths = () => {
  const product = catalog().products[0]
  return product.images.map((img) => importPath(product.handle, img.id, img.url.split('/').pop()!))
}

describe('backupPhoto', () => {
  const photo = { source: `${CDN}/a.png?v=9&format=png`, link: `${CDN}/a.png?v=9&width=1600`, format: 'PNG' } as NewImportPhoto

  // Read 2026-12-14: with `format=jpg` the CDN answers 78 of the 134 as their full-size PNG (123 MB); link mode's
  // address with no format, asking for a JPEG, answers 129 JPEGs and 5 PNGs at width 1600 (20.0 MB)
  test("the light file the CDN serves: link mode's own address (width 1600, no format), asked for as a JPEG", () => {
    const asked = backupPhoto(photo)
    expect(asked.format).toBe('JPG')
    expect(asked.source).toBe(photo.link)
    const url = new URL(asked.source)
    expect(url.searchParams.get('width')).toBe('1600')
    expect(url.searchParams.has('format')).toBe(false)
  })

  test("refused for any address not https on Shopify's CDN", () => {
    for (const link of ['http://cdn.shopify.com/a.png', 'https://example.com/a.png', 'https://cdn.shopify.com:444/a.png', 'not an address']) {
      expect(() => backupPhoto({ ...photo, link })).toThrow(RunnerError)
    }
  })
})

describe('jpegSize', () => {
  test("a JPEG's width and height from its frame header", () => {
    expect(jpegSize(jpeg(1600, 2019))).toEqual({ width: 1600, height: 2019 })
    expect(jpegSize(jpeg(1080, 1350, 500))).toEqual({ width: 1080, height: 1350 })
  })

  test('null for anything that is not a JPEG with a frame', () => {
    expect(jpegSize(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull()
    expect(jpegSize(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))).toBeNull()
    expect(jpegSize(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00]))).toBeNull()
  })
})

test("pngSize: a PNG's width and height from its IHDR, null for anything else", () => {
  expect(pngSize(png(1600, 1600))).toEqual({ width: 1600, height: 1600 })
  expect(pngSize(jpeg(10, 10))).toBeNull()
  expect(pngSize(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull()
})

describe('backupFile', () => {
  test("a photo's backup: its site path and its file under public/, for an import pathname", () => {
    expect(backupFile('catalog/shopify/the-holly/111-holly1.png', 'jpg')).toEqual({
      path: '/photo-backup/catalog/shopify/the-holly/111-holly1.png.jpg',
      file: 'public/photo-backup/catalog/shopify/the-holly/111-holly1.png.jpg',
    })
  })

  test("refused, before anything is written, for a path displayAddress would not show (one rule): a bad handle or name upstream", () => {
    for (const pathname of ['catalog/shopify/The Holly/1.png', 'catalog/shopify/../../../etc/x.png', 'catalog/shopify/a/../b.png', 'catalog/shopify/hölly/1.png', 'catalog//1.png', '']) {
      expect(() => backupFile(pathname, 'jpg')).toThrow(RunnerError)
    }
  })
})

describe('runBackup', () => {
  test('a dry run: the count and size first, nothing written, no address printed', async () => {
    const { d, out, text } = deps()
    expect(await runBackup([], d)).toBe(0)
    expect(out[0]).toBe('Dry run: 2 photos, 282 bytes (0.0 MB).')
    expect(text()).toContain('To write: 2 photos and the manifest.')
    expect(d.writeFile).not.toHaveBeenCalled()
    expect(text()).not.toMatch(/https?:|cdn\.shopify|myshopify/)
    // asked of the CDN light (link mode's width), as a JPEG
    for (const [asked] of vi.mocked(d.fetchPhoto).mock.calls) {
      expect(new URL(asked.source).searchParams.get('width')).toBe('1600')
      expect(asked.format).toBe('JPG')
    }
  })

  test('--apply: one JPEG a photo at public/photo-backup/<the import pathname>.jpg, and the manifest by pathname', async () => {
    const { d, out, files } = deps()
    expect(await runBackup(['--apply'], d)).toBe(0)
    expect(out[0]).toBe('Writing: 2 photos, 282 bytes (0.0 MB).')
    const [red, blue] = paths()
    expect(red).toMatch(/^catalog\/shopify\/invented-table\/\d+-table_red\.png$/)
    expect([...files.keys()]).toEqual([`public/photo-backup/${red}.jpg`, `public/photo-backup/${blue}.jpg`, 'src/catalog/photoBackup.json'])
    expect(JSON.parse(new TextDecoder().decode(files.get('src/catalog/photoBackup.json')))).toEqual({
      [blue]: { path: `/photo-backup/${blue}.jpg`, width: 1600, height: 2019, bytes: 141 },
      [red]: { path: `/photo-backup/${red}.jpg`, width: 1600, height: 2019, bytes: 141 },
    })
    expect(out.at(-1)).toBe('Wrote 2 photos and the manifest.')
  })

  test('a second run writes nothing already there with the same bytes, and says so', async () => {
    const { d, out, files } = deps()
    await runBackup(['--apply'], d)
    vi.mocked(d.writeFile).mockClear()
    out.length = 0
    expect(await runBackup(['--apply'], d)).toBe(0)
    expect(d.writeFile).not.toHaveBeenCalled()
    expect(out.at(-1)).toBe('Nothing to write: every photo and the manifest are already there.')
    // one changed upstream: only it, and the manifest, are written again
    vi.mocked(d.fetchPhoto).mockResolvedValueOnce({ contentType: 'image/jpeg', body: jpeg(1600, 2019, 101) })
    expect(await runBackup(['--apply'], d)).toBe(0)
    expect(vi.mocked(d.writeFile).mock.calls.map(([path]) => path)).toEqual([`public/photo-backup/${paths()[0]}.jpg`, 'src/catalog/photoBackup.json'])
    expect(files.size).toBe(3)
  })

  test("a photo the CDN keeps as a PNG (it will not give some as JPEG) is backed up as the PNG it is, named .png", async () => {
    const { d, files } = deps({ fetchPhoto: vi.fn(async (photo) => (photo.fileName === 'Table_Red.png' ? { contentType: 'image/png', body: png(1600, 1600, 10) } : { contentType: 'image/jpeg', body: jpeg(1600, 2019, 100) })) })
    expect(await runBackup(['--apply'], d)).toBe(0)
    const [red, blue] = paths()
    expect([...files.keys()]).toEqual([`public/photo-backup/${red}.png`, `public/photo-backup/${blue}.jpg`, 'src/catalog/photoBackup.json'])
    expect(JSON.parse(new TextDecoder().decode(files.get('src/catalog/photoBackup.json')))[red]).toEqual({ path: `/photo-backup/${red}.png`, width: 1600, height: 1600, bytes: 39 })
  })

  test('a photo the CDN answers as anything but a JPEG or PNG, or one that cannot be read, stops the run before anything is written', async () => {
    for (const answer of [{ contentType: 'image/webp', body: jpeg(1, 1) }, { contentType: 'image/jpeg', body: new Uint8Array([1, 2, 3]) }, { contentType: 'image/png', body: jpeg(1, 1) }]) {
      const { d, text } = deps({ fetchPhoto: vi.fn(async () => answer) })
      expect(await runBackup(['--apply'], d)).toBe(1)
      expect(d.writeFile).not.toHaveBeenCalled()
      expect(text()).toMatch(/Table_Red\.png of invented-table could not be backed up: .+\.\nNothing was written\.$/)
    }
    const { d, text } = deps({ fetchPhoto: vi.fn(async () => Promise.reject(new RunnerError('the CDN answered 404'))) })
    expect(await runBackup(['--apply'], d)).toBe(1)
    expect(text()).toContain('the CDN answered 404')
    expect(d.writeFile).not.toHaveBeenCalled()
  })

  test('over the 40 MB the backup may take: refused before anything is written', async () => {
    expect(BACKUP_LIMIT_BYTES).toBe(40 * 1000 * 1000)
    const big = jpeg(1600, 2019, BACKUP_LIMIT_BYTES / 2)
    const { d, out } = deps({ fetchPhoto: vi.fn(async () => ({ contentType: 'image/jpeg', body: big })) })
    expect(await runBackup(['--apply'], d)).toBe(1)
    expect(out[0]).toMatch(/^Writing: 2 photos, [\d,]+ bytes \(40\.0 MB\)\.$/)
    expect(out.at(-1)).toBe('That is over the 40 MB the backup may take. Nothing was written.')
    expect(d.writeFile).not.toHaveBeenCalled()
  })

  test('anything but --apply is refused before Shopify is read', async () => {
    const { d } = deps()
    await expect(runBackup(['--production'], d)).rejects.toThrow('Usage: npx tsx scripts/backup-photos.ts [--apply]')
    expect(d.readShopify).not.toHaveBeenCalled()
  })
})
