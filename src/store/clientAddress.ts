// Pure, with no import: the checkout's routes and the sign-up endpoint both read it.

/** An IP as a header carries one: digits, hex, dots and colons, at most 45 characters. */
const IP = /^[0-9A-Fa-f:.]{2,45}$/

/**
 * Whose limit a request counts against: the customer's address the website's server sent (`X-Store-Client-IP`,
 * read only after the secret matched: anyone can send a header), else the caller's own.
 */
export function customerAddress(header: string | null, caller: string): string {
  const sent = header?.trim() ?? ''
  return IP.test(sent) ? sent : caller
}
