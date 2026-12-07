/**
 * What every server action hands back. It never throws to the client and never carries a raw error:
 * `fields` holds a short message per form field, keyed by the field's name.
 */
export type ActionResult<T = undefined> = { ok: true; data: T } | { ok: false; message: string; fields?: Record<string, string> }

export function ok<T = undefined>(data?: T): ActionResult<T> {
  return { ok: true, data: data as T }
}

export function fail(message: string, fields?: Record<string, string>): ActionResult<never> {
  return fields ? { ok: false, message, fields } : { ok: false, message }
}
