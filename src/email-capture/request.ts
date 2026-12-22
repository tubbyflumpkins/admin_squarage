// Imported by the middleware too (clientIp): nothing here may import a Node module (`node:crypto` and the like).

/** What the route hands on when the body is not JSON, is too large, or cannot be read: the bad-body answer. */
export const UNREADABLE_BODY: unique symbol = Symbol('unreadable body')

/** The largest body read, in bytes. The popup sends an address and a flag, well under 200 bytes. */
export const MAX_BODY_BYTES = 8 * 1024

/**
 * The body parsed as JSON, read no further than `maxBytes`. Anything that is not JSON within the limit is
 * UNREADABLE_BODY, never a thrown error. The content type is not checked, as the old route never checked it.
 */
export async function readJsonBody(request: Request, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  const declared = Number(request.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) return UNREADABLE_BODY
  if (!request.body) return UNREADABLE_BODY

  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel().catch(() => {})
        return UNREADABLE_BODY
      }
      chunks.push(value)
    }
    const bytes = new Uint8Array(size)
    let at = 0
    for (const chunk of chunks) {
      bytes.set(chunk, at)
      at += chunk.byteLength
    }
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return UNREADABLE_BODY
  }
}

/** The longest IP the subscribers table stores (its ip_address column is 45 characters). */
const MAX_IP_LENGTH = 45

/**
 * The caller's IP, for the rate limit and the row: the first address of X-Forwarded-For (Vercel sets that
 * header itself and drops what the caller sent), else X-Real-IP, else 'unknown', as the old route had it.
 */
export function clientIp(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  const real = headers.get('x-real-ip')?.trim()
  return (forwarded || real || 'unknown').slice(0, MAX_IP_LENGTH)
}
