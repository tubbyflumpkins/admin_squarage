// The one answer to "is this production" for a key or a base address (the final review's I1). Pure.

/**
 * Production needs two things true: VERCEL_ENV and NODE_ENV are both 'production'. Vercel's Production runs with
 * both. A machine running `next dev` (NODE_ENV development), or a script (NODE_ENV unset), is never production,
 * whatever its settings file says: a file pulled from Production (`vercel env pull`, or `vercel link` rewriting
 * `.env.local`) carries VERCEL_ENV=production AND the live keys, so VERCEL_ENV alone would make a laptop live.
 *
 * Read by Stripe's key and base address (clientOptions, embeddedStandIn, src/payments/stripe.ts), the webhook's
 * mode rule (liveWebhookDeps), Shippo's key and base address (src/shipping/shippo.ts) and the flat test rate
 * (src/shipping/testFlatRate.ts). The mail guard has the same body of its own (isMailProduction,
 * src/mail/guard.ts); a test holds the two equal. Nothing else reads VERCEL_ENV (production.test.ts).
 *
 * A script that must reach a live service from a laptop says so itself, by handing its client both names
 * (scripts/importWelcomeCodes.ts, stripeEnvFor, behind `--production` and its key rule). Nothing else may.
 */
export function isProduction(env: { [name: string]: string | undefined }): boolean {
  return env.VERCEL_ENV === 'production' && env.NODE_ENV === 'production'
}
