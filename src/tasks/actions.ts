'use server'

import { and, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { requireSectionForAction } from '@/auth/access'
import { db } from '@/db'
import { orderItems, orders, projects, tasks, users } from '@/db/schema'
import { isDay } from '@/kit/days'
import { failureOf } from '@/lib/action'
import { NOT_ALLOWED, mayWriteInProject } from '@/orders/projectAccess'
import { buildTaskProblem } from '@/orders/rules'
import { buildTitleOf, lockOrderOfTask, stepFollowsLinesOfTask } from '@/orders/statements'
import { fail, ok, type ActionResult } from '@/lib/result'
import { revalidateOffice } from '@/lib/revalidate'
import { TASK_NOTES_MAX, TASK_TITLE_MAX } from './limits'
import { REPEATS, anchorAfterSave, anchorDayOf, nextDueDay } from './repeat'

const id = z.string().min(1).max(255)
const title = z.string().trim().min(1, 'Write a title.').max(TASK_TITLE_MAX, `Keep the title under ${TASK_TITLE_MAX} characters.`)
const referenceId = z.string().min(1).max(255).nullable()
const dueDay = z.string().refine(isDay, 'Pick a real day.').nullable()

const notes = z.string().max(TASK_NOTES_MAX, `Keep the notes under ${TASK_NOTES_MAX.toLocaleString('en-US')} characters.`)

const addSchema = z
  .object({
    title,
    ownerId: referenceId.optional(),
    dueDay: dueDay.optional(),
    projectId: referenceId.optional(),
    notes: notes.optional(),
    repeat: z.enum(REPEATS).nullable().optional(),
  })
  .superRefine((task, ctx) => {
    if (task.repeat != null && task.dueDay == null) ctx.addIssue({ code: 'custom', path: ['dueDay'], message: 'A repeat needs a due day.' })
  })

const updateSchema = z
  .object({
    id,
    title,
    ownerId: referenceId,
    dueDay,
    notes,
    projectId: referenceId,
    repeat: z.enum(REPEATS).nullable(),
  })
  .superRefine((task, ctx) => {
    if (task.repeat !== null && task.dueDay === null) ctx.addIssue({ code: 'custom', path: ['dueDay'], message: 'A repeat needs a due day.' })
  })

const byId = z.object({ id })

/** What the task side says when asked to delete the task an order line points at. */
const BUILD_TASK = "This is an order's build task. Mark the item From stock on the order."

function database() {
  if (!db) throw new Error('No database: the task cannot be saved.')
  return db
}

/** An owner must be a real user and a project a real project: the field to mark when one is not, or null. */
async function unknownReference(ownerId: string | null | undefined, projectId: string | null | undefined) {
  const store = database()
  if (ownerId) {
    const [owner] = await store.select({ id: users.id }).from(users).where(eq(users.id, ownerId)).limit(1)
    if (!owner) return fail('Check the marked fields.', { ownerId: 'Pick someone from the list.' })
  }
  if (projectId) {
    const [project] = await store.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).limit(1)
    if (!project) return fail('Check the marked fields.', { projectId: 'Pick a project from the list.' })
  }
  return null
}

/**
 * A new task from the Add task dialog: a title, and whatever else was set there (owner, due day, project,
 * notes, a repeat). A repeat needs a due day and aims at that day of the month, as a save does.
 */
