import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import { welcomeLinkOf } from '@/email-capture/discount'
import { todayInStudio } from '@/kit/days'
import PageHeader from '@/kit/PageHeader'
import { pageOf, readSamplePhotos, readSent, readSubscribers } from '@/mail/queries'
import { sampleEmail, TEMPLATE_NAMES, TEMPLATES } from '@/mail/samples'
import { textNumberOf } from '@/orders/customer'
import SentCard from '@/mail/SentCard'
import SubscribersCard from '@/mail/SubscribersCard'
import TemplatesCard from '@/mail/TemplatesCard'

// The function limit, in seconds, for this page and its server actions (an action takes its page segment's limit):
// Send now, Send again and Send me a test each send once through Resend (10 s at most, src/mail/send.ts).
export const maxDuration = 30

export const metadata: Metadata = { title: 'Emails · Squarage Admin' }

/** The wordmark as this app serves it, so a preview shows it before the app is deployed. */
const LOCAL_WORDMARK = '/images/email/wordmark.png'

/**
 * Three parts on one screen: the templates (each rendered with an invented order), the log of what the orders sent,
 * and the newsletter's subscribers. Reading it sends nothing. The log and the list are read a page at a time (the
 * page is in the address: ?sent= and ?subscribers=).
 */
export default async function EmailsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSection('emails')
  const query = await searchParams
  const sentPage = pageOf(query.sent)
  const subscribersPage = pageOf(query.subscribers)
  const [photos, sent, subscribers] = await Promise.all([readSamplePhotos().catch(() => []), readSent(sentPage), readSubscribers(subscribersPage)])
  // The studio's number for texts is the server's setting: the ready-for-pickup sample shows it as it will be sent
  const textNumber = textNumberOf(process.env.STUDIO_TEXT_NUMBER)
  // And the welcome sample's link is the one a code made now is mailed with (DISCOUNT_CODES)
  const welcomeLink = welcomeLinkOf()
  const templates = TEMPLATES.map((name) => {
    const email = sampleEmail(name, photos, LOCAL_WORDMARK, true, textNumber, welcomeLink)
    return { name, label: TEMPLATE_NAMES[name], subject: email.subject, html: email.html }
  })
  const today = todayInStudio()
  const link = (key: 'sent' | 'subscribers') => (page: number) => {
    const next = new URLSearchParams({ sent: String(key === 'sent' ? page : sentPage), subscribers: String(key === 'subscribers' ? page : subscribersPage) })
    return `/emails?${next.toString()}`
  }
  return (
    <>
      <PageHeader title="Emails">What the studio sends, and who is on the newsletter.</PageHeader>
      <div className="flex flex-col gap-6">
        <TemplatesCard templates={templates} />
        <SentCard rows={sent.rows} total={sent.total} page={sentPage} today={today} now={new Date()} hrefFor={link('sent')} />
        <SubscribersCard rows={subscribers.rows} total={subscribers.total} page={subscribersPage} today={today} hrefFor={link('subscribers')} />
      </div>
    </>
  )
}
