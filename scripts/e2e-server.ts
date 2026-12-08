/**
 * Playwright's server (npm run e2e): a production build into .next-e2e, then `next start` on 127.0.0.1:3101.
 * A production server compiles nothing on demand and hydrates at once, so a spec's first click lands; the dev
 * server on 3100 is never touched. next-env.d.ts is put back as it was straight after the build, and .next-e2e
 * is removed when Playwright stops the server (SIGTERM) or the server ends, and before a build in case a run
 * was killed: tsconfig includes .next-e2e/types (pre-added, so the build leaves tsconfig unchanged), and stale
 * generated types there would fail the typecheck once a route is renamed.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const E2E_PORT = 3101
const DIST = '.next-e2e'
const root = fileURLToPath(new URL('..', import.meta.url))
const outDir = join(root, DIST)
const nextEnv = join(root, 'next-env.d.ts')
const next = join(root, 'node_modules', '.bin', 'next')
const env = { ...process.env, NEXT_DIST_DIR: DIST, NEXTAUTH_URL: `http://127.0.0.1:${E2E_PORT}` }

function removeOutput() {
  rmSync(outDir, { recursive: true, force: true })
}

removeOutput()
const nextEnvBefore = existsSync(nextEnv) ? readFileSync(nextEnv, 'utf8') : null
const build = spawnSync(next, ['build'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'], env })
if (nextEnvBefore !== null) writeFileSync(nextEnv, nextEnvBefore)
else rmSync(nextEnv, { force: true })
if (build.status !== 0) {
  removeOutput()
  process.exit(build.status ?? 1)
}

const server = spawn(next, ['start', '-H', '127.0.0.1', '-p', String(E2E_PORT)], { cwd: root, stdio: 'inherit', env })
let stopping = false
function stop(signal: NodeJS.Signals) {
  if (stopping) return
  stopping = true
  server.kill(signal)
}
process.on('SIGTERM', () => stop('SIGTERM'))
process.on('SIGINT', () => stop('SIGINT'))
server.on('exit', (code) => {
  removeOutput()
  process.exit(stopping ? 0 : (code ?? 1))
})
