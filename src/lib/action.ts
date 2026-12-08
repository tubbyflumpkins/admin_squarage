import 'server-only'
import { unstable_rethrow } from 'next/navigation'
import { ZodError } from 'zod'
import { AccessError } from '@/auth/access'
import { fail, type ActionResult } from './result'

/**
 * An action's catch: what the person is told, never the error itself. Next's own control flow (`redirect()`,
 * `notFound()`) is thrown on first, so it is never swallowed. A refusal says so; a ZodError marks each field
 * (by the first segment of its path, the first message for it), and a root-level issue (an object refine)
 * becomes the message; anything else is logged here. `catch (error) { return failureOf(error) }`
 */
export function failureOf(error: unknown): ActionResult<never> {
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
  return fail('That did not save. Try again.')
}

const POSTGRES_CODE = /^[0-9A-Z]{5}$/

/**
 * What the server log says about a failed action: the error's name, the Postgres code (on it or a cause) and
 * the SQL text when the error carries it (drizzle's DrizzleQueryError has `query`). Never its message, its
 * `params` or a cause's message: those hold what was typed (a private note, a task title, customer data).
 */
export function failureLine(error: unknown): string {
  const named = error && typeof error === 'object' ? (error as { name?: unknown }).name : undefined
  const name = typeof named === 'string' && /^\w{1,60}$/.test(named) ? named : typeof error
  let code: string | undefined
  let query: string | undefined
  for (let at: unknown = error, depth = 0; at && typeof at === 'object' && depth < 4; at = (at as { cause?: unknown }).cause, depth++) {
    const found = (at as { code?: unknown }).code
    if (code === undefined && typeof found === 'string' && POSTGRES_CODE.test(found)) code = found
    const text = (at as { query?: unknown }).query
    if (query === undefined && typeof text === 'string') query = text.slice(0, 2000)
  }
  return `Action failed: ${name}${code ? ` (Postgres ${code})` : ''}${query ? ` query: ${query}` : ''}`
}
