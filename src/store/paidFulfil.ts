import { randomUUID } from 'node:crypto'
import { dayOfInstant, todayInStudio, type Day } from '@/kit/days'
import { dueDayFor } from '@/orders/rules'
import { recordOnly, type EventBatch, type EventRow } from '@/payments/statements'
import type { StripeEvent } from '@/payments/stripe'
import type { Outcome } from '@/payments/payment'
import type { CheckoutRow } from './checkoutRowParse'
import { linkCustomerName, linkUnchanged, type LinkRow } from './link'
import { checkoutEffectOf, checkPaid, codeLeftOnTitle, orderRecordOf } from './paidCheckout'
import { checkoutExpiredBatch, paidCheckoutBatch, unknownCheckoutBatch, unreadablePaymentBatch, unusableCheckoutBatch } from './paidStatements'

// What the webhook does with an event that names a website checkout (`metadata.checkout_id`). The pure parts are
// paidCheckout.ts (what the event says, the checks, the order's fields), the SQL is paidStatements.ts; this is
// the glue: read the row, work the checks out from it, and send the batch, reading the row again when the batch's
// guard says it changed in between. No database and no server-only import here, so a browser spec can drive it
// against the tests' database with its own reader and sender (paidWebhook.ts binds the real ones).

/** A checkout's row as the webhook reads it, with the project it minted; or why there is none. */
export type CheckoutRead = { row: CheckoutRow; projectId: string | null } | 'none' | 'unreadable'
export type CheckoutReader = (checkoutId: string) => Promise<CheckoutRead>

/** How many times a paid session is checked again against a row that changed under it. */
const ATTEMPTS = 3

/** What the webhook needs of a link's world: the link as it is now, the sessions of its other checkouts, and a way to expire one. */
export type LinkWebhook = {
  /** The rows of the link with this token (labs' table, read only). Throws when the database cannot be asked. */
  rows: (token: string) => Promise<LinkRow[]>
  /** The Stripe sessions of the link's open checkouts other than `exceptId`, read before the batch ends those checkouts. */
  openSessions: (token: string, exceptId: string) => Promise<string[]>
  /**
   * The same question asked AFTER the batch, when those checkouts are ended: the sessions of the link's checkouts other
   * than `exceptId` (the one paid) that the payment's batch ended, or that are open still (leftOfLinkStatement). It
   * finds a checkout whose session was stored between the first read and the batch (ended by the batch, in nobody's
   * list), and, for an event recorded already, the ones its first delivery ended. Throws when the database cannot be
   * asked. Left out (a stand-in): only what was read before the batch is expired.
   */
  leftSessions?: (token: string, exceptId: string) => Promise<string[]>
  /**
   * Expires one session. Throws when Stripe cannot be asked. Also what ends a row's OWN current session when the
   * payment came through an older one (a cart's too: the session is Stripe's, whatever made it).
   */
  expireSession: (sessionId: string) => Promise<void>
}

/**
 * The welcome codes' world for a paid cart. A code admin made carries no limit on its uses at Stripe (Stripe counts
 * a use when Pay is pressed, paid or not: a declined card would use the code up), so admin switches its own code off
 * once an order paid with it is recorded. A code the owner made in the Dashboard is never touched.
 */
export type CodeWebhook = {
  /**
   * The subscriber's row that holds this promotion code id (admin made the code), as its code's text, or null when
   * no row holds it (a code made in Stripe's Dashboard). Throws when the table cannot be read.
   */
  ownCode: (promotionCodeId: string) => Promise<{ code: string | null } | null>
  /** Switches the code off at Stripe. Throws when it was not switched off. */
  switchOff: (promotionCodeId: string) => Promise<void>
  /** Leaves the owner a task (in no project, once while one of that title is open). Throws when it could not be written. */
  raiseTask: (title: string, at: { ownerId: string | null; today: Day }) => Promise<void>
  /** Waits before the second try (a real wait when left out). */
  pause?: (ms: number) => Promise<void>
}

