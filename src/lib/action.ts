import 'server-only'
import { unstable_rethrow } from 'next/navigation'
import { ZodError } from 'zod'
import { AccessError } from '@/auth/access'
import { fail, type ActionResult } from './result'

/**
 * An action's catch: what the person is told, never the error itself. Next's own control flow (`redirect()`,
 * `notFound()`) is thrown on first, so it is never swallowed. A refusal says so; a ZodError marks each field
 * (by the first segment of its path, the first message for it), and a root-level issue (an object refine)
 * becomes the message; anything else is logged here and told as `otherwise` ("That did not save. Try again."
 * unless the action saves nothing and has truer words). `catch (error) { return failureOf(error) }`
 */
export function failureOf(error: unknown, otherwise = 'That did not save. Try again.'): ActionResult<never> {
  unstable_rethrow(error)
  if (error instanceof AccessError) return fail(error.status === 401 ? 'You are signed out. Sign in again.' : 'You cannot do that.')
  if (error instanceof ZodError) {
    const fields: Record<string, string> = {}
    for (const issue of error.issues) {
      const key = issue.path[0]
      if (key !== undefined) fields[String(key)] ??= issue.message
    }
    const root = error.issues.find((issue) => issue.path.length === 0)
    return fail(root?.message ?? 'Check the marked fields.', Object.keys(fields).length > 0 ? fields : undefined)
  }
  console.error(failureLine(error))
  return fail(otherwise)
}

const POSTGRES_CODE = /^[0-9A-Z]{5}$/

/** The first Postgres error on the error or on what it wraps (drizzle wraps the driver's error as its cause). */
function postgresErrorOf(error: unknown): { code: string; constraint?: unknown } | null {
  for (let at: unknown = error, depth = 0; at && typeof at === 'object' && depth < 4; at = (at as { cause?: unknown }).cause, depth++) {
    const found = at as { code?: unknown; constraint?: unknown }
    if (typeof found.code === 'string' && POSTGRES_CODE.test(found.code)) return { code: found.code, constraint: found.constraint }
  }
  return null
}

/**
 * Whether the database refused a write with this Postgres code on this constraint: read on the error or on
 * what it wraps (drizzle wraps the driver's error as its cause). The first Postgres code found decides. An
 * action catches a refusal it can word (`refusedBy(error, '23505', 'things_handle_unique')`) and throws on
 * anything else, to failureOf.
 */
export function refusedBy(error: unknown, code: string, constraint: string): boolean {
  const found = postgresErrorOf(error)
  return found !== null && found.code === code && found.constraint === constraint
}

/** The Postgres code a failed statement answered with (the first found, as refusedBy reads it), or null for any other failure. */
export function postgresCodeOf(error: unknown): string | null {
  return postgresErrorOf(error)?.code ?? null
}
const IDENTIFIER = /^\w{1,63}$/
// A frame: "    at saveTask (<any path>/src/tasks/actions.ts:42:7)" or "    at <any path>/src/x.ts:1:2". Its
// function, if named, and its place from src/ on. A frame from node_modules is not ours, even under a src/
const FRAME = /^\s+at (.+)$/
const FUNCTION = /^[\w$.<>[\] ]{1,100}$/
const PLACE = /(?:^|\/)(src\/[\w$./@[\]-]+:\d+:\d+)$/

/** The first frame of the stack inside this app's src/, or undefined. The message is cut off first, unread. */
function whereInSrc(error: object): string | undefined {
  const stack = (error as { stack?: unknown }).stack
  if (typeof stack !== 'string') return undefined
  const said = (error as { message?: unknown }).message
  const message = typeof said === 'string' ? said : ''
  const at = message === '' ? -1 : stack.indexOf(message)
  const frames = (at >= 0 ? stack.slice(at + message.length) : stack).split('\n')
  for (const frame of frames) {
    if (frame.includes('node_modules')) continue
    const body = FRAME.exec(frame)?.[1]
    if (!body) continue
    const split = body.endsWith(')') ? body.indexOf(' (') : -1
    const fn = split > 0 ? body.slice(0, split) : undefined
    const place = PLACE.exec(split > 0 ? body.slice(split + 2, -1) : body)?.[1]
    if (place && (fn === undefined || FUNCTION.test(fn))) return fn ? `${fn} (${place})` : place
  }
  return undefined
}

/**
 * What the server log says about a failed action. A database error (a Postgres code on it or a cause): its
 * name, the code, the constraint's name and the SQL text when the error carries it (drizzle's DrizzleQueryError
 * has `query`). Anything else: its name and the first frame of its stack inside src/. Never its message, its
 * `params` or a cause's message: those hold what was typed (a private note, a task title, customer data).
 */
export function failureLine(error: unknown): string {
  const named = error && typeof error === 'object' ? (error as { name?: unknown }).name : undefined
  const name = typeof named === 'string' && /^\w{1,60}$/.test(named) ? named : typeof error
  let code: string | undefined
  let constraint: string | undefined
  let query: string | undefined
  for (let at: unknown = error, depth = 0; at && typeof at === 'object' && depth < 4; at = (at as { cause?: unknown }).cause, depth++) {
    const found = (at as { code?: unknown }).code
    if (code === undefined && typeof found === 'string' && POSTGRES_CODE.test(found)) code = found
    const named = (at as { constraint?: unknown }).constraint
    if (constraint === undefined && typeof named === 'string' && IDENTIFIER.test(named)) constraint = named
    const text = (at as { query?: unknown }).query
    if (query === undefined && typeof text === 'string') query = text.slice(0, 2000)
  }
  if (code === undefined) {
    const where = error && typeof error === 'object' ? whereInSrc(error) : undefined
    return `Action failed: ${name}${where ? ` at ${where}` : ''}`
  }
  return `Action failed: ${name} (Postgres ${code}${constraint ? `, constraint ${constraint}` : ''})${query ? ` query: ${query}` : ''}`
}
