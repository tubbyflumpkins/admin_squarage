import { PHOTO_PATH } from '@/store/feed'
import { storeOrigin } from '@/store/origin'
import { PHOTO_ID } from '@/store/photoFile'
import { orderSiteUrl } from './orderPage'

// Where an email's own pictures load from. Ruled 2026-12-21: no customer sees this app's host, so once the
// website's address is set (STORE_SITE_URL) an email loads them from the website, which serves the same files at
// the same paths (its public/images). Unset, everything is as it was: this app's own host, the template's default.
// Set STORE_SITE_URL only once the website serves both files (the go-live checklist, 4C step 2a).

/** The wordmark of every order email, as both sites serve it. */
export const WORDMARK_PATH = '/images/email/wordmark.png'
/** The welcome email's logo, as both sites serve it. */
export const WELCOME_LOGO_PATH = '/images/logo_main.png'

/** The website's origin (STORE_SITE_URL), or null when it is unset or not an address. */
export const pictureOrigin = (env: { [name: string]: string | undefined } = process.env): string | null => orderSiteUrl(env)

/** The wordmark's address on the website, or nothing: a template given nothing keeps its own default (WORDMARK_URL). */
export const wordmarkOf = (siteUrl: string | null): string | undefined => (siteUrl === null ? undefined : `${siteUrl}${WORDMARK_PATH}`)

/** The website's path for a product photo of this app's: it answers by asking this app's photo route for the same id. */
export const MEDIA_PATH = '/media/'

/** The origin this app's own photo addresses are built on (STORE_PHOTO_ORIGIN), or null. */
export const photoOriginOf = (env: { [name: string]: string | undefined } = process.env): string | null => storeOrigin(env.STORE_PHOTO_ORIGIN)

/**
 * A line's photo as an email holds it. A line frozen at checkout while the photo backup is on names this app's
 * own photo route (`<photoOrigin>/api/store/photo/<id>`): with the website's address set, the email shows it from
 * the website's `/media/<id>` instead, as the website's own pages do. Only that route, by a photo's id, on that
 * origin: every other address (the photo store's, anything unreadable) is returned as it came, and so is every
 * address while either origin is unknown.
 */
export function emailPhoto(src: string | null, siteUrl: string | null, photoOrigin: string | null): string | null {
  if (src === null || siteUrl === null || photoOrigin === null) return src
  if (!src.startsWith(`${photoOrigin}${PHOTO_PATH}`)) return src
  const id = src.slice(photoOrigin.length + PHOTO_PATH.length)
  return PHOTO_ID.test(id) ? `${siteUrl}${MEDIA_PATH}${id}` : src
}
