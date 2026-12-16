import 'server-only'
import { revalidatePath } from 'next/cache'

/**
 * After a write: every page of the office is read afresh on its next visit, and the page the action was called
 * from comes back with the new data. One call for every action, so no action has to know which pages show
 * what it changed (a task shows on Home, its project's page, the calendar).
 */
export function revalidateOffice(): void {
  revalidatePath('/', 'layout')
}
