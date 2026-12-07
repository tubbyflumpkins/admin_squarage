import 'server-only'
import { ZodError } from 'zod'
import { AccessError } from '@/auth/access'
import { fail, type ActionResult } from './result'

/**
 * An action's catch: what the person is told, never the error itself. A refusal says so; a ZodError marks
 * each field (by the first segment of its path, the first message for it); anything else is logged here.
 * `catch (error) { return failureOf(error) }`
 */
export function failureOf(error: unknown): ActionResult<never> {
  if (error instanceof AccessError) return fail(error.status === 401 ? 'You are signed out. Sign in again.' : 'You cannot do that.')
  if (error instanceof ZodError) {
    const fields: Record<string, string> = {}
    for (const issue of error.issues) {
      const key = issue.path[0]
      if (key === undefined) continue
      fields[String(key)] ??= issue.message
    }
    return fail('Check the marked fields.', fields)
  }
  console.error(error)
  return fail('That did not save. Try again.')
}
