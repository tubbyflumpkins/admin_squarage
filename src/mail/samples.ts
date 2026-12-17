import { welcomeEmailHtml, WELCOME_SUBJECT } from '@/email-capture/welcomeEmail'
import { confirmationEmail, shippedEmail, type EmailLine, type RenderedEmail } from './orderEmails.email'

// The invented order the Emails tab shows and "Send me a test" sends. Pure: nothing here is a customer's.

export const TEMPLATES = ['welcome', 'confirmation', 'shipped'] as const
export type TemplateName = (typeof TEMPLATES)[number]
export const TEMPLATE_NAMES: Record<TemplateName, string> = { welcome: 'Welcome', confirmation: 'Order confirmation', shipped: 'Shipped' }

/** The sample's two lines, with real product photos when the catalog has any. */
export function sampleLines(photos: readonly string[]): EmailLine[] {
  return [
    { title: 'Sample Shelf', variantTitle: 'Oak, three shelves', quantity: 1, unitCents: 125_000, lineCents: 125_000, imageSrc: photos[0] ?? null },
    { title: 'Sample Stool', variantTitle: 'Walnut', quantity: 2, unitCents: 32_500, lineCents: 65_000, imageSrc: photos[1] ?? null },
  ]
}

export function sampleEmail(name: TemplateName, photos: readonly string[], wordmarkUrl?: string): RenderedEmail {
  const lines = sampleLines(photos)
  const orderUrl = 'https://www.squarage.com/order/sample'
  switch (name) {
    case 'welcome':
      return { subject: WELCOME_SUBJECT, html: welcomeEmailHtml('WELCOME10-SAMPLE'), text: '' }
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
      })
    case 'shipped':
      return shippedEmail({ number: 1001, customerName: 'Sample Customer', carrier: 'UPS', trackingNumber: '1Z0000000000000000', trackingUrl: 'https://www.ups.com/track?tracknum=1Z0000000000000000', lines, orderUrl, wordmarkUrl })
  }
}
