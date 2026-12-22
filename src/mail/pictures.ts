import { storeOrigin } from '@/store/origin'

// Where an email's own pictures load from. Ruled 2026-12-21: no customer sees this app's host, so once the
// website's address is set (STORE_SITE_URL) an email loads them from the website, which serves the same files at
// the same paths (its public/images). Unset, everything is as it was: this app's own host, the template's default.
// Set STORE_SITE_URL only once the website serves both files (the go-live checklist, 4C step 2a).

/** The wordmark of every order email, as both sites serve it. */
export const WORDMARK_PATH = '/images/email/wordmark.png'
/** The welcome email's logo, as both sites serve it. */
export const WELCOME_LOGO_PATH = '/images/logo_main.png'

/** The website's origin (STORE_SITE_URL), or null when it is unset or not an address. */
export const pictureOrigin = (env: { [name: string]: string | undefined } = process.env): string | null => storeOrigin(env.STORE_SITE_URL)

/** The wordmark's address on the website, or nothing: a template given nothing keeps its own default (WORDMARK_URL). */
export const wordmarkOf = (siteUrl: string | null): string | undefined => (siteUrl === null ? undefined : `${siteUrl}${WORDMARK_PATH}`)
