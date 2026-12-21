import { refusalOf } from '@/payments/refusal'
import type { PaymentsMode, PromotionCodes } from '@/payments/stripe'
import { RunnerError } from './migrations'

// The one-time import of the welcome codes already mailed (scripts/import-welcome-codes.ts), as pure parts: which
// rows get a Stripe code, the run, what is said, and the rule for which Stripe key a run may use. No database, no
// Stripe, no clock. Nothing here returns or prints a subscriber's id, a code or an address: counts only.

/** A welcome code as both makers write one (src/email-capture/discount.ts): `WELCOME10-` and six of A-Z, 0-9. */
export const WELCOME_CODE = /^WELCOME10-[A-Z0-9]{6}$/
/** How long a welcome code is valid, from the moment it was made. */
export const VALID_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000
/** A code ending sooner than this is not made: Stripe takes only an expiry ahead, and it would be of no use. */
const LEAST_LEFT_MS = 5 * 60 * 1000

/** What is read of a subscriber: never the email. */
export type SubscriberRow = { id: string; code: string | null; createdAt: Date; promotionCodeId: string | null }
export type ToMake = { id: string; code: string; expiresAt: Date }
export type ImportPlan = { toMake: ToMake[]; counts: { rows: number; toMake: number; held: number; expired: number; other: number } }

/**
 * Which rows get a Stripe code: a welcome code (by its shape: PENDING, none and a code the request's body gave are
 * not), with no Stripe code yet, whose 30 days from the row's making are not over. The Stripe code has the same
 * text and ends when the mailed one does, so it has the days the customer has left. A row that holds a Stripe code
 * is left alone, so a second run makes nothing twice.
 */
export function planImport(rows: readonly SubscriberRow[], now: Date): ImportPlan {
  const plan: ImportPlan = { toMake: [], counts: { rows: rows.length, toMake: 0, held: 0, expired: 0, other: 0 } }
  for (const row of rows) {
    const made = row.createdAt.getTime()
    if (row.code === null || !WELCOME_CODE.test(row.code) || Number.isNaN(made)) plan.counts.other += 1
    else if (row.promotionCodeId !== null) plan.counts.held += 1
    else if (made + VALID_DAYS * DAY_MS < now.getTime() + LEAST_LEFT_MS) plan.counts.expired += 1
    else plan.toMake.push({ id: row.id, code: row.code, expiresAt: new Date(made + VALID_DAYS * DAY_MS) })
  }
  plan.counts.toMake = plan.toMake.length
  return plan
}

/** What a dry run says: counts, and nothing else. */
export function planSummary(plan: ImportPlan): string[] {
  const { rows, toMake, held, expired, other } = plan.counts
  return [
    `Subscribers read: ${rows}.`,
    `To make in Stripe: ${toMake} (a welcome code of the last ${VALID_DAYS} days with no Stripe code).`,
    `Already hold a Stripe code: ${held}.`,
    `Welcome codes that have ended: ${expired}.`,
    `No welcome code (PENDING, none, or another code): ${other}.`,
  ]
}

export type ImportDeps = {
  /** The making and the look-up of a text, never the switch-off. */
  codes: Pick<PromotionCodes, 'createPromotionCode' | 'findPromotionCodes'>
  coupon: string
  /** Writes the promotion code's id on the row, only while it still holds that code and no Stripe code. False: the row was not as it was read. */
  keep(id: string, code: string, promotionCodeId: string): Promise<boolean>
}
/**
 * `made`: made now and kept. `kept`: Stripe already held an active code of the text for this very row (an earlier
 * run made it and did not get to keep its id); its id is kept now. `takenByOther`: an active code of the text is
 * another subscriber's, or nobody's. `notKept`: in Stripe, and the id not written (the row changed, or the write
 * failed). `stopped`: why the run ended early (words safe to print), or null. `left`: rows not tried.
 */
export type ImportCounts = { made: number; kept: number; takenByOther: number; notKept: number; left: number; stopped: string | null }

