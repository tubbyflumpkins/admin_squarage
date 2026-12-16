/**
 * npm run build:check: the production build, into .next-check instead of .next, so it never breaks a running
 * dev server. Afterwards, pass or fail, it removes .next-check and puts next-env.d.ts back as it was: tsconfig
 * includes .next-check/types, and stale generated types there (importing pages by path) would fail the
 * typecheck once a route is renamed. Exits with the build's own code.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const outDir = join(root, '.next-check')
const nextEnv = join(root, 'next-env.d.ts')
const nextEnvBefore = existsSync(nextEnv) ? readFileSync(nextEnv, 'utf8') : null

const build = spawnSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit', env: { ...process.env, NEXT_DIST_DIR: '.next-check' } })

rmSync(outDir, { recursive: true, force: true })
if (nextEnvBefore !== null) writeFileSync(nextEnv, nextEnvBefore)
else rmSync(nextEnv, { force: true })

process.exit(build.status ?? 1)
