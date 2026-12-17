import type { Page } from '@playwright/test'
import { answerOf } from '../../scripts/e2eAnswer'
import { callAction } from './orders'

/**
 * callAction, handing back the action's own answer and nothing else: `{"ok":…,"message":…,"fields":…}` as text,
 * so `toContain('"ok":true')` and `toContain('This order is cancelled.')` read as before. With `{ data: true }`
 * the answer's `data` too: only where it holds nothing but the test's own values.
 *
 * Use this, never callAction's whole text, in anything `expect` is given: the whole text carries the page the
 * action was posted to, with the tests' database's real rows, and a failed assertion prints what it was given
 * (scripts/e2eAnswer.ts).
 */
export async function actionAnswer(page: Page, baseURL: string | undefined, at: string, file: string, name: string, input: unknown, keep: { data?: boolean } = {}): Promise<string> {
  return answerOf(await callAction(page, baseURL, at, file, name, input), keep)
}