export type CheckoutWebhookDeps = {
  buildOwnerId: () => Promise<string | null>
  leadTimeDays: () => Promise<number>
  now: () => Date
  readCheckout: CheckoutReader
  /**
   * The number of the order with this id, or null when there is none: asked only for a paid event recorded already,
   * so the route can send its confirmation if that is still waiting. Throws when the database cannot be asked.
   * Left out: no such event sends a confirmation.
   */
  orderNumber?: (orderId: string) => Promise<number | null>
  /** A link's world; needed when a paid checkout is a link's. A cart's payment never reads it, and uses only its `expireSession`, for the row's own session when that is not the one paid. */
  links?: LinkWebhook
  /** The welcome codes; needed only when a paid cart's session names a promotion code (without it no code is switched off). */
  codes?: CodeWebhook
  /** Hands work to run after the webhook's answer has gone (the route schedules it with `after`); when absent it is run before the answer. */
  defer?: (work: () => Promise<void>) => void
  /**
   * One line of the log, never holding a customer field or a token, and no whole id but one: a promotion code that
   * could not be switched off is named by its whole id (`promo_…`), which is what Stripe's Dashboard finds it by
   * and says nothing of a customer (console.error when left out).
   */
  log?: (line: string) => void
  /** Whether a failed write is the guard's (the row changed since it was read): the code `22P02`. */
  isChanged: (error: unknown) => boolean
}

/** What an event came to. `number`: the order's, for a payment that made one, and for a paid event recorded already whose checkout has one. */
type Ran = { handled: Outcome | 'duplicate'; number: number | null }

/**
 * A session event naming `checkoutId`. Paid: the order, checked against the row, in one batch (paidCheckoutBatch).
 * Money that arrived is never dropped and never left without a record the owner sees:
 * - a checkout that does not exist: recorded `no_checkout`, with a task;
 * - a row that cannot be used (unreadable, no order id, no lines, or a link's with no token or option):
 *   recorded `unreadable_checkout`, with a task;
 * - a session whose core cannot be read: recorded `unreadable`, with a task.
 * All three answer 200: a retry would find the same thing. Only what a retry can fix (the database or the batch
 * failing) throws. Expired: the row ends if it is the current session's and its time is up. Unpaid or async-failed
 * (a website cart excludes bank debit): recorded `ignored`, nothing else.
 *
 * After the batch, the work that follows a payment (never part of it, and never able to fail the event): the
 * confirmation's send (the route's, from the order's number), the sessions that must not stay payable expired
 * (expireLeft), a cart's own discount code switched off (endOwnCode). Each is safe to do twice, so a paid event
 * recorded ALREADY does all three again: its first delivery may have committed and lost its answer, or died before
 * its after-work ran, and Stripe's second delivery is then the only thing that will ever do them.
 */
