import { defineConfig } from '@playwright/test'
import { config } from 'dotenv'

// The dev server and the minted session cookie must share NEXTAUTH_SECRET. 127.0.0.1, never localhost:
// cookies ignore ports, and a localhost cookie from this app would clobber the website's dev session
config({ path: '.env.local', quiet: true })

export default defineConfig({
  testDir: 'tests/e2e',
  use: { baseURL: 'http://127.0.0.1:3100' },
  webServer: {
    command: 'npm run dev',
    url: 'http://127.0.0.1:3100',
    reuseExistingServer: true,
  },
})
