import { createRateLimit, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS } from './rateLimit'

test("the old route's numbers", () => {
  expect(RATE_LIMIT_MAX).toBe(5)
  expect(RATE_LIMIT_WINDOW_MS).toBe(60_000)
})

test('five pass in a window, the sixth is refused, a new window starts after it ends', () => {
  const limit = createRateLimit()
  for (let i = 0; i < 5; i++) expect(limit.allow('a', 1000 + i)).toBe(true)
  expect(limit.allow('a', 2000)).toBe(false)
  expect(limit.allow('b', 2000)).toBe(true)
  expect(limit.allow('a', 1000 + 60_000)).toBe(false)
  expect(limit.allow('a', 1001 + 60_000)).toBe(true)
})

test('expired counts are dropped as time passes', () => {
  const limit = createRateLimit({ windowMs: 100 })
  for (let i = 0; i < 50; i++) limit.allow(`ip-${i}`, i)
  expect(limit.size()).toBe(50)
  limit.allow('late', 1000)
  expect(limit.size()).toBe(1)
})

test('a flood of distinct IPs inside one window never holds more than maxKeys; the oldest go first', () => {
  const limit = createRateLimit({ maxKeys: 100 })
  for (let i = 0; i < 10_000; i++) limit.allow(`ip-${i}`, 5)
  expect(limit.size()).toBe(100)
  // The newest are still counted
  for (let i = 0; i < 4; i++) limit.allow('ip-9999', 6)
  expect(limit.allow('ip-9999', 6)).toBe(false)
})

test('how long a key has left in its window, or null when it has none running', () => {
  const limit = createRateLimit({ windowMs: 1000 })
  expect(limit.msLeft('a', 0)).toBeNull()
  limit.allow('a', 100)
  expect(limit.msLeft('a', 400)).toBe(700)
  expect(limit.msLeft('a', 1100)).toBe(0)
  expect(limit.msLeft('a', 1101)).toBeNull()
})
