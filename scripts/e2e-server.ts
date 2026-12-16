/**
 * Playwright's server (npm run e2e): a production build into .next-e2e, then `next start` on 127.0.0.1:3101.
 * A production server compiles nothing on demand and hydrates at once, so a spec's first click lands; the dev
 * server on 3100 is never touched. next-env.d.ts is put back as it was straight after the build, and .next-e2e
 * is removed when Playwright stops the server (SIGTERM: the server is killed outright), when Playwright itself
 * dies (this script is orphaned), when the server ends, before a build in case a run was killed, and by `npm run
 * e2e` (scripts/e2e.ts) after Playwright exits: tsconfig includes .next-e2e/types (pre-added, so the build leaves tsconfig unchanged), and stale
 * generated types there would fail the typecheck once a route is renamed. The build and the server get
 * DATABASE_URL set to the tests' own database (e2eDatabaseUrl, which refuses the copy); Next's own reading of
 * .env.local never replaces a variable already set, so nothing in the run reads the copy. The same way the run has no
 * photo store and an invented photo host (e2eEnv.ts), whatever .env.local holds, and a fake Stripe (fakeStripe.ts)
 * and a fake Shippo (fakeShippo.ts), started here on 127.0.0.1 before the server and stopped with it. A second `next start` of the same build, on
 * E2E_NO_PUBLISHABLE_PORT with the publishable key blank, serves the one spec that needs it missing; it is up
 * before the main server starts, and stopped with it.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config } from 'dotenv'
import { e2eDatabaseUrl } from './e2eDatabase'
import { E2E_BACKUP_ENV, E2E_FAKE_SHIPPO_PORT, E2E_FAKE_STRIPE_PORT, E2E_NO_PUBLISHABLE_PORT, E2E_SHIPPO_ENV, E2E_STORE_ENV, E2E_STRIPE_ENV } from './e2eEnv'
import { startFakeShippo } from './fakeShippo'
import { startFakeStripe } from './fakeStripe'
import { safeErrorLine } from './migrations'

const E2E_PORT = 3101
const DIST = '.next-e2e'
const root = fileURLToPath(new URL('..', import.meta.url))
const outDir = join(root, DIST)
const nextEnv = join(root, 'next-env.d.ts')
const next = join(root, 'node_modules', '.bin', 'next')
config({ path: join(root, '.env.local'), quiet: true })
let databaseUrl: string
try {
  databaseUrl = e2eDatabaseUrl({ E2E_DATABASE_URL: process.env.E2E_DATABASE_URL, E2E_ALLOWED_DB_HOST: process.env.E2E_ALLOWED_DB_HOST, DATABASE_URL: process.env.DATABASE_URL })
} catch (error) {
  console.error(safeErrorLine(error, "The tests' database could not be read. Refusing."))
  process.exit(1)
}
// The photo store stood out, an invented photo host and the fake Stripe (e2eEnv.ts): Next's reading of .env.local
// keeps a variable already set, so the run never has the store's token or a real Stripe key
const env = { ...process.env, ...E2E_STORE_ENV, ...E2E_STRIPE_ENV, ...E2E_SHIPPO_ENV, DATABASE_URL: databaseUrl, NEXT_DIST_DIR: DIST, NEXTAUTH_URL: `http://127.0.0.1:${E2E_PORT}` }

function removeOutput() {
  rmSync(outDir, { recursive: true, force: true })
}

// The stop handlers come before the build: Playwright may stop the run while it builds (a signal to the whole
// process group, then a kill 10 seconds later). The build is synchronous, so a signal during it is handled once
// it ends (it was signalled too); with no server yet, stopping is removing the folder and going.
let server: ReturnType<typeof spawn> | null = null
let keyless: ReturnType<typeof spawn> | null = null
let fakeStripe: Awaited<ReturnType<typeof startFakeStripe>> | null = null
let fakeShippo: Awaited<ReturnType<typeof startFakeShippo>> | null = null
let stopping = false
function stop() {
  if (stopping) return
  stopping = true
  keyless?.kill('SIGKILL')
  if (server) {
    // Killed outright: `next start` would wait for open connections before exiting, past Playwright's limit
    server.kill('SIGKILL')
    return
  }
  fakeStripe?.close()
  fakeShippo?.close()
  removeOutput()
  process.exit(0)
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
// Playwright itself killed outright leaves this script orphaned (its parent changes): stop as if signalled
const parent = process.ppid
setInterval(() => {
  if (process.ppid !== parent) stop()
}, 1000).unref()

removeOutput()
const nextEnvBefore = existsSync(nextEnv) ? readFileSync(nextEnv, 'utf8') : null
const build = spawnSync(next, ['build'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'], env })
if (nextEnvBefore !== null) writeFileSync(nextEnv, nextEnvBefore)
else rmSync(nextEnv, { force: true })
if (build.status !== 0 || stopping) {
  removeOutput()
  process.exit(stopping ? 0 : (build.status ?? 1))
}

try {
  fakeStripe = await startFakeStripe(E2E_FAKE_STRIPE_PORT)
} catch (error) {
  console.error(safeErrorLine(error, `The fake Stripe could not listen on ${E2E_FAKE_STRIPE_PORT}.`))
  removeOutput()
  process.exit(1)
}
try {
  fakeShippo = await startFakeShippo(E2E_FAKE_SHIPPO_PORT)
} catch (error) {
  console.error(safeErrorLine(error, `The fake Shippo could not listen on ${E2E_FAKE_SHIPPO_PORT}.`))
  fakeStripe.close()
  removeOutput()
  process.exit(1)
}

/**
 * The run cannot go on: says why, stops whatever was started, and exits 1, so Playwright reports a failed web
 * server rather than a run that quietly lacks a server one spec needs.
 */
