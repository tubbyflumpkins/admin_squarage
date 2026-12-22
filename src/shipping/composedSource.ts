import type { ShippingSettings } from '@/settings/shippingValues'
import { priceShipping } from './priceShipping'
import type { ShippedLine } from './productShipping'
import type { RateLine, RateSource } from './rates'
import type { ShippoQuote } from './shippo'
import { testFlatRateCents, testFlatRateSource } from './testFlatRate'

// The rate source the checkout uses: the real one (priceShipping) with the dev-only flat test rate behind it as a
// fallback for one case only: the checkout cannot be priced because the owner has not set something up yet.

/**
 * Why a checkout cannot be priced for want of set-up, or null when it can be asked of the carriers. Pure.
 * `lines`: the indexes of the lines whose product has no valid shipping set-up. `shipFrom`: the ship-from address is not set.
 * Nothing else counts: an address the carriers cannot price is never a set-up reason, and neither is an empty cart.
 */
export type SetupGap = { lines: number[]; shipFrom: boolean }

export function setupGap(shipped: readonly ShippedLine[], settings: Pick<ShippingSettings, 'shipFrom'>): SetupGap | null {
  if (shipped.length === 0) return null
  const lines = shipped.flatMap((line, at) => (line.shipping === null ? [at] : []))
  const shipFrom = settings.shipFrom === null
  return lines.length === 0 && !shipFrom ? null : { lines, shipFrom }
}

export type ComposedDeps = {
  /** How each line ships: `shippingOf` (queries.ts) over the catalog rows. Throws when the rows cannot be read. */
  shippingOf(lines: readonly RateLine[]): Promise<ShippedLine[]>
  /** The three shipping settings: `getShippingSettings` (settings/queries.ts). Throws when they cannot be read. */
  settings(): Promise<ShippingSettings>
  quote: ShippoQuote
  /** One line per quote the carrier had nothing to offer for (counts and failure classes only) and per set-up gap. */
  log?: (line: string) => void
  /** The environment the flat test rate reads (STORE_TEST_FLAT_RATE_CENTS, and what isProduction reads). */
  env?: { [name: string]: string | undefined }
}

/** The line the owner reads in the log: the products to set up by id (never a customer field), and the ship-from when it is missing. */
function gapLine(gap: SetupGap, lines: readonly RateLine[]): string {
  const ids = [...new Set(gap.lines.map((at) => lines[at]?.productId ?? 'a line with no product'))]
  const parts = [...(ids.length === 0 ? [] : [`shipping is not set for product ${ids.join(', ')}`]), ...(gap.shipFrom ? ['the ship-from address is not set in Settings'] : [])]
  return `Shipping rates: no rates, ${parts.join('; ')}`
}

/**
 * Real prices (local delivery, carriers, freight) when every line is set up and the ship-from is set: whatever
 * that answers stands, a real `no_rates` too. When not, and STORE_TEST_FLAT_RATE_CENTS is honoured (outside
 * production), the flat test offer answers; otherwise `no_rates`, logged once naming the products to set up.
 * A failure to read the rows or settings throws (the caller takes it as `no_rates`).
 */
export function composedRateSource(deps: ComposedDeps): RateSource {
  const env = deps.env ?? process.env
  const flat = testFlatRateSource(env)
  return {
    async quote(lines, address, signal, budget) {
      const [shipped, settings] = await Promise.all([deps.shippingOf(lines), deps.settings()])
      const gap = setupGap(shipped, settings)
      if (gap !== null) {
        if (testFlatRateCents(env) !== null) return flat.quote(lines, address, signal)
        deps.log?.(gapLine(gap, lines))
        return 'no_rates'
      }
      // The items' subtotal as the checkout froze it (a link's stand-in line carries the link's own): local delivery's free-from amount is compared with it
      const subtotalCents = lines.reduce((sum, line) => sum + line.quantity * line.unitCents, 0)
      return priceShipping({ lines: shipped, subtotalCents, address, settings, quote: deps.quote, signal, budget, log: deps.log })
    },
  }
}
