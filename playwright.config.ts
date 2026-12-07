import { defineConfig } from '@playwright/test'
import { config } from 'dotenv'

// The dev server and the minted session cookie must share NEXTAUTH_SECRET
config({ path: '.env.local', quiet: true })

export default defineConfig({
  testDir: 'tests/e2e',
  use: { baseURL: 'http://localhost:3100' },
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:3100',
    reuseExistingServer: true,
  },
})
