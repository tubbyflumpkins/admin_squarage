import { createHash } from 'node:crypto'
import { frozenLineName, type FrozenLine } from './freeze'

// Which lines a Checkout Session was last written with: a hash kept in the session's own metadata, written in the
// same call that writes its `line_items` (the create, and every update that carries lines), and compared with the
// checkout row's lines wherever the two are held to agree (the start call's reuse of an open session, the shipping
// call, the webhook's check of a paid session). The subtotal alone cannot tell two carts of one price apart (the
// same piece in another finish, two pieces at one price). Pure: no database, no Stripe.

/** The key the hash goes under in the session's own metadata (never the payment intent's). */
export const LINES_HASH_KEY = 'lines_hash'

/** What of a frozen line the hash reads: which thing it is, the name Stripe shows, its price and how many. */
export type HashedLine = Pick<FrozenLine, 'variantId' | 'productId' | 'title' | 'variantTitle' | 'quantity' | 'unitCents'>

/**
 * The hash of a checkout's frozen lines: SHA-256, hex, of each line's variant id, product id, name as Stripe is
 * sent it (frozenLineName), price each and quantity, in the lines' own order (the order the row keeps and Stripe is
 * sent). Nothing of a customer's is in it, and nothing the session is not written with (a photo, a collection, the
 * office's own title). 64 characters: far under a metadata value's 500.
 */
export function linesHash(lines: readonly HashedLine[]): string {
  const content = lines.map((line) => [line.variantId, line.productId, frozenLineName(line), line.unitCents, line.quantity])
  return createHash('sha256').update(JSON.stringify(content)).digest('hex')
}

/** The hash a session's metadata holds, or null: a session made before the hash was written, or not by this app. */
export function linesHashOf(metadata: unknown): string | null {
  if (metadata === null || typeof metadata !== 'object') return null
  const held = (metadata as Record<string, unknown>)[LINES_HASH_KEY]
  return typeof held === 'string' && /^[0-9a-f]{64}$/.test(held) ? held : null
}

/**
 * Whether a session's hash says it holds these lines. A session with no hash (made before this) cannot say: true,
 * so it is judged as before, by its subtotal alone.
 */
export function holdsLines(sessionHash: string | null, lines: readonly HashedLine[]): boolean {
  return sessionHash === null || sessionHash === linesHash(lines)
}