/**
 * Makes each code in Stripe, one at a time, and keeps its id on the row: the same text, the expiry worked out by
 * planImport, the row's id as the code's only metadata, and no limit on its uses (as a new welcome code: admin
 * switches a code off once an order paid with it is recorded, and only a code whose id a row holds).
 *
 * It converges: run again after any failure and every row ends holding its id or counted for a stated reason. A
 * 400 with no code (what Stripe answers a text it holds active) is looked up at Stripe by the text:
 * - an active code whose metadata names this row: an earlier run made it and did not keep its id (the write failed,
 *   the answer was lost, the process died). Its id is kept now, by the same guarded write;
 * - an active code that names another row, or none: left and counted (an order paid with it records Stripe's id,
 *   and the code is not switched off);
 * - no active code of that text: the 400 was a real refusal, and the run stops there with its kind, since the next
 *   row would be refused the same way.
 * Any other refusal ends the run too (the coupon, the key's permissions), as does Stripe or the database failing;
 * what is left is counted. Never throws; nothing of an error's message is kept.
 */
export async function runImport(toMake: readonly ToMake[], deps: ImportDeps): Promise<ImportCounts> {
  const counts: ImportCounts = { made: 0, kept: 0, takenByOther: 0, notKept: 0, left: 0, stopped: null }
  for (let at = 0; at < toMake.length; at++) {
    const { id, code, expiresAt } = toMake[at]
    const stop = (why: string, tried: boolean) => {
      counts.stopped = why
      counts.left = toMake.length - at - (tried ? 1 : 0)
      return counts
    }
    let answer: Awaited<ReturnType<PromotionCodes['createPromotionCode']>>
    try {
      answer = await deps.codes.createPromotionCode({ code, coupon: deps.coupon, expiresAt, subscriberId: id })
    } catch (error) {
      return stop(`Stripe failed: ${refusalOf(error)}`, false)
    }
    if (answer.kind === 'refused') return stop(`Stripe refused: ${answer.why}`, false)
    // The id to write on the row, and which count a kept one adds to
    let promotionCodeId: string
    let count: 'made' | 'kept' = 'made'
    if (answer.kind === 'taken') {
      let active: Awaited<ReturnType<PromotionCodes['findPromotionCodes']>>
      try {
        active = (await deps.codes.findPromotionCodes(code)).filter((one) => one.active)
      } catch (error) {
        return stop(`Stripe failed: ${refusalOf(error)}`, false)
      }
      if (active.length === 0) return stop(`Stripe refused: ${answer.why}`, false)
      const own = active.find((one) => one.subscriberId === id)
      if (own === undefined) {
        counts.takenByOther += 1
        continue
      }
      promotionCodeId = own.id
      count = 'kept'
    } else if (answer.code.toUpperCase() !== code) {
      // Only the code asked for is this row's
      counts.notKept += 1
      continue
    } else {
      promotionCodeId = answer.id
    }
    try {
      if (await deps.keep(id, code, promotionCodeId)) counts[count] += 1
      else counts.notKept += 1
    } catch {
      counts.notKept += 1
      return stop('The database could not be written.', true)
    }
  }
  return counts
}

/** What a run says: counts, and why it stopped. */
export function importSummary(counts: ImportCounts): string[] {
  return [
    `Made in Stripe and kept: ${counts.made}.`,
    ...(counts.kept > 0 ? [`Found in Stripe, made for the same subscriber by an earlier run, and kept: ${counts.kept}.`] : []),
    ...(counts.takenByOther > 0 ? [`Active in Stripe for another subscriber or for none, and left: ${counts.takenByOther} (an order paid with one records Stripe's id, and the code is not switched off).`] : []),
    ...(counts.notKept > 0 ? [`In Stripe and NOT kept: ${counts.notKept} (the row changed or the write failed). Run again: a code Stripe holds for a row is found and kept.`] : []),
    ...(counts.stopped === null ? [] : [`Stopped. ${counts.stopped}`, `Not tried: ${counts.left}. Run again once that is put right: a row that holds a Stripe code is left alone, and a code made but not kept is found and kept.`]),
  ]
}

