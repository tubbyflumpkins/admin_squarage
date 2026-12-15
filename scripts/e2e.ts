/**
 * `npm run e2e`: Playwright, then the e2e server's build folder (.next-e2e) removed whatever happened, its
 * arguments passed on (`npm run e2e -- tests/e2e/pay.spec.ts`). The server script removes the folder itself when
 * it is stopped; this covers a run whose server never got to (Playwright killed outright, a server killed by
 * the 10-second shutdown limit). A signal sent to this process alone (not its group, as a terminal's Ctrl-C is)
 * is passed to Playwright, and the folder still goes once Playwright has stopped.
 */
import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const playwright = spawn(join(root, 'node_modules', '.bin', 'playwright'), ['test', ...process.argv.slice(2)], { cwd: root, stdio: 'inherit' })
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => playwright.kill(signal))
playwright.on('exit', (code, signal) => {
  rmSync(join(root, '.next-e2e'), { recursive: true, force: true })
  process.exit(code ?? (signal ? 1 : 0))
})
