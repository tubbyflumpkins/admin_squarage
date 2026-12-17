import { PERSON_TASKS } from '@/payments/payment'
import type { OrderItem } from './order'

// The order page shows no to-do list. Its lines' build tasks are the step row's and the Schedule's; any other
// open to-do in the order's project is said in one line at the top, so it is never out of sight.

/**
 * The open to-dos of an order's project that are not a line's build task, by title, and whether one of them is
 * Stripe's (a payment to refund, a bank payment that failed, a dispute: the tasks the webhook adds for a person).
 */
export function otherToDos(items: readonly Pick<OrderItem, 'taskId'>[], open: readonly { id: string; title: string }[]): { titles: string[]; stripe: boolean } {
  const build = new Set(items.map((item) => item.taskId))
  const titles = open.filter((task) => !build.has(task.id)).map((task) => task.title)
  return { titles, stripe: titles.some((title) => Object.values(PERSON_TASKS).some((start) => title.startsWith(start))) }
}
