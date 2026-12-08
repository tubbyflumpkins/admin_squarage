import { defineConfig } from '@playwright/test'
import { config } from 'dotenv'

// The server and the minted session cookie must share NEXTAUTH_SECRET (from .env.local). 127.0.0.1, never
// localhost: cookies ignore ports, and a localhost cookie from this app would clobber the website's dev session
config({ path: '.env.local', quiet: true })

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
  use: { baseURL: E2E_URL },
  webServer: {
    command: 'npx tsx scripts/e2e-server.ts',
    url: `${E2E_URL}/login`,
    reuseExistingServer: false,
    // The production build comes first
    timeout: 300_000,
    // SIGTERM, so the server script removes its build folder
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
  },
})