export async function fulfilCheckoutEvent(event: StripeEvent, checkoutId: string, deps: CheckoutWebhookDeps, run: (batch: EventBatch) => Promise<Ran>, record: EventRow): Promise<Ran> {
  const effect = checkoutEffectOf(event)
  if (effect.kind === 'ignored' || effect.kind === 'not_paid') return run(recordOnly(record, 'ignored'))
  if (effect.kind === 'expired') return run(checkoutExpiredBatch(record, { checkoutId, sessionId: effect.sessionId }))

  const [ownerId, leadDays] = await Promise.all([deps.buildOwnerId(), deps.leadTimeDays()])
  const paidDay = dayOfInstant(new Date(event.created * 1000))
  const at = { created: event.created, paidDay, dueDay: dueDayFor(paidDay, leadDays), ownerId, today: todayInStudio(deps.now()) }
  if (effect.kind === 'unreadable_paid') return run(unreadablePaymentBatch(record, checkoutId, effect.reference, at))

  const { facts } = effect
  // The discount code's text, read once BEFORE the batch and never inside it: a paid event must not fail, or wait, on
  // the subscribers' table. `unread`: the read failed, so the order keeps the promotion code's id and whose code it is
  // is asked again after the answer. null: no promotion code, or one no subscriber holds.
  let own: { code: string | null } | 'unread' | null = null
  if (facts.promotionCodeId !== null && deps.codes) {
    try {
      own = await deps.codes.ownCode(facts.promotionCodeId)
    } catch {
      own = 'unread'
    }
  }
  const codeText = own === null || own === 'unread' ? null : own.code
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const found = await deps.readCheckout(checkoutId)
    let batch: EventBatch
    let others: string[] = []
    // Whether the payment is a CART's: the row says so, and where no row can be read the session does (only a cart's
    // session is made to take codes). A link takes no code: one paid with a discount raises its task, and its code is left alone
    let cart: boolean
    if (found === 'none') {
      batch = unknownCheckoutBatch(record, checkoutId, facts.paymentIntentId, at)
      cart = facts.takesCodes
    } else if (found === 'unreadable' || found.row.orderId === null || found.row.lines.length === 0 || (found.row.kind === 'link' && (found.row.shareToken === null || found.row.shareOption === null))) {
      batch = unusableCheckoutBatch(record, checkoutId, facts.paymentIntentId, at)
      cart = found === 'unreadable' ? facts.takesCodes : found.row.kind === 'cart'
    } else {
      const { row } = found
      cart = row.kind === 'cart'
      // A link's checkout: the link as it is NOW against what it was when the checkout was made, and the sessions to end after
      let linkChanged = false
      let linkName = ''
      if (row.kind === 'link') {
        const links = deps.links
        if (!links) throw new Error('A link\'s payment needs the link reader.')
        const rows = await links.rows(row.shareToken!)
        linkChanged = !linkUnchanged(rows, row.shareOption!, row.shareFingerprint)
        linkName = linkCustomerName(rows, row.shareOption!)
        others = await links.openSessions(row.shareToken!, row.id)
      }
      const flags = checkPaid(row, facts, linkChanged)
      const ids = { projectId: found.projectId ?? randomUUID(), lineIds: row.lines.map(() => randomUUID()), emailId: randomUUID() }
      batch = paidCheckoutBatch(record, { row, marker: row.marker }, facts, flags, orderRecordOf(row, facts, flags, linkName, codeText), at, ids)
    }
    try {
      const ran = await run(batch)
      const again = ran.handled === 'duplicate'
      const made = ran.handled === 'paid' || ran.handled === 'paid_differs'
      const usable = typeof found === 'object' && found.row.orderId !== null && batchIsPaid(found.row) ? found.row : null
      // Sessions that must not stay payable now, expired after the answer, best effort (a failure is logged and goes no
      // further: the start call's "already paid" refusal is the real gate). For a first payment, and again for an event
      // recorded already. A link: the sessions of its other checkouts, read before the batch (it ended those checkouts)
      // and read AGAIN after it. Any row: its own current session when the payment came through an older one. The
      // row was read behind the batch's guard, and a completed row's session is never written again, so what was
      // read is the session the row holds for good
      if (usable !== null && (made || again)) {
        const own = usable.sessionId !== null && usable.sessionId !== facts.sessionId ? usable.sessionId : null
        const link = usable.kind === 'link' && deps.links?.leftSessions ? { token: usable.shareToken!, exceptId: usable.id } : null
        if (others.length > 0 || own !== null || link !== null) {
          const work = () => expireLeft({ others, own, link, paid: facts.sessionId }, checkoutId, deps)
          if (deps.defer) deps.defer(work)
          else await work()
        }
      }
      // The payment is recorded: the code a cart was paid with is switched off if it is one admin made (or the read could
      // not tell), after the answer, best effort. Whatever the event came to: an order, a second payment of one
      // (paid_twice), a payment with no checkout or no usable row; each used the code. Also for an event recorded
      // already: switching a code off twice is harmless (Stripe answers 200), and the task is written once while one is open
      if (cart && own !== null && facts.promotionCodeId !== null && deps.codes) {
        const promotionCodeId = facts.promotionCodeId
        const work = () => endOwnCode(promotionCodeId, own !== 'unread', { ownerId: at.ownerId, today: at.today }, deps)
        if (deps.defer) deps.defer(work)
        else await work()
      }
      // An event recorded already made no order now, but its first delivery may have: that order's number goes back
      // to the route, which sends its confirmation only if the row is still waiting (the send claims it in one statement)
      if (again && usable !== null && deps.orderNumber) {
        try {
          return { handled: 'duplicate', number: await deps.orderNumber(usable.orderId!) }
        } catch {
          const log = deps.log ?? ((line: string) => console.error(line))
          log(`Stripe checkout …${checkoutId.slice(-6)}: its order could not be read for an event recorded already, so no confirmation is sent from here.`)
        }
      }
      return ran
    } catch (error) {
      if (!deps.isChanged(error)) throw error
    }
  }
  throw new Error('The checkout kept changing while its payment was recorded.')
}

