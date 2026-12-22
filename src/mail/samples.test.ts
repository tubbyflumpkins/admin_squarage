import { WORDMARK_URL } from './orderEmails.email'
import { emailPhoto, pictureOrigin, wordmarkOf } from './pictures'
import { sampleEmail, samplePhotoAddresses, samplePhotosAsSent, TEMPLATES } from './samples'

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

// Ruled 2026-12-21: no customer sees this app's host. An email's pictures load from the website once its address is set
describe("where an email's pictures load from", () => {
  const SITE = 'https://www.squarage.test'
  const ADMIN = 'admin.squarage.com'

  test('wordmarkOf: on the website when its origin is set, else nothing (the template then keeps its own default, as before)', () => {
    expect(wordmarkOf(SITE)).toBe('https://www.squarage.test/images/email/wordmark.png')
    expect(wordmarkOf('http://127.0.0.1:3000')).toBe('http://127.0.0.1:3000/images/email/wordmark.png')
    expect(wordmarkOf(null)).toBeUndefined()
  })

  test('pictureOrigin is STORE_SITE_URL as an origin, or null when it is unset or no address', () => {
    expect(pictureOrigin({ STORE_SITE_URL: 'https://www.squarage.test/' })).toBe(SITE)
    for (const env of [{}, { STORE_SITE_URL: '' }, { STORE_SITE_URL: 'not an address' }]) expect(pictureOrigin(env)).toBeNull()
  })

  test("with the website's address set, no template's sample names this app's host anywhere: a test send and the tab's preview alike", () => {
    for (const name of TEMPLATES) {
      for (const preview of [false, true]) {
        const email = sampleEmail(name, [], wordmarkOf(SITE), preview, null, 'fragment', SITE)
        expect(email.html, `${name} html`).not.toContain(ADMIN)
        expect(email.text, `${name} text`).not.toContain(ADMIN)
        expect(email.html, name).toContain(name === 'welcome' ? `src="${SITE}/images/logo_main.png"` : `src="${SITE}/images/email/wordmark.png"`)
      }
    }
  })

  test('with it unset every sample is as it was: a test send loads the wordmark from the default, the welcome email its logo as the old admin sent it', () => {
    for (const name of TEMPLATES) {
      const email = sampleEmail(name, [], wordmarkOf(null), false, null, 'query', null)
      expect(email).toEqual(sampleEmail(name, [], undefined, false, null, 'query'))
      expect(email.html, name).toContain(name === 'welcome' ? 'src="https://admin.squarage.com/images/logo_main.png"' : `src="${WORDMARK_URL}"`)
    }
  })
})

// A line's photo, frozen at checkout on this app's photo route while the photo backup is on, is shown in an email
// from the website's own path for it (/media/<id>, which the website answers by asking this app): never this app's host
describe("a line's photo in an email", () => {
  const SITE = 'https://www.squarage.test'
  const OURS = 'https://office.squarage.test'
  const ID = '0b8f6a1e-3c2d-4e5f-8a9b-1c2d3e4f5a6b'

  test("this app's photo route becomes the website's path for the same photo", () => {
    expect(emailPhoto(`${OURS}/api/store/photo/${ID}`, SITE, OURS)).toBe(`${SITE}/media/${ID}`)
    expect(emailPhoto(`${OURS}/api/store/photo/${ID.toUpperCase()}`, SITE, OURS)).toBe(`${SITE}/media/${ID.toUpperCase()}`)
  })

  test('with no website address, or no photo origin, it is as it came (as before)', () => {
    expect(emailPhoto(`${OURS}/api/store/photo/${ID}`, null, OURS)).toBe(`${OURS}/api/store/photo/${ID}`)
    expect(emailPhoto(`${OURS}/api/store/photo/${ID}`, SITE, null)).toBe(`${OURS}/api/store/photo/${ID}`)
    expect(emailPhoto(null, SITE, OURS)).toBeNull()
  })

  test("a test send's sample photos are moved the same way, and the sample then names this app's host nowhere", () => {
    const photos = samplePhotosAsSent([`${OURS}/api/store/photo/${ID}`, 'https://photos.store.test/catalog/a/b.jpg'], SITE, OURS)
    expect(photos).toEqual([`${SITE}/media/${ID}`, 'https://photos.store.test/catalog/a/b.jpg'])
    expect(samplePhotosAsSent([`${OURS}/api/store/photo/${ID}`], null, OURS)).toEqual([`${OURS}/api/store/photo/${ID}`])
    for (const name of TEMPLATES) {
      const { html } = sampleEmail(name, photos, wordmarkOf(SITE), false, null, 'query', SITE)
      expect(html, name).not.toContain('office.squarage.test')
      expect(html, name).not.toContain('admin.squarage.com')
    }
    expect(sampleEmail('confirmation', photos, wordmarkOf(SITE), false, null, 'query', SITE).html).toContain(`src="${SITE}/media/${ID}"`)
  })

  test("only the photo route, by a photo's id, on this app's own origin: anything else is as it came", () => {
    for (const other of [
      'https://photos.store.test/catalog/a/b.jpg',
      `https://elsewhere.test/api/store/photo/${ID}`,
      `${OURS}/api/store/photo/not-an-id`,
      `${OURS}/api/store/photo/${ID}/more`,
      `${OURS}/api/store/photo/${ID}?size=2`,
      `${OURS}/api/store/photo/${ID}#x`,
      `${OURS}/api/store/catalog`,
      `${OURS}/orders/12`,
      `${OURS.replace('https', 'http')}/api/store/photo/${ID}`,
      'not an address',
      '',
    ]) expect(emailPhoto(other, SITE, OURS), other).toBe(other)
  })
})