function failRun(message: string): never {
  console.error(message)
  stopping = true
  keyless?.kill('SIGKILL')
  server?.kill('SIGKILL')
  fakeStripe?.close()
  fakeShippo?.close()
  removeOutput()
  process.exit(1)
}

/** Whether a port on 127.0.0.1 is free: listened on and let go at once. */
function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createNetServer()
    probe.once('error', () => resolve(false))
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)))
  })
}

// Taken already (an earlier run's server, or anything else): the keyless spec would talk to whatever holds it
if (!(await portFree(E2E_NO_PUBLISHABLE_PORT))) failRun(`Port ${E2E_NO_PUBLISHABLE_PORT} is taken: the second e2e server (no publishable key) cannot start. Stop what holds it.`)

keyless = spawn(next, ['start', '-H', '127.0.0.1', '-p', String(E2E_NO_PUBLISHABLE_PORT)], {
  cwd: root,
  stdio: 'inherit',
  env: { ...env, ...E2E_BACKUP_ENV, NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: '', NEXTAUTH_URL: `http://127.0.0.1:${E2E_NO_PUBLISHABLE_PORT}` },
})
// Ending at any time before the run stops fails the run, before the main server starts or after
keyless.on('exit', (code, signal) => {
  if (!stopping) failRun(`The second e2e server (no publishable key) stopped (${signal ?? `code ${code}`}).`)
})
// Up before the main server, so Playwright (which waits only for the main one) finds both
for (let tries = 0; ; tries++) {
  const up = await fetch(`http://127.0.0.1:${E2E_NO_PUBLISHABLE_PORT}/login`).then((r) => r.ok, () => false)
  if (up) break
  if (stopping) process.exit(0)
  if (tries >= 120) failRun(`The second e2e server did not answer on ${E2E_NO_PUBLISHABLE_PORT} within a minute.`)
  await new Promise((resolve) => setTimeout(resolve, 500))
}

server = spawn(next, ['start', '-H', '127.0.0.1', '-p', String(E2E_PORT)], { cwd: root, stdio: 'inherit', env })
server.on('exit', (code) => {
  keyless?.kill('SIGKILL')
  fakeStripe?.close()
  fakeShippo?.close()
  removeOutput()
  process.exit(stopping ? 0 : (code ?? 1))
})
