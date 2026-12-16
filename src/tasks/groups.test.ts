import { groupTasks, type TaskRow } from './groups'

function task(title: string, dueDay: string | null): TaskRow {
  return {
    id: title,
    title,
    ownerId: null,
    ownerName: null,
    dueDay,
    notes: '',
    projectId: null,
    projectName: null,
    orderId: null,
    buildItemId: null,
    repeat: null,
    completedAt: null,
  }
}

// 2026-12-09 is a Wednesday; its week ends on Sunday 2026-12-13
const today = '2026-12-09'

test('each task lands in its group: Overdue, Today, This week, Later, No date', () => {
  const groups = groupTasks(
    [task('none', null), task('later', '2026-12-14'), task('week', '2026-12-13'), task('today', '2026-12-09'), task('overdue', '2026-12-08')],
    today,
  )
  expect(groups.map((g) => [g.key, g.label, g.rows.map((r) => r.title)])).toEqual([
    ['overdue', 'Overdue', ['overdue']],
    ['today', 'Today', ['today']],
    ['week', 'This week', ['week']],
    ['later', 'Later', ['later']],
    ['none', 'No date', ['none']],
  ])
})

test('only Overdue is marked danger', () => {
  const groups = groupTasks([], today)
  expect(groups.filter((g) => g.tone === 'danger').map((g) => g.key)).toEqual(['overdue'])
})

test('empty groups are returned empty', () => {
  const groups = groupTasks([task('today', today)], today)
  expect(groups.map((g) => [g.key, g.rows.length])).toEqual([
    ['overdue', 0],
    ['today', 1],
    ['week', 0],
    ['later', 0],
    ['none', 0],
  ])
})

test('inside a group, by due day, then title', () => {
  const groups = groupTasks(
    [task('b', '2026-12-12'), task('a', '2026-12-12'), task('c', '2026-12-10'), task('z', null), task('y', null)],
    today,
  )
  expect(groups.find((g) => g.key === 'week')!.rows.map((r) => r.title)).toEqual(['c', 'a', 'b'])
  expect(groups.find((g) => g.key === 'none')!.rows.map((r) => r.title)).toEqual(['y', 'z'])
})

test('on a Sunday nothing is this week: the next day is Later', () => {
  const groups = groupTasks([task('monday', '2026-12-14')], '2026-12-13')
  expect(groups.find((g) => g.key === 'later')!.rows).toHaveLength(1)
})
