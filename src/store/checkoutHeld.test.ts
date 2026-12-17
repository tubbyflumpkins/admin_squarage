// @vitest-environment node
import { HELD_VERSION, createTurns, currentHeld, storeLimits } from './checkoutCore'

// What `next dev` holds on globalThis across a hot reload (checkoutLive.ts): kept while it is this code's, rebuilt when it is not.

test('nothing held, or anything that is not a held state: a new one', () => {
  for (const held of [undefined, null, 'x', 7, {}, { limits: {}, turns: () => {} }]) {
    const made = currentHeld(held)
    expect(made.version).toBe(HELD_VERSION)
    expect(typeof made.limits.link).toBe('function')
    expect(typeof made.turns).toBe('function')
  }
})

test('a held object of an older shape (the limits before `link` existed) is replaced, so a link start never meets limits.link undefined', () => {
  const old: Record<string, unknown> = { ...storeLimits() }
  delete old.link
  const held = { limits: old, turns: createTurns() }
  const made = currentHeld(held)
  expect(made).not.toBe(held)
  expect(made.limits.link('token', Date.now())).toBe(true)
  // the same with a version that is not this code's
  const stale = { version: HELD_VERSION - 1, limits: storeLimits(), turns: createTurns() }
  expect(currentHeld(stale)).not.toBe(stale)
  // and one whose limit is no function
  expect(currentHeld({ version: HELD_VERSION, limits: { ...storeLimits(), start: 5 }, turns: createTurns() }).limits.start).toBeTypeOf('function')
})

test('a current one is kept as it is, counters and turns with it', () => {
  const held = currentHeld(undefined)
  expect(held.limits.link('same-link', 1_000)).toBe(true)
  expect(currentHeld(held)).toBe(held)
  // 20 a minute for one link: the counter survived the second read
  for (let n = 1; n < 20; n++) expect(currentHeld(held).limits.link('same-link', 1_000)).toBe(true)
  expect(currentHeld(held).limits.link('same-link', 1_000)).toBe(false)
})
