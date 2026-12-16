// The photo store's public host, and which addresses Next's image optimizer may resize. One rule for
// next.config.ts (what the optimizer may fetch) and Photo (what it asks the optimizer for), so the two never
// disagree. No imports: next.config.ts loads it. The host is read from NEXT_PUBLIC_PHOTO_HOST, never written here.

// A dotted host name: labels of letters, digits and hyphens, none starting or ending with a hyphen. No scheme, port,
// path, user or wildcard, so nothing but this one host can ever match.
const HOST_NAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/

/** The store's host from the variable (trimmed, lower case), or null when it is unset or anything but a host name. */
export function photoHostOf(value: string | undefined): string | null {
  const host = value?.trim().toLowerCase() ?? ''
  return HOST_NAME.test(host) ? host : null
}

/**
 * Whether the optimizer may resize this address: https, exactly our host, no port, user, query or fragment, a
 * path under `/catalog/`. Anything else, and everything when no host is configured, is drawn as it is.
 */
export function optimizable(src: string, host: string | null): boolean {
  if (host === null) return false
  let url: URL
  try {
    url = new URL(src)
  } catch {
    return false
  }
  return (
    url.protocol === 'https:' &&
    url.hostname === host &&
    url.port === '' &&
    url.username === '' &&
    url.password === '' &&
    url.search === '' &&
    url.hash === '' &&
    url.pathname.startsWith('/catalog/') &&
    !src.includes('#') &&
    !src.includes('?')
  )
}

/** next.config.ts' `images.remotePatterns`: our host alone, https, no port, under `/catalog/`, no query; none with no host. */
export function photoPatterns(host: string | null) {
  return host === null ? [] : [{ protocol: 'https' as const, hostname: host, port: '', pathname: '/catalog/**', search: '' }]
}
