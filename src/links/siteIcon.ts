// Pure: no server imports

/**
 * The icon address stored for a quick link, as the old admin stored one: Google's favicon service, asked for
 * the site's hostname only (never the path, query, port or a sign-in in the address). An address that does not
 * parse, or has no hostname, has no icon: null.
 */
export function siteIconFor(address: string): string | null {
  let hostname: string
  try {
    hostname = new URL(address).hostname
  } catch {
    return null
  }
  if (hostname === '') return null
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostname)}&sz=64`
}
