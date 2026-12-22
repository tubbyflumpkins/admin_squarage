import { describe, expect, test } from 'vitest'
import { localDeliveryFeeCents, localDeliveryOf, localDeliverySchema, localDeliveryWords } from './shippingValues'

const base = { enabled: true, radiusMiles: 10, feeCents: 2000 }

describe('local delivery: free from an amount', () => {
  test('$249.99 pays the fee, $250.00 is free: "or more", not "above"', () => {
    const setting = { ...base, freeFromCents: 25_000 }
    expect(localDeliveryFeeCents(setting, 24_999)).toBe(2000)
    expect(localDeliveryFeeCents(setting, 25_000)).toBe(0)
    expect(localDeliveryFeeCents(setting, 25_001)).toBe(0)
    expect(localDeliveryFeeCents(setting, 0)).toBe(2000)
  })

  test('with no free-from amount the fee is the fee, whatever the order', () => {
    expect(localDeliveryFeeCents(base, 0)).toBe(2000)
    expect(localDeliveryFeeCents(base, 99_999_999)).toBe(2000)
    expect(localDeliveryFeeCents({ ...base, feeCents: 0 }, 100)).toBe(0)
  })

  test('a row stored before the field reads as it always did, and a row with it reads whole', () => {
    expect(localDeliveryOf(JSON.stringify(base))).toEqual(base)
    expect(localDeliveryOf(JSON.stringify(base))).not.toHaveProperty('freeFromCents')
    expect(localDeliveryOf(JSON.stringify({ ...base, freeFromCents: 25_000 }))).toEqual({ ...base, freeFromCents: 25_000 })
  })

  test('the amount is whole cents above 0, or left out; anything else is not a valid setting', () => {
    expect(localDeliverySchema.safeParse({ ...base, freeFromCents: 1 }).success).toBe(true)
    expect(localDeliverySchema.safeParse({ ...base, freeFromCents: undefined }).success).toBe(true)
    for (const bad of [0, -1, 250.5, Number.NaN, '25000', null, 1_000_000_001]) expect(localDeliverySchema.safeParse({ ...base, freeFromCents: bad }).success).toBe(false)
    expect(localDeliveryOf(JSON.stringify({ ...base, freeFromCents: 0 }))).toBeNull()
  })

  test('the sentence under the field says the rule in dollars', () => {
    expect(localDeliveryWords({ ...base, freeFromCents: 25_000 })).toBe('Free for orders of $250 or more. $20 below that.')
    expect(localDeliveryWords({ ...base, feeCents: 1250, freeFromCents: 9_950 })).toBe('Free for orders of $99.50 or more. $12.50 below that.')
    expect(localDeliveryWords(base)).toBe('$20 for every order.')
    // a fee of $0 is free for everyone, with or without the amount: the sentence the card always had
    expect(localDeliveryWords({ ...base, feeCents: 0 })).toBe('A fee of $0 shows as Free.')
    expect(localDeliveryWords({ ...base, feeCents: 0, freeFromCents: 25_000 })).toBe('A fee of $0 shows as Free.')
  })
})
