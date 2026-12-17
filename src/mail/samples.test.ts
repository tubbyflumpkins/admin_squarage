import { samplePhotoAddresses } from './samples'

const row = (id: string, url: string, pathname: string) => ({ id, url, pathname, width: 800, height: 600 })

describe('the sample order\'s pictures (F9)', () => {
  const rows = [row('p1', 'https://store.invalid/a.jpg', 'catalog/a.jpg'), row('p2', 'https://store.invalid/b.jpg', 'catalog/b.jpg'), row('p3', 'https://store.invalid/c.jpg', 'catalog/c.jpg')]
  const manifest = { 'catalog/b.jpg': { path: '/photo-backup/b.jpg', width: 400, height: 300, bytes: 1000 }, 'catalog/c.jpg': { path: '/photo-backup/c.jpg', width: 400, height: 300, bytes: 1000 } }

  test('photos the backup holds are given as admin\'s own photo route, as a real order\'s lines are, and come first', () => {
    const made = samplePhotoAddresses(rows, { origin: 'https://admin.example.test', backup: true, manifest })
    expect(made).toEqual(['https://admin.example.test/api/store/photo/p2', 'https://admin.example.test/api/store/photo/p3'])
  })

  test('with the backup off the stored addresses stay (two at most)', () => {
    expect(samplePhotoAddresses(rows, { origin: 'https://admin.example.test', backup: false, manifest })).toEqual(['https://store.invalid/a.jpg', 'https://store.invalid/b.jpg'])
  })

  test('only absolute addresses are used, and with too few photos there are fewer', () => {
    expect(samplePhotoAddresses([row('p1', '/relative.jpg', 'x'), row('p2', 'https://store.invalid/b.jpg', 'y')], { origin: '', backup: false, manifest: {} })).toEqual(['https://store.invalid/b.jpg'])
    expect(samplePhotoAddresses([], { origin: '', backup: false, manifest: {} })).toEqual([])
  })
})
