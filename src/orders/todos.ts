import { PERSON_TASKS } from '@/payments/payment'
import { CHECKOUT_FLAGS, taskEnd } from '@/store/paidCheckout'
import type { OrderItem } from './order'

// The order page shows no to-do list. Its lines' build tasks are the step row's and the Schedule's; any other
// open to-do in the order's project is said in one line at the top, so it is never out of sight.

// What a website checkout's payment can raise for a person to check ("Order #12 was paid after its checkout
// expired. ..."): each is about money Stripe took. Not the one that is not about the payment (no email address)
const PAYMENT_FLAG_ENDS = CHECKOUT_FLAGS.filter((flag) => flag !== 'no_email').map(taskEnd)

/** Whether a to-do's title is one Stripe's webhook wrote for a person: a refund, a failed bank payment, a dispute, or a paid checkout to check. */
function isStripes(title: string): boolean {
  if (Object.values(PERSON_TASKS).some((start) => title.startsWith(start))) return true
  return /^Order #\d+/.test(title) && PAYMENT_FLAG_ENDS.some((end) => title.endsWith(end))
}

/**
 * The open to-dos of an order's project that are not a line's build task, by title, and whether one of them is
 * Stripe's (a payment to refund, a bank payment that failed, a dispute, a paid checkout whose amount, delivery,
 * lines or timing must be checked: the tasks the webhook adds for a person).
 */
export function otherToDos(items: readonly Pick<OrderItem, 'taskId'>[], open: readonly { id: string; title: string }[]): { titles: string[]; stripe: boolean } {
  const build = new Set(items.map((item) => item.taskId))
  const titles = open.filter((task) => !build.has(task.id)).map((task) => task.title)
  return { titles, stripe: titles.some(isStripes) }
}
