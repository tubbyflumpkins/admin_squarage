/**
 * What every server action hands back. It never throws to the client and never carries a raw error:
 * `fields` holds a short message per form field, keyed by the field's name.
 */
export type ActionResult<T = undefined> = { ok: true; data: T } | { ok: false; message: string; fields?: Record<string, string> }

/** A success: `ok()` carries nothing; a result that promises data must be given it. */
export function ok(): ActionResult<undefined>
export function ok<T>(data: T): ActionResult<T>
export function ok<T>(data?: T): ActionResult<T | undefined> {
  return { ok: true, data }
}

export function fail(message: string, fields?: Record<string, string>): ActionResult<never> {
  return fields ? { ok: false, message, fields } : { ok: false, message }
}