type Source = 'environment' | '.env.local' | 'none'
/** What the key rule reads: the key's kind (never the key), where it and the coupon came from, and whether a coupon is set. */
export type KeyFacts = { mode: PaymentsMode; keySource: Source; coupon: string | null; couponSource: Source }

/**
 * A Stripe key is used only for the database of its own kind, checked before anything is read, in a dry run too:
 * - production's database (`--production`, which the scripts take only with DATABASE_URL in the command's own
 *   environment) takes only a LIVE key, and the key and the coupon must be given in the command's environment as
 *   well: .env.local holds the copy's, a test key and the sandbox's coupon;
 * - any other database (the copy) takes only a TEST key: a live key is refused, as src/payments/stripe.ts refuses
 *   one outside production.
 * A dry run needs neither key nor coupon (it never asks Stripe); `--apply` needs both. Returns the line to print:
 * the key's kind, nothing of the key. Throws a RunnerError otherwise.
 */
export function keyRule(args: readonly string[], facts: KeyFacts): string {
  const production = args.includes('--production')
  const { mode } = facts
  if (mode === 'invalid') throw new RunnerError('STRIPE_SECRET_KEY is set and is not a Stripe secret key. Nothing read.')
  if (mode === 'live' && !production) throw new RunnerError("A live Stripe key, but this run is not production's (no --production). Nothing read.")
  if (production && mode === 'test') throw new RunnerError("--production, but the Stripe key is a test key: its codes would not work for production's customers. Nothing read.")
  if (production && mode === 'live' && facts.keySource !== 'environment') {
    throw new RunnerError("--production, but STRIPE_SECRET_KEY came from .env.local. Nothing read. Give production's key in this command's environment.")
  }
  if (production && facts.coupon !== null && facts.couponSource !== 'environment') {
    throw new RunnerError("--production, but STRIPE_WELCOME_COUPON came from .env.local. Nothing read. Give the live coupon's id in this command's environment.")
  }
  if (args.includes('--apply')) {
    if (mode === 'off') throw new RunnerError('--apply needs STRIPE_SECRET_KEY. Nothing read.')
    if (facts.coupon === null) throw new RunnerError('--apply needs STRIPE_WELCOME_COUPON, the coupon the codes are made under. Nothing read.')
  }
  if (mode === 'off' && facts.coupon === null) return 'Stripe: no key and no coupon are set. A dry run needs neither.'
  return `Stripe: ${mode === 'off' ? 'no key' : `a ${mode} key`}, and ${facts.coupon === null ? 'no coupon is set' : 'a coupon is set'}.`
}

/**
 * The environment the Stripe client is given, and nothing else of this process's. Production's run (keyRule has
 * held it to a live key from the command's environment) is production to src/payments/stripe.ts, which takes a live
 * key nowhere else: it is handed BOTH names isProduction asks for (src/lib/production.ts), set here by the flag,
 * so the command on the day names neither. Any other run of this script is never production there (neither name
 * is passed on), so a live key throws by that file's own rule too, and only such a run may be pointed at the tests'
 * fake Stripe (STRIPE_API_BASE, honoured only with a test key). This is a rule of this script, not of the laptop: a
 * laptop running `next dev` or a script is never production, but `npm run start` on a pulled Production settings
 * file would be (it sets NODE_ENV=production itself, and the file names VERCEL_ENV). So a Production settings file
 * is never pulled onto a laptop.
 */
export function stripeEnvFor(args: readonly string[], env: { [name: string]: string | undefined }): { [name: string]: string | undefined } {
  if (args.includes('--production')) return { STRIPE_SECRET_KEY: env.STRIPE_SECRET_KEY, VERCEL_ENV: 'production', NODE_ENV: 'production' }
  return { STRIPE_SECRET_KEY: env.STRIPE_SECRET_KEY, ...(env.STRIPE_API_BASE ? { STRIPE_API_BASE: env.STRIPE_API_BASE } : {}) }
}
