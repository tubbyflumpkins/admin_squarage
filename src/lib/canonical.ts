// Pure (no server-only): the fingerprints of a session (payments/fingerprint.ts) and of a labs link (store/link.ts) hash this.

/** A value with every object's keys sorted, so the same content serializes the same whatever the key order. */
export function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical((value as Record<string, unknown>)[key])]))
  }
  return value
}
