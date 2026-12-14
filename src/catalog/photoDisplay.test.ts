import { BACKUP_FOLDER, backupSitePath, displayAddress, isBackupPath, photoBackupOn, type PhotoBackupManifest } from './photoDisplay'

// Invented: the store's real host is never written in this repo
const STORED = 'https://teststore123.public.blob.vercel-storage.com/catalog/shopify/the-holly/111-holly1.png'
const PATHNAME = 'catalog/shopify/the-holly/111-holly1.png'
const manifest: PhotoBackupManifest = {
  [PATHNAME]: { path: '/photo-backup/catalog/shopify/the-holly/111-holly1.png.jpg', width: 1600, height: 2019, bytes: 180_000 },
}

test("a backup's site path: the folder, the import's pathname, .jpg", () => {
  expect(BACKUP_FOLDER).toBe('photo-backup')
  expect(backupSitePath(PATHNAME, 'jpg')).toBe('/photo-backup/catalog/shopify/the-holly/111-holly1.png.jpg')
  // a photo the CDN keeps as a PNG is backed up as one
  expect(backupSitePath(PATHNAME, 'png')).toBe('/photo-backup/catalog/shopify/the-holly/111-holly1.png.png')
})

test('on, a backup kept as a PNG: its .png path', () => {
  const png: PhotoBackupManifest = { [PATHNAME]: { ...manifest[PATHNAME], path: '/photo-backup/catalog/shopify/the-holly/111-holly1.png.png' } }
  expect(displayAddress({ url: STORED, pathname: PATHNAME }, { backup: true }, png)).toBe('/photo-backup/catalog/shopify/the-holly/111-holly1.png.png')
})

describe('displayAddress', () => {
  test('on, with a backup of that pathname: the backup', () => {
    expect(displayAddress({ url: STORED, pathname: PATHNAME }, { backup: true }, manifest)).toBe('/photo-backup/catalog/shopify/the-holly/111-holly1.png.jpg')
  })

  test('on, with no backup of it (a photo added here, not imported): the stored address', () => {
    const own = { url: 'https://teststore123.public.blob.vercel-storage.com/catalog/p1/desk-Ab12.jpg', pathname: 'catalog/p1/desk-Ab12.jpg' }
    expect(displayAddress(own, { backup: true }, manifest)).toBe(own.url)
  })

  test('off: the stored address, backup or not', () => {
    expect(displayAddress({ url: STORED, pathname: PATHNAME }, { backup: false }, manifest)).toBe(STORED)
  })

  test.each(['__proto__', 'constructor', 'toString', 'hasOwnProperty', `${PATHNAME}?x=1`, `${PATHNAME} `, 'catalog/shopify/the-holly/../../x.png', ''])(
    'on, a pathname with odd characters or a name every object has (%j): the stored address, never a lookup that was not written',
    (pathname) => {
      expect(displayAddress({ url: STORED, pathname }, { backup: true }, manifest)).toBe(STORED)
    },
  )

  test("on, an entry whose path is not a backup file's (a manifest edited by hand): the stored address", () => {
    for (const path of ['https://evil.example/x.jpg', '//evil.example/x.jpg', '/photo-backup/../x.jpg', '/photo-backup/a b.jpg', '/other/x.jpg', '/photo-backup/x.gif', '/photo-backup/x.svg']) {
      const odd: PhotoBackupManifest = { [PATHNAME]: { ...manifest[PATHNAME], path } }
      expect(displayAddress({ url: STORED, pathname: PATHNAME }, { backup: true }, odd)).toBe(STORED)
    }
  })
})

describe('photoBackupOn', () => {
  test('exactly "on", trimmed and without case; anything else, or unset, is off', () => {
    expect(photoBackupOn({ PHOTO_BACKUP: 'on' })).toBe(true)
    expect(photoBackupOn({ PHOTO_BACKUP: ' ON ' })).toBe(true)
    for (const value of [undefined, '', 'off', '1', 'true', 'yes']) expect(photoBackupOn({ PHOTO_BACKUP: value })).toBe(false)
  })
})

test('isBackupPath: the one rule for a backup file\'s site path, which displayAddress and the backup script both use', () => {
  expect(isBackupPath('/photo-backup/catalog/shopify/the-holly/111-holly1.png.jpg')).toBe(true)
  expect(isBackupPath('/photo-backup/catalog/shopify/the-holly/111-holly1.png.png')).toBe(true)
  for (const path of ['/photo-backup/../x.jpg', '/photo-backup/a/../b.jpg', '/photo-backup/./x.jpg', '/photo-backup//x.jpg', '/photo-backup/A.jpg', '/photo-backup/x.gif', '/other/x.jpg', 'photo-backup/x.jpg', '/photo-backup/.jpg', '/photo-backup/a/.hidden.jpg', '/photo-backup']) {
    expect(isBackupPath(path)).toBe(false)
  }
})
