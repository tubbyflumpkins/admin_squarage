import type { Day } from '@/kit/days'
import type { ItemState } from './order'

// Pure and client-safe. A build task is an ordinary to-do in the order's project that one line points at
// (order_items.task_id). This file is the whole rule for which lines have one. The database is held to it by
// the reconcile every order write ends with (reconcileBuildTasks in statements.ts, the same rule in SQL); the
// browser spec runs every case through both on a real database and compares.

/** A line as the plan reads it. `taskOpen` is null when the line has no task. */
export type BuildItem = {
  id: string
  title: string
  quantity: number
  fromStock: boolean
  state: ItemState
  taskId: string | null
  taskOpen: boolean | null
}

/** "Build Chuck, Green"; more than one says how many: "Build 4 × Mateo chair". */
export function buildTaskTitle(item: { title: string; quantity: number }): string {
  return item.quantity === 1 ? `Build ${item.title}` : `Build ${item.quantity} × ${item.title}`
}

/**
 * What an order's build tasks need to become what they should be: the tasks to make and the tasks (by id) to
 * remove. Only a paid order that is not cancelled has build tasks: a line that has to be made (not from stock,
 * still to build or building) and has no task gets one, due on the order's due day. A line from stock keeps no
 * open task, and an order unpaid or cancelled keeps none at all. A finished task is never removed, and a line
 * that has a task, open or finished, never gets a second.
 */
export function planBuildTasks(order: {
  paid: boolean
  cancelled: boolean
  dueDay: Day | null
  items: readonly BuildItem[]
}): { create: { itemId: string; title: string; dueDay: Day }[]; remove: string[] } {
  const live = order.paid && !order.cancelled
  const create: { itemId: string; title: string; dueDay: Day }[] = []
  const remove: string[] = []
  for (const item of order.items) {
    if (item.taskId !== null) {
      if (item.taskOpen === true && (!live || item.fromStock)) remove.push(item.taskId)
      continue
    }
    const toMake = !item.fromStock && (item.state === 'to_build' || item.state === 'building')
    if (live && toMake && order.dueDay !== null) create.push({ itemId: item.id, title: buildTaskTitle(item), dueDay: order.dueDay })
  }
  return { create, remove }
}
