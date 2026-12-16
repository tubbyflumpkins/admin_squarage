import { buildTaskTitle, planBuildTasks, type BuildItem } from './buildTasks'

const line = (over: Partial<BuildItem> = {}): BuildItem => ({
  id: 'i1', title: 'Chuck, Green', quantity: 1, fromStock: false, state: 'to_build', taskId: null, taskOpen: null, ...over,
})
const DUE = '2027-01-04'
const paid = (items: BuildItem[]) => planBuildTasks({ paid: true, cancelled: false, dueDay: DUE, items })

test('a build task is titled Build and the line; more than one says how many', () => {
  expect(buildTaskTitle({ title: 'Chuck, Green', quantity: 1 })).toBe('Build Chuck, Green')
  expect(buildTaskTitle({ title: 'Mateo chair', quantity: 4 })).toBe('Build 4 × Mateo chair')
})

test.each([
  ['not paid', { paid: false, cancelled: false, dueDay: null }],
  ['cancelled, paid or not', { paid: true, cancelled: true, dueDay: DUE }],
  ['cancelled and not paid', { paid: false, cancelled: true, dueDay: null }],
])('%s: nothing is created, and every open linked task is removed', (_, order) => {
  const items = [
    line({ id: 'i1' }),
    line({ id: 'i2', taskId: 't2', taskOpen: true }),
    line({ id: 'i3', taskId: 't3', taskOpen: false, state: 'ready' }),
    line({ id: 'i4', fromStock: true, taskId: 't4', taskOpen: true }),
  ]
  expect(planBuildTasks({ ...order, items })).toEqual({ create: [], remove: ['t2', 't4'] })
})

test.each(['to_build', 'building'] as const)('paid: a %s line to make, with no task, gets one, titled for it and due on the order', (state) => {
  expect(paid([line({ state }), line({ id: 'i2', title: 'Mateo chair', quantity: 4, state })])).toEqual({
    create: [
      { itemId: 'i1', title: 'Build Chuck, Green', dueDay: DUE },
      { itemId: 'i2', title: 'Build 4 × Mateo chair', dueDay: DUE },
    ],
    remove: [],
  })
})

test('paid: a line from stock gets no task, and its open one is removed', () => {
  expect(paid([line({ fromStock: true, state: 'ready' }), line({ id: 'i2', fromStock: true, state: 'ready', taskId: 't2', taskOpen: true })])).toEqual({
    create: [],
    remove: ['t2'],
  })
})

test('paid: a line that has a task, open or finished, gets no second one', () => {
  expect(paid([line({ taskId: 't1', taskOpen: true }), line({ id: 'i2', taskId: 't2', taskOpen: false, state: 'ready' })])).toEqual({ create: [], remove: [] })
})

test.each(['ready', 'delivered'] as const)('paid: a %s line with no task gets none', (state) => {
  expect(paid([line({ state })])).toEqual({ create: [], remove: [] })
})

test('a finished task is never removed: not from a line from stock, not from an order unpaid or cancelled', () => {
  const items = [line({ fromStock: true, state: 'ready', taskId: 't1', taskOpen: false })]
  expect(paid(items).remove).toEqual([])
  expect(planBuildTasks({ paid: false, cancelled: false, dueDay: null, items }).remove).toEqual([])
  expect(planBuildTasks({ paid: true, cancelled: true, dueDay: DUE, items }).remove).toEqual([])
})

test('paid with no due day (the database allows neither or both) creates nothing', () => {
  expect(planBuildTasks({ paid: true, cancelled: false, dueDay: null, items: [line()] })).toEqual({ create: [], remove: [] })
})
