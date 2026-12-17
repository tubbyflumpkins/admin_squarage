// The allowed-address guard, pure. Outside production (VERCEL_ENV is not 'production': the reading the Stripe
// guards use) mail may go only to the one address in MAIL_ALLOWED_TO, compared trimmed and case-insensitively.
// Unset outside production, nothing is sent at all. In production the variable is ignored.

/** The environment read here. */
export type MailEnv = { VERCEL_ENV?: string; MAIL_ALLOWED_TO?: string; [name: string]: string | undefined }

export type MailVerdict = { send: true } | { send: false; why: 'unset' | 'not_allowed' }

/** The words a held message is recorded with. Never the recipient's address. */
export const HELD_WORDS: Record<'unset' | 'not_allowed', string> = {
  unset: 'Held: this machine mails nobody (MAIL_ALLOWED_TO is not set).',
  not_allowed: 'Held: this machine mails only its allowed address.',
}

export function mailVerdict(env: MailEnv, to: string): MailVerdict {
  if (env.VERCEL_ENV === 'production') return { send: true }
  const allowed = (env.MAIL_ALLOWED_TO ?? '').trim().toLowerCase()
  if (allowed === '') return { send: false, why: 'unset' }
  return to.trim().toLowerCase() === allowed ? { send: true } : { send: false, why: 'not_allowed' }
}
