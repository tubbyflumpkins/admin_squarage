import 'server-only'
import type { SQL } from 'drizzle-orm'
import { db } from '@/db'
import type { ActionResult } from '@/lib/result'
import { revalidateOffice } from '@/lib/revalidate'
import { sendGuarded } from '@/payments/close'
import { sessionGuard } from '@/payments/statements'
import { getBuildOwnerId } from '@/settings/queries'
import { lockOrder, orderWrite } from './statements'

// How an action hands over an order write (statements.ts' orderWrite), shared by the orders' actions and the
// payment link's. Not a 'use server' file: nothing here may become an action of its own.

export type Row = Record<string, unknown>

export function database() {
  if (!db) throw new Error('No database: the order cannot be saved.')
  return db
}

/** The batch, sent as one transaction; each statement's rows. The pages are refreshed whatever its promise does. */
async function send(statements: SQL[]): Promise<{ rows: Row[] }[]> {
  const store = database()
  const [first, ...rest] = statements
  try {
    return (await store.batch([store.execute(first), ...rest.map((statement) => store.execute(statement))])) as { rows: Row[] }[]
  } finally {
    // Whatever the write took, the transaction has committed by the time it answers, and when its answer is
    // lost (the promise rejects) it may have committed all the same
    revalidateOffice()
  }
}

/**
 * One transaction on one order: its row locked, this write, then its build tasks reconciled, owned by whoever
 * build tasks go to now, then `after` (stepFollowsLines, for a write that changes a line). Hands back the
 * write's rows.
 */
export async function writeOrder(orderId: string, write: SQL, after: readonly SQL[] = []): Promise<Row[]> {
  const answers = await send([...orderWrite(orderId, write, await getBuildOwnerId()), ...after])
  return answers[1].rows
}

/**
 * A new order, whole, in one transaction: its rows (newOrderRows, then any lines), and when `write` is given an
 * order write on it after them (the lock, `write`, the reconcile, as writeOrder), then `after` (a check that
 * fails the transaction, such as newOrderPaid). A new order has no Stripe session, so nothing is closed first.
 * Hands back the write's rows ([] with no write).
 */
export async function writeNewOrder(orderId: string, rows: SQL[], write?: SQL, after: readonly SQL[] = []): Promise<Row[]> {
  if (!write) {
    await send(rows)
    return []
  }
  const answers = await send([...rows, ...orderWrite(orderId, write, await getBuildOwnerId()), ...after])
  return answers[rows.length + 1].rows
}

/**
 * writeOrder for a write that closed the order's open session first (closeFirst): the lock, then the guard
 * (the stored session must still be `closed`; it is cleared and the order marked changed), the write, the
 * reconcile, then `after` (stepFollowsLines, for a write that changes a line). Hands back the write's rows, or
 * null when the guard stopped it: nothing was written, and the action answers ORDER_CHANGED.
 */
export async function writeClosedOrder(orderId: string, write: SQL, closed: string | null, after: readonly SQL[] = []): Promise<Row[] | null> {
  const guard = sessionGuard(orderId, closed)
  const statements = [...orderWrite(orderId, write, await getBuildOwnerId(), guard), ...after]
  const answers = await sendGuarded(() => send(statements))
  return answers ? answers[1 + guard.length].rows : null
}

/**
 * Sends statements of an order's own (no reconcile) behind the lock and the guard for `closed`: the lock, the
 * guard, then these. Each of these statements' rows, or null when the guard stopped it.
 */
export async function sendClosedOrder(orderId: string, statements: SQL[], closed: string | null): Promise<Row[][] | null> {
  const guard = sessionGuard(orderId, closed)
  const answers = await sendGuarded(() => send([lockOrder(orderId), ...guard, ...statements]))
  return answers ? answers.slice(1 + guard.length).map((answer) => answer.rows) : null
}

/**
 * Statements of an order's own (no reconcile) behind its lock, for a write that closes no Stripe session: the
 * lock, then these, in one transaction. Each of these statements' rows.
 */
export async function sendOrder(orderId: string, statements: SQL[]): Promise<Row[][]> {
  const answers = await send([lockOrder(orderId), ...statements])
  return answers.slice(1).map((answer) => answer.rows)
}

/**
 * sendOrder for statements that carry a check of their own that may stop the transaction (a division by zero on
 * purpose, as the session's guard: detailsAsRead). Each statement's rows, or null when a check stopped it:
 * nothing was written, and the action answers ORDER_CHANGED.
 */
export async function sendCheckedOrder(orderId: string, statements: SQL[]): Promise<Row[][] | null> {
  const answers = await sendGuarded(() => send([lockOrder(orderId), ...statements]))
  return answers ? answers.slice(1).map((answer) => answer.rows) : null
}

/**
 * An answer worded from the read alone, with nothing written: the page that asked is showing something that is
 * no longer so (a second tab still offering Mark paid on a paid order), so the pages are refreshed before it is
 * told. Hands the answer back.
 */
export function fromRead<Answer extends ActionResult<unknown>>(answer: Answer): Answer {
  revalidateOffice()
  return answer
}
