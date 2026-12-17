/**
 * The email addresses in a piece of text or markup that are not invented ones (`@example.test`). Unicode-aware
 * (`josé@x.com`), case-insensitive, and read inside attributes too (a `mailto:` href, a `title`): the screenshot
 * spec feeds it the page's text and its HTML and refuses to take a picture while any is left. A font link's
 * `wght@400` is not an address (no dot in what follows the @). Pure.
 */
const ADDRESS = /[^\s@<>"'=:;,()]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/giu

export function strangerAddresses(text: string): string[] {
  return (text.match(ADDRESS) ?? []).filter((address) => !/@example\.test$/i.test(address))
}
