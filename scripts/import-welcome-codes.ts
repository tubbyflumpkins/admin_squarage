/**
 * One time, when the website's checkout moves from Shopify to Stripe: makes a Stripe promotion code for each
 * welcome code already mailed that is still valid, so a customer who was sent one can still use it. Each gets the
 * same text, no limit on its uses, and the days it has left (30 from the subscriber's row). The promotion code's id is kept
 * beside the code (email_subscribers.stripe_promotion_code_id, migration 0007), as a new code's is. A dry run
 * unless `--apply`. The rule and the run: scripts/importWelcomeCodes.ts.
 *
 *   npx tsx --conditions=react-server scripts/import-welcome-codes.ts                          dry run: the counts
 *   npx tsx --conditions=react-server scripts/import-welcome-codes.ts --apply --host <label>   make the codes, naming the label the dry run printed
 *   ... --production                                                                           production: see below
 *
 * It prints the database's host label, the Stripe key's KIND and counts: never an email, a code, a subscriber's id,
 * a key or a coupon's id. A row that holds a Stripe code is left alone, so running twice makes nothing twice. A
 * run that failed part way is put right by running again: a code Stripe made for a row whose id was not kept is
 * found by its text (its metadata names the row) and kept; a 400 with nothing behind it stops the run.
 *
 * Which key for which database (keyRule), checked before anything is read:
 * - the copy (.env.local) takes only a TEST key. A live key is refused.
 * - production takes only a LIVE key: `--production`, with DATABASE_URL, STRIPE_SECRET_KEY and
 *   STRIPE_WELCOME_COUPON all given in the command's own environment (never .env.local's, which are the copy's
 *   and the sandbox's). A test key is refused.
 * Migration 0007 must be on the database first: without the column nothing is read.
 * It writes one column of email_subscribers (stripe_promotion_code_id, only where it is still null and the row still
 * holds that code), and makes promotion codes in Stripe. Nothing is mailed. PENDING subscribers are left alone.
 * A code that was already used in Shopify cannot be told from one that was not: it gets a Stripe code all the same.
 *
 * --conditions=react-server resolves `server-only` to its empty module, as Next's server bundle does
 * (scripts/verify-schema.ts): the Stripe client is src/payments/stripe.ts's, the only file that imports `stripe`.
 */
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { neon } from '@neondatabase/serverless'
import { config } from 'dotenv'
import { paymentsMode, promotionCodes, welcomeCoupon } from '@/payments/stripe'
import { productionCheck } from './backfillPhotoOptions'
import { importSummary, keyRule, planImport, planSummary, runImport, stripeEnvFor, VALID_DAYS, type SubscriberRow } from './importWelcomeCodes'
import { RunnerError, databaseLabel, requireHostForApply, safeErrorLine } from './migrations'

async function main(): Promise<number> {
  // Set before .env.local is read (dotenv never overrides them): what came from this command's own environment
  const sourceOf = (name: string) => (process.env[name] ? ('environment' as const) : ('.env.local' as const))
  const source = sourceOf('DATABASE_URL')
  const keyFrom = sourceOf('STRIPE_SECRET_KEY')
  const couponFrom = sourceOf('STRIPE_WELCOME_COUPON')
  config({ path: join(fileURLToPath(new URL('..', import.meta.url)), '.env.local'), quiet: true })
  const args = process.argv.slice(2)
  const caution = productionCheck(args, source)
  const label = databaseLabel(process.env.DATABASE_URL)
  const apply = args.includes('--apply')
  console.log(`Database: ${label}. ${apply ? 'APPLY: this run makes promotion codes in Stripe and writes to this database.' : 'Dry run: Stripe is not asked and nothing will be written.'}`)
  if (caution) console.log(caution)
  requireHostForApply(args, label)
  const stripeEnv = stripeEnvFor(args, process.env)
  const coupon = welcomeCoupon(process.env)
  const mode = paymentsMode(stripeEnv)
  console.log(keyRule(args, { mode, keySource: mode === 'off' ? 'none' : keyFrom, coupon, couponSource: coupon === null ? 'none' : couponFrom }))

  const sql = neon(process.env.DATABASE_URL as string)
  // The age of a row is worked out by the database (created_at holds no zone); the email is never read
  const found = await sql`
    select id, discount_code, stripe_promotion_code_id, extract(epoch from (now() at time zone 'utc') - created_at)::float8 as age_seconds
    from email_subscribers
    where created_at > (now() at time zone 'utc') - make_interval(days => ${VALID_DAYS + 1})`
  const now = new Date()
  const rows: SubscriberRow[] = found.map((row) => ({
    id: String(row.id),
    code: row.discount_code === null ? null : String(row.discount_code),
    createdAt: new Date(now.getTime() - Number(row.age_seconds) * 1000),
    promotionCodeId: row.stripe_promotion_code_id === null ? null : String(row.stripe_promotion_code_id),
  }))
  const plan = planImport(rows, now)
  for (const line of planSummary(plan)) console.log(line)
  if (!apply) {
    console.log(`Dry run: nothing was made or written. Add --apply --host ${label} to make them.`)
    return 0
  }
  if (plan.toMake.length === 0) {
    console.log('Nothing to make.')
    return 0
  }
  const codes = promotionCodes(stripeEnv)
  if (codes === null || coupon === null) throw new RunnerError('No Stripe key or no coupon. Nothing made.')
  const counts = await runImport(plan.toMake, {
    codes,
    coupon,
    keep: async (id, code, promotionCodeId) => {
      const kept = await sql`
        update email_subscribers set stripe_promotion_code_id = ${promotionCodeId}
        where id = ${id} and discount_code = ${code} and stripe_promotion_code_id is null
        returning id`
      return kept.length === 1
    },
  })
  for (const line of importSummary(counts)) console.log(line)
  return counts.stopped === null && counts.notKept === 0 ? 0 : 1
}

main().then(
  (code) => process.exit(code),
  (error) => {
    if (error instanceof RunnerError) console.error(error.message)
    else console.error(safeErrorLine(error, 'import-welcome-codes failed'))
    process.exit(1)
  },
)