export async function addTask(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const user = await requireSectionForAction('home')
    const data = addSchema.parse(input)
    const refused = await unknownReference(data.ownerId, data.projectId)
    if (refused) return refused
    // An order's project takes tasks only from a role that can see orders
    if (!(await mayWriteInProject(data.projectId, user.role))) return fail(NOT_ALLOWED)
    const newId = crypto.randomUUID()
    await database()
      .insert(tasks)
      .values({
        id: newId,
        title: data.title,
        ownerId: data.ownerId ?? null,
        dueDay: data.dueDay ?? null,
        projectId: data.projectId ?? null,
        notes: data.notes ?? '',
        repeat: data.repeat ?? null,
        repeatAnchorDay: data.repeat != null && data.dueDay != null ? anchorDayOf(data.dueDay) : null,
      })
    revalidateOffice()
    return ok({ id: newId })
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Everything a task has. A repeat needs a due day, and aims each next one at that day of the month. An order's
 * build task (an order line points at it) keeps its project and stays without a repeat, whatever is sent: the
 * order owns those. A task never becomes a build task after it is made, so reading that first holds.
 */
export async function updateTask(input: unknown): Promise<ActionResult> {
  try {
    const user = await requireSectionForAction('home')
    const data = updateSchema.parse(input)
    const store = database()
    const [before] = await store
      .select({ projectId: tasks.projectId, dueDay: tasks.dueDay, repeat: tasks.repeat, repeatAnchorDay: tasks.repeatAnchorDay, buildItemId: orderItems.id })
      .from(tasks)
      .leftJoin(orderItems, eq(orderItems.taskId, tasks.id))
      .where(eq(tasks.id, data.id))
      .limit(1)
    const build = before !== undefined && before.buildItemId != null
    const next = build ? { ...data, projectId: before.projectId, repeat: before.repeat } : data
    const refused = await unknownReference(next.ownerId, build ? null : next.projectId)
    if (refused) return refused
    // A task in an order's project, or one moved into it, is changed only by a role that can see orders (a
    // creator may tick it off, nothing more)
    if (!(await mayWriteInProject(before?.projectId, user.role))) return fail(NOT_ALLOWED)
    if (next.projectId !== before?.projectId && !(await mayWriteInProject(next.projectId, user.role))) return fail(NOT_ALLOWED)
    const [saved] = await store
      .update(tasks)
      .set({
        title: next.title,
        ownerId: next.ownerId,
        dueDay: next.dueDay,
        notes: next.notes,
        projectId: next.projectId,
        repeat: next.repeat,
        repeatAnchorDay: anchorAfterSave(before, next),
        updatedAt: sql`now()`,
      })
      .where(eq(tasks.id, data.id))
      .returning({ id: tasks.id })
    if (!saved) return fail('That task is gone.')
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Checks a task off. Already done, it does nothing. A repeating task with a due day makes the next one in
 * the same statement (the Neon HTTP driver has no interactive transactions, and one statement is atomic):
 * the update takes the row only while it is still open and still as it was read, and the insert copies from
 * the row the update returned, so two racing completions make one successor, and a completion never lands
 * without it. A completion that finds the row changed under it reads it again. No copy is made while an
 * open one this task made already exists (it was kept, edited, when the task was reopened), so completing
 * it again never leaves two.
 *
 * An order's build task (a line points at it) takes its line with it, in the same statement: a line still to
 * build or being built becomes ready (stateAfterTask in the orders' rules, in SQL: change both together). The
 * statement runs in one transaction behind the order's lock (lockOrderOfTask), taken first as every order
 * write takes it, so it never lands between two statements of one. A build task of an order not paid or
 * cancelled is not ticked: said from the read, and held in the write's own WHERE. A task no line points at
 * finds no order to lock and is completed exactly as before.
 */
export async function completeTask(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('home')
    const { id: taskId } = byId.parse(input)
    const store = database()
    for (let attempt = 0; attempt < 3; attempt++) {
      const [task] = await store
        .select({
          dueDay: tasks.dueDay,
          repeat: tasks.repeat,
          repeatAnchorDay: tasks.repeatAnchorDay,
          completedAt: tasks.completedAt,
          projectId: tasks.projectId,
          buildItemId: orderItems.id,
          fromStock: orderItems.fromStock,
          orderPaidDay: orders.paidDay,
          orderCancelledAt: orders.cancelledAt,
        })
        .from(tasks)
        .leftJoin(orderItems, eq(orderItems.taskId, tasks.id))
        .leftJoin(orders, eq(orders.id, orderItems.orderId))
        .where(eq(tasks.id, taskId))
        .limit(1)
      if (!task) return fail('That task is gone.')
      // Done already (by someone else, a moment ago, perhaps): the pages are refreshed so they show it
      if (task.completedAt) {
        revalidateOffice()
        return ok()
      }
      if (task.buildItemId != null) {
        const problem = buildTaskProblem(
          { paid: task.orderPaidDay != null, cancelled: task.orderCancelledAt != null, fromStock: task.fromStock === true },
          'completed',
        )
        if (problem) return fail(problem)
      }
      const repeats = task.repeat !== null && task.dueDay !== null
      const anchor = task.repeatAnchorDay ?? (task.dueDay ? anchorDayOf(task.dueDay) : null)
      const next = repeats ? nextDueDay(task.dueDay!, task.repeat!, anchor!) : null
      const complete = sql`
        with done as (
          update tasks set completed_at = now(), updated_at = now()
          where id = ${taskId} and completed_at is null
            and due_day is not distinct from ${task.dueDay}::date
            and repeat is not distinct from ${task.repeat}::varchar
            and repeat_anchor_day is not distinct from ${task.repeatAnchorDay}::smallint
            and not exists (
              select 1 from order_items line join orders o on o.id = line.order_id
              where line.task_id = tasks.id and (o.paid_day is null or o.cancelled_at is not null)
            )
          returning id, title, owner_id, notes, project_id, repeat
        ), next as (
          insert into tasks (id, title, owner_id, due_day, notes, project_id, repeat, repeat_anchor_day, repeat_of_id)
          select ${crypto.randomUUID()}, title, owner_id, ${next}::date, notes, project_id, repeat, ${anchor}::smallint, id
          from done where ${next}::date is not null
            and not exists (select 1 from tasks open_copy where open_copy.repeat_of_id = done.id and open_copy.completed_at is null)
          returning id
        ), moved as (
          update order_items it set state = 'ready', updated_at = now()
          from done
          where it.task_id = done.id and it.state in ('to_build', 'building')
          returning it.id
        )
        select done.project_id, (select id from next) as next_id from done
      `
      // One transaction: the order locked when a line points at the task (no row, and no lock, otherwise), then the write
      // Last, the order's step follows its lines (the last build task ticked makes it built)
      const [, result] = (await store.batch([store.execute(lockOrderOfTask(taskId)), store.execute(complete), store.execute(stepFollowsLinesOfTask(taskId))])) as { rows: Record<string, unknown>[] }[]
      const [completed] = result.rows
      if (completed) {
        revalidateOffice()
        return ok()
      }
    }
    return fail('That did not save. Try again.')
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Un-checks a task. The successor its completion made is deleted in the same statement, if it is still open
 * and nobody has edited it (`updated_at = created_at`); otherwise it stays.
 *
 * An order's build task takes its line with it, in the same statement: whatever state the line was in, it is
 * being built again (stateAfterTask in the orders' rules, in SQL: change both together). As a tick does, it
 * runs in one transaction behind the order's lock. The reopened build task takes its line's title and its
 * order's due day as they are now (both can change while it is finished, and a finished task keeps its own),
 * as a line save and a due day change do to an open one. A task no line points at keeps its title and day. A
 * finished build task stays finished when its order is cancelled or not paid, or its line is from stock: there
 * it would be an open build task the order's rule (planBuildTasks) says must not exist. That check is in the
 * write's own WHERE, on the rows as they are behind the lock, and the same statement hands back what it found,
 * so the refusal is worded from what the write saw, never from a read taken before it. Nothing is read first: a
 * task no line points at costs no extra query.
 */
export async function reopenTask(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('home')
    const { id: taskId } = byId.parse(input)
    const store = database()
    const reopen = sql`
      with build as (
        select it.from_stock, o.paid_day is not null as paid, o.cancelled_at is not null as cancelled,
          ${buildTitleOf('it')} as title, o.due_day
        from order_items it join orders o on o.id = it.order_id
        where it.task_id = ${taskId}
      ), reopened as (
        update tasks set completed_at = null,
          title = coalesce((select title from build), tasks.title),
          due_day = coalesce((select due_day from build), tasks.due_day),
          updated_at = now()
        where id = ${taskId} and completed_at is not null
          and not exists (select 1 from build where build.from_stock or not build.paid or build.cancelled)
        returning id, project_id
      ), dropped as (
        delete from tasks where repeat_of_id in (select id from reopened) and completed_at is null and updated_at = created_at
        returning id
      ), moved as (
        update order_items it set state = 'building', updated_at = now()
        from reopened
        where it.task_id = reopened.id and it.state <> 'building'
        returning it.id
      )
      select (select count(*)::int from reopened) as reopened,
        (select t.completed_at is not null from tasks t where t.id = ${taskId}) as finished,
        build.from_stock, build.paid, build.cancelled
      from (select 1) one left join build on true
    `
    // One transaction: the order locked when a line points at the task (no row, and no lock, otherwise), then the write
    // Last, the order's step follows its lines (a built order with a task reopened is in production again)
    const [, result] = (await store.batch([store.execute(lockOrderOfTask(taskId)), store.execute(reopen), store.execute(stepFollowsLinesOfTask(taskId))])) as { rows: Record<string, unknown>[] }[]
    revalidateOffice()
    const [answer] = result.rows
    // A finished build task the write left finished: it says why. (`paid` is null for a task no line points at.)
    if (answer && Number(answer.reopened) === 0 && answer.finished === true && answer.paid != null) {
      const problem = buildTaskProblem({ paid: answer.paid === true, cancelled: answer.cancelled === true, fromStock: answer.from_stock === true }, 'reopened')
      if (problem) return fail(problem)
    }
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Deletes a task for good. One in an order's project only by a role that can see orders; and never an order's
 * build task (the task a line points at), open or finished: that goes from the order, by marking the item From
 * stock. The delete carries that check itself.
 */
export async function deleteTask(input: unknown): Promise<ActionResult> {
  try {
    const user = await requireSectionForAction('home')
    const { id: taskId } = byId.parse(input)
    const store = database()
    const [task] = await store
      .select({ projectId: tasks.projectId, buildItemId: orderItems.id })
      .from(tasks)
      .leftJoin(orderItems, eq(orderItems.taskId, tasks.id))
      .where(eq(tasks.id, taskId))
      .limit(1)
    if (!(await mayWriteInProject(task?.projectId, user.role))) return fail(NOT_ALLOWED)
    if (task !== undefined && task.buildItemId != null) return fail(BUILD_TASK)
    await store.delete(tasks).where(and(eq(tasks.id, taskId), sql`not exists (select 1 from order_items line where line.task_id = tasks.id)`))
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}