/** A row the paid batch was built for (not the unusable one's): it has lines, and a link's has its token and option. */
const batchIsPaid = (row: CheckoutRow): boolean => row.lines.length > 0 && (row.kind !== 'link' || (row.shareToken !== null && row.shareOption !== null))

/**
 * Expires the sessions a recorded payment must not leave payable: the link's other checkouts' (`others`, read before
 * the batch, and the read after it when `link` is given) and the row's own current session when it is not the one
 * paid (`own`). Each once, the paid session never. Never throws: the read after the batch failing costs one line and
 * what was read before is still expired; a session Stripe will not expire costs one line (the checkout's last six
 * characters and the session's, never more). Together, not one after another; this runs after the webhook's answer
 * when the route handed in `defer`.
 */
async function expireLeft(what: { others: readonly string[]; own: string | null; link: { token: string; exceptId: string } | null; paid: string }, checkoutId: string, deps: CheckoutWebhookDeps): Promise<void> {
  const log = deps.log ?? ((line: string) => console.error(line))
  const links = deps.links
  if (!links) return
  let left: string[] = []
  if (what.link !== null && links.leftSessions) {
    try {
      left = await links.leftSessions(what.link.token, what.link.exceptId)
    } catch {
      log(`Stripe checkout …${checkoutId.slice(-6)}: its link's other sessions could not be read again after the payment`)
    }
  }
  const sessions = [...new Set([...what.others, ...left, ...(what.own === null ? [] : [what.own])])].filter((sessionId) => sessionId !== what.paid)
  await Promise.allSettled(
    sessions.map(async (sessionId) => {
      try {
        await links.expireSession(sessionId)
      } catch {
        log(
          sessionId === what.own
            ? `Stripe checkout …${checkoutId.slice(-6)}: its own session …${sessionId.slice(-6)}, not the one paid, could not be expired`
            : `Stripe checkout …${checkoutId.slice(-6)}: another checkout's session …${sessionId.slice(-6)} of its link could not be expired`,
        )
      }
    }),
  )
}

/** How many times the switch-off is tried: once, and once more after a short wait (a Stripe that failed a moment ago may answer now). */
const CODE_ATTEMPTS = 2
export const CODE_RETRY_PAUSE_MS = 2_000

/**
 * Switches off the promotion code an order was paid with, when a subscriber's row holds its id (admin made it).
 * `known`: the read before the batch said it is admin's own; otherwise that read failed and it is asked here.
 * Tried twice, with a short wait between; then one line, naming the promotion code by its id and nothing else,
 * and a task for the owner that names it the same way (the code has no use limit: it is switched off in Stripe by
 * that id). The task is only for a code known to be admin's own: when whose it is could never be read (a database
 * without migration 0007, say) it may be a code the owner made in the Dashboard, never admin's to end, so one line
 * says it was left and no task is raised. Never throws, the task's write included: the order is recorded, and
 * nothing here can change what Stripe was told. If this work never runs at all (the function ended first), nothing says so.
 */
async function endOwnCode(promotionCodeId: string, known: boolean, at: { ownerId: string | null; today: Day }, deps: CheckoutWebhookDeps): Promise<void> {
  const log = deps.log ?? ((line: string) => console.error(line))
  const pause = deps.codes!.pause ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  let own = known
  for (let attempt = 1; attempt <= CODE_ATTEMPTS; attempt++) {
    try {
      if (attempt > 1) await pause(CODE_RETRY_PAUSE_MS)
      if (!own) {
        if ((await deps.codes!.ownCode(promotionCodeId)) === null) return
        own = true
      }
      await deps.codes!.switchOff(promotionCodeId)
      return
    } catch {
      // once more, then said
    }
  }
  if (!own) {
    log(`Stripe promotion code ${promotionCodeId}: whose code it is could not be read, so it was left as it is.`)
    return
  }
  log(`Stripe promotion code ${promotionCodeId}: could not be switched off after a payment used it.`)
  try {
    await deps.codes!.raiseTask(codeLeftOnTitle(promotionCodeId), at)
  } catch {
    log(`Stripe promotion code ${promotionCodeId}: the task saying so could not be written.`)
  }
}
