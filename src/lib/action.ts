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
  console.error(error)
  return fail('That did not save. Try again.')
}
