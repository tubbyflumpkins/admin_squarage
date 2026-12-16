/** The old route's numbers: five requests a minute per IP. */
export const RATE_LIMIT_WINDOW_MS = 60_000
export const RATE_LIMIT_MAX = 5
/** The most IPs counted at once. A flood of distinct IPs pushes out the oldest counts instead of growing memory. */
export const RATE_LIMIT_MAX_KEYS = 10_000

type Count = { count: number; resetTime: number }

/**
 * A fixed-window count per key, in memory, as the old route kept it: the window starts at a key's first request,
 * `max` requests pass in it, the rest are refused until it ends. Each running server instance has its own.
 *
 * Bounded: a key is always (re)inserted when its window starts, so the Map's order is the order windows end in.
 * Expired keys are dropped from the front on each call, and when `maxKeys` are still live the oldest is dropped.
 */
export function createRateLimit({ windowMs = RATE_LIMIT_WINDOW_MS, max = RATE_LIMIT_MAX, maxKeys = RATE_LIMIT_MAX_KEYS } = {}) {
  const counts = new Map<string, Count>()

  return {
    /** True if this request may go on; counts it. */
    allow(key: string, nowMs: number): boolean {
      for (const [k, v] of counts) {
        if (nowMs <= v.resetTime) break
        counts.delete(k)
      }

      const current = counts.get(key)
      if (!current || nowMs > current.resetTime) {
        counts.delete(key)
        while (counts.size >= maxKeys) counts.delete(counts.keys().next().value as string)
        counts.set(key, { count: 1, resetTime: nowMs + windowMs })
        return true
      }
      if (current.count >= max) return false
      current.count++
      return true
    },
    /** How long the key's window has left at `nowMs`, or null when it has none running. Counts nothing. */
    msLeft(key: string, nowMs: number): number | null {
      const current = counts.get(key)
      return current && nowMs <= current.resetTime ? current.resetTime - nowMs : null
    },
    size: () => counts.size,
  }
}
