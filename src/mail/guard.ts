// The allowed-address guard, pure. Outside production (isMailProduction: VERCEL_ENV and NODE_ENV both
// 'production') mail may go only to the one address in MAIL_ALLOWED_TO, compared trimmed and case-insensitively.
// Unset outside production, nothing is sent at all. In production the variable is ignored.

/** The environment read here. */
export type MailEnv = { VERCEL_ENV?: string; NODE_ENV?: string; MAIL_ALLOWED_TO?: string; [name: string]: string | undefined }

export type MailVerdict = { send: true } | { send: false; why: 'unset' | 'not_allowed' }

/** The words a held message is recorded with. Never the recipient's address. */
export const HELD_WORDS: Record<'unset' | 'not_allowed', string> = {
  unset: 'Held: this machine mails nobody (MAIL_ALLOWED_TO is not set).',
  not_allowed: 'Held: this machine mails only its allowed address.',
}

/**
 * Production, for mail, needs two things true: VERCEL_ENV and NODE_ENV are both 'production'. A machine running
 * `next dev` (NODE_ENV development) is never production for mail, whatever its settings file says: a pulled
 * production settings file would otherwise switch the guard off, and this guard has no key prefix to fall back
 * on. Stripe's and Shippo's guards ask the same of isProduction (src/lib/production.ts: the same body, held
 * equal by its test); this one keeps its own.
 */
export function isMailProduction(env: MailEnv): boolean {
  return env.VERCEL_ENV === 'production' && env.NODE_ENV === 'production'
}

export function mailVerdict(env: MailEnv, to: string): MailVerdict {
  if (isMailProduction(env)) return { send: true }
  const allowed = (env.MAIL_ALLOWED_TO ?? '').trim().toLowerCase()
  if (allowed === '') return { send: false, why: 'unset' }
  return to.trim().toLowerCase() === allowed ? { send: true } : { send: false, why: 'not_allowed' }
}
