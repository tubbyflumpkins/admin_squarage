import { connect } from 'node:net'

/**
 * The test BROWSER is held on this machine by a proxy on a closed local port (playwright.config.ts): every
 * request to a host other than 127.0.0.1 or localhost goes there and fails at once (Chromium never proxies
 * loopback). This covers the browser only; the servers' own outside calls (Stripe, Shippo, mail) are held by their
 * fakes. Port 9 (discard) is closed on a Mac unless something was started on it.
 */
export const DEAD_PROXY_PORT = 9
export const DEAD_PROXY = `http://127.0.0.1:${DEAD_PROXY_PORT}`

const IN_USE = "The e2e's dead proxy port is in use: outside hosts would not be blocked."

/** Resolves when a connection to the dead proxy's port is refused; throws the plain line if anything else happens. `port` only for trying it. */
export function checkDeadProxyPort(port = DEAD_PROXY_PORT, timeoutMs = 2_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port })
    const fail = () => {
      socket.destroy()
      reject(new Error(IN_USE))
    }
    socket.setTimeout(timeoutMs, fail)
    socket.once('connect', fail)
    socket.once('error', (error: NodeJS.ErrnoException) => {
      socket.destroy()
      if (error.code === 'ECONNREFUSED') resolve()
      else reject(new Error(IN_USE))
    })
  })
}
