import { welcomeEmailHtml, WELCOME_SUBJECT, type WelcomeLink } from '@/email-capture/welcomeEmail'
import { photoAddress, type FeedSettings } from '@/store/feed'
import { builtEmail, confirmationEmail, inProductionEmail, readyForPickupEmail, receiptEmail, shippedEmail, type EmailLine, type RenderedEmail } from './orderEmails.email'
import { emailPhoto } from './pictures'

// The invented order the Emails tab shows and "Send me a test" sends. Pure: nothing here is a customer's.

export const TEMPLATES = ['welcome', 'confirmation', 'in_production', 'built', 'shipped', 'ready_for_pickup', 'receipt'] as const
export type TemplateName = (typeof TEMPLATES)[number]
export const TEMPLATE_NAMES: Record<TemplateName, string> = {
  welcome: 'Welcome', confirmation: 'Order confirmation', in_production: 'In production', built: 'Built', shipped: 'Shipped', ready_for_pickup: 'Ready for pickup', receipt: 'Receipt',
}

/**
 * Up to two addresses for the sample's pictures, from catalog photos, each made as a real order's line makes its own (`photoAddress`). Photos the backup holds
 * come first (they load wherever admin is reachable); the rest keep their stored address. Only absolute http(s) addresses are used.
 */
/** The sample's photos as a sent email holds them: one on this app's photo route is shown from the website (emailPhoto), as a real order's line is. */
export const samplePhotosAsSent = (photos: readonly string[], siteUrl: string | null, photoOrigin: string | null): string[] => photos.map((photo) => emailPhoto(photo, siteUrl, photoOrigin) ?? photo)

export function samplePhotoAddresses(
  rows: readonly { id: string; url: string; pathname: string; width: number; height: number }[],
  settings: Pick<FeedSettings, 'origin' | 'backup' | 'manifest'>,
): string[] {
  const made = rows.map((row) => photoAddress(row, settings).src).filter((src) => /^https?:\/\//.test(src))
  const ours = made.filter((src) => src.includes('/api/store/photo/'))
  return [...ours, ...made.filter((src) => !ours.includes(src))].slice(0, 2)
}

/** The sample's two lines, with real product photos when the catalog has any. */
export function sampleLines(photos: readonly string[]): EmailLine[] {
  return [
    { title: 'Sample Shelf', variantTitle: 'Oak, three shelves', quantity: 1, unitCents: 125_000, lineCents: 125_000, imageSrc: photos[0] ?? null },
    { title: 'Sample Stool', variantTitle: 'Walnut', quantity: 2, unitCents: 32_500, lineCents: 65_000, imageSrc: photos[1] ?? null },
  ]
}

/** The app's own wordmark file, a stand-in photo for the tab's preview when the catalog has none (never in a sent test). */
const LOCAL_PHOTO = '/images/email/wordmark.png'

/**
 * `preview` is the Emails tab's own frame, which loads pictures from this app: with no catalog photos the first
 * line shows the wordmark file as its photo, so the photo column is seen. A test send passes neither.
 * `textNumber` is the studio's number for texts as the server has it set (shown as it will be sent), or null:
 * the ready-for-pickup sample then asks for a reply only, as the real one would.
 * `welcomeLink` is the form the welcome email's link has for a code made now (welcomeLinkOf, by DISCOUNT_CODES):
 * the sample shows what a subscriber is sent. No other template reads it.
 * `siteUrl` is the website's origin when it is set (pictureOrigin): the welcome sample then loads its logo from
 * there, as a sent one does; the caller hands the order templates their wordmark the same way (wordmarkOf).
 */
export function sampleEmail(name: TemplateName, photos: readonly string[], wordmarkUrl?: string, preview = false, textNumber: string | null = null, welcomeLink: WelcomeLink = 'query', siteUrl: string | null = null): RenderedEmail {
  const lines = sampleLines(preview && photos.length === 0 ? [LOCAL_PHOTO] : photos)
  const orderUrl = 'https://www.squarage.com/order/sample'
  const whose = { number: 1001, customerName: 'Sample Customer', orderUrl, wordmarkUrl, preview }
  switch (name) {
    case 'in_production':
      return inProductionEmail(whose)
    case 'built':
      return builtEmail({ ...whose, delivery: 'shipping' })
    case 'ready_for_pickup':
      return readyForPickupEmail({ ...whose, textNumber })
    case 'receipt':
      return receiptEmail({
        ...whose,
        lines,
        subtotalCents: 190_000,
        discountCents: 0,
        shippingCents: 12_500,
        shippingLabel: 'Standard',
        taxCents: 18_700,
        totalCents: 221_200,
        delivery: 'shipping',
        paidWords: 'Paid Dec 5, 2026 online',
        unpaid: false,
        refundedCents: 0,
      })
    case 'welcome':
      return { subject: WELCOME_SUBJECT, html: welcomeEmailHtml('WELCOME10-SAMPLE', welcomeLink, siteUrl), text: '' }
    case 'confirmation':
      return confirmationEmail({
        number: 1001,
        customerName: 'Sample Customer',
        lines,
        subtotalCents: 190_000,
        discountCents: 0,
        shippingCents: 12_500,
        shippingLabel: 'Standard',
        taxCents: 18_700,
        totalCents: 221_200,
        delivery: 'shipping',
        shipTo: { name: 'Sample Customer', address: '1 Test St\nLos Angeles, CA 90012' },
        orderUrl,
        wordmarkUrl,
        preview,
      })
    case 'shipped':
      return shippedEmail({ number: 1001, customerName: 'Sample Customer', carrier: 'UPS', trackingNumber: '1Z0000000000000000', trackingUrl: 'https://www.ups.com/track?tracknum=1Z0000000000000000', lines, orderUrl, wordmarkUrl, preview })
  }
}
