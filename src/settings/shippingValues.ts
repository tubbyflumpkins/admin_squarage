import { z } from 'zod'

// The shipping settings as stored: three rows of the settings table, each one JSON text. Pure, no database: the
// reader (queries.ts), the writers (actions.ts) and the rate source share these. A stored value that is not valid
// reads as "not set" (null), never half of a value; handling alone has a default (0).

/** Where parcels are sent from: the studio. Read by the rate source for Shippo, and for the ZIP that local delivery is measured from. */
export const SHIP_FROM_KEY = 'ship_from'
/** Local delivery near the studio: whether it is offered, how far, and its fee. */
export const LOCAL_DELIVERY_KEY = 'local_delivery'
/** An amount added to every carrier offer. */
export const HANDLING_KEY = 'shipping_handling'

const required = (what: string, max: number) => z.string({ error: `Enter ${what}.` }).trim().min(1, `Enter ${what}.`).max(max, `Keep ${what} under ${max} characters.`)

export const shipFromSchema = z.strictObject({
  name: required('the name of the business', 100),
  street1: required('the street', 100),
  street2: z.string({ error: 'Enter line 2 or leave it empty.' }).trim().max(100, 'Keep line 2 under 100 characters.'),
  city: required('the city', 60),
  state: z.string({ error: 'Enter the two-letter state.' }).trim().toUpperCase().regex(/^[A-Z]{2}$/, 'Enter the two-letter state.'),
  zip: z.string({ error: 'Enter a 5 digit ZIP.' }).trim().regex(/^\d{5}(?:-\d{4})?$/, 'Enter a 5 digit ZIP.'),
  phone: z.string({ error: 'Enter a phone number.' }).trim().regex(/^[0-9+()\-. ]{7,30}$/, 'Enter a phone number.'),
  // The studio's own email, sent on a label's from address only: USPS refuses a label without one (A6, found with Shippo's test key). Optional, so a value stored before it stays valid.
  email: z
    .string({ error: 'Enter an email address like name@example.com.' })
    .trim()
    .max(200, 'Keep the email under 200 characters.')
    .refine((text) => text === '' || z.email().safeParse(text).success, 'Enter an email address like name@example.com.')
    .optional(),
})
export type ShipFrom = z.infer<typeof shipFromSchema>

export const MAX_RADIUS_MILES = 500
export const MAX_FEE_CENTS = 1_000_000
export const localDeliverySchema = z.strictObject({
  enabled: z.boolean({ error: 'Turn it on or off.' }),
  radiusMiles: z.number({ error: 'Enter the distance in miles.' }).gt(0, 'Enter a distance above 0.').max(MAX_RADIUS_MILES, `Keep the distance to ${MAX_RADIUS_MILES} miles or less.`),
  feeCents: z.number({ error: 'Enter the fee.' }).int('Enter the fee in whole cents.').min(0, 'The fee cannot be below 0.').max(MAX_FEE_CENTS, 'That fee is too high.'),
})
export type LocalDelivery = z.infer<typeof localDeliverySchema>

export const MAX_HANDLING_CENTS = 100_000
export const handlingSchema = z.strictObject({
  cents: z.number({ error: 'Enter the amount.' }).int('Enter the amount in whole cents.').min(0, 'The amount cannot be below 0.').max(MAX_HANDLING_CENTS, 'That amount is too high.'),
})
export type Handling = z.infer<typeof handlingSchema>
export const NO_HANDLING: Handling = { cents: 0 }

function parsed<T>(schema: z.ZodType<T>, stored: string | null | undefined): T | null {
  if (stored === null || stored === undefined) return null
  try {
    const result = schema.safeParse(JSON.parse(stored))
    return result.success ? result.data : null
  } catch {
    return null
  }
}

/** The ship-from a stored value means, or null (not set). */
export const shipFromOf = (stored: string | null | undefined): ShipFrom | null => parsed(shipFromSchema, stored)
/** The local delivery rule a stored value means, or null (not set: nothing is offered). */
export const localDeliveryOf = (stored: string | null | undefined): LocalDelivery | null => parsed(localDeliverySchema, stored)
/** The handling a stored value means: 0 cents when not set. */
export const handlingOf = (stored: string | null | undefined): Handling => parsed(handlingSchema, stored) ?? NO_HANDLING

/** The three settings together, as the rate source reads them. */
export type ShippingSettings = { shipFrom: ShipFrom | null; localDelivery: LocalDelivery | null; handling: Handling }
