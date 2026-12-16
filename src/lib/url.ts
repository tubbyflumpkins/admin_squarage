// Pure: no server imports, so a form may check an address before it is sent

/** A scheme at the start: `https:`, `javascript:`, `data:`. */
const SCHEME = /^[a-z][a-z0-9+.-]*:/i

/**
 * An address a person typed, as a link that is safe to render: trimmed, `https://` put before a bare
 * `example.com/x`, and normalised. Only `http:` and `https:` pass; anything else (javascript:, data:,
 * a relative or protocol-relative address, nothing) is null.
 */
export function safeHttpUrl(text: string): string | null {
  const trimmed = text.trim()
  if (trimmed === '' || trimmed.startsWith('/') || trimmed.startsWith('\\')) return null
  let url: URL
  try {
    url = new URL(SCHEME.test(trimmed) ? trimmed : `https://${trimmed}`)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  return url.hostname ? url.href : null
}
