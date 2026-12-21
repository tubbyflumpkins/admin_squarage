import { refusal, requireSectionForAction } from '@/auth/access'
import { subscribersCsv } from '@/mail/csv'
import { readAllSubscribers } from '@/mail/queries'

// The function limit, in seconds. The export reads the database only; its module reaches the mail sender through the
// welcome sample, so it is bounded (src/store/functionLimits.test.ts).
export const maxDuration = 30

// GET /emails/subscribers.csv: the newsletter's list as the Emails tab's table shows it (email, joined, source),
// behind sign-in and the emails section. Never cached, by the browser or a shared cache.

export async function GET() {
  try {
    await requireSectionForAction('emails')
    const rows = await readAllSubscribers()
    return new Response(subscribersCsv(rows), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="subscribers.csv"',
        'Cache-Control': 'private, no-store, max-age=0',
      },
    })
  } catch (error) {
    const refused = refusal(error)
    if (refused) {
      refused.headers.set('Cache-Control', 'private, no-store, max-age=0')
      return refused
    }
    throw error
  }
}
