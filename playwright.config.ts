import { defineConfig } from '@playwright/test'
import { config } from 'dotenv'
import { e2eDatabaseUrl } from './scripts/e2eDatabase'
import { databaseLabel, safeErrorLine } from './scripts/migrations'
import { DEAD_PROXY } from './tests/e2e/deadProxy'

// The server and the minted session cookie must share NEXTAUTH_SECRET (from .env.local). 127.0.0.1, never
// localhost: cookies ignore ports, and a localhost cookie from this app would clobber the website's dev session
config({ path: '.env.local', quiet: true })

// On a failure Playwright writes the whole page, as text, into test-results/<test>/error-context.md. The tests'
// database is a branch of the copy, so a page holds real rows (labs' customer links on Orders): no snapshot.
// This is the one switch Playwright has for it (its fixture's _takePageSnapshot); a worker loads this file too
process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1'

// The tests have a database of their own (E2E_DATABASE_URL), never the copy Dylan looks at (DATABASE_URL). The
// server (scripts/e2e-server.ts), the global setup and the specs all take it from e2eDatabaseUrl, which refuses
// anything else; a refusal stops the run here, before a build
try {
  const label = databaseLabel(e2eDatabaseUrl({ E2E_DATABASE_URL: process.env.E2E_DATABASE_URL, E2E_ALLOWED_DB_HOST: process.env.E2E_ALLOWED_DB_HOST, DATABASE_URL: process.env.DATABASE_URL }), 'E2E_DATABASE_URL')
  // Once, from the runner: a worker loads this file again
  if (process.env.TEST_WORKER_INDEX === undefined) console.log(`E2E database: ${label}`)
} catch (error) {
  console.error(safeErrorLine(error, "The tests' database could not be read. Refusing."))
  process.exit(1)
}

// Playwright starts its own production server on 3101 (scripts/e2e-server.ts), never the dev server on 3100:
// a production build compiles nothing on demand and hydrates at once, so a first click lands and saves are quick
const E2E_URL = 'http://127.0.0.1:3101'
process.env.NEXTAUTH_URL = E2E_URL

export default defineConfig({
  testDir: 'tests/e2e',
  // One at a time: with three, the bursts of queries stalled the remote database copy for many seconds at a
  // time (one probe query took 110s), and saves and page loads timed out at random
  workers: 1,
  // Server actions make a round trip to the remote database
  expect: { timeout: 10_000 },
  // Makes the E2E users the minted sessions name, and deletes them after the run
  globalSetup: './tests/e2e/users.ts',
  use: {
    baseURL: E2E_URL,
    // The test BROWSER never leaves this machine: every request to a host other than 127.0.0.1 or localhost goes
    // to a proxy on a closed local port and fails at once (Chromium never proxies loopback; the global setup checks
    // the port is closed). A spec that wants an outside answer gives its own with page.route, which comes before
    // the network. The servers' own outside calls are not covered here: their fakes hold them
    proxy: { server: DEAD_PROXY, bypass: '127.0.0.1,localhost' },
  },
  webServer: {
    // node itself, not tsx's wrapper: tsx's parent process gives the script about 60 ms to acknowledge a signal
    // and then kills it, before it can stop its server and remove its build folder
    command: 'node --import tsx scripts/e2e-server.ts',
    url: `${E2E_URL}/login`,
    reuseExistingServer: false,
    // The production build comes first
    timeout: 300_000,
    // SIGTERM, so the server script removes its build folder
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
  },
})
