import { listProjects } from './queries'

// A stand-in database: the projects query (ending in orderBy) answers `projects` in the SQL's order, and the
// repeating events query (awaited after where) answers `events`
const fake = vi.hoisted(() => ({ projects: [] as unknown[], events: [] as unknown[] }))
vi.mock('@/db', () => {
  const where = () => ({
    orderBy: async () => fake.projects,
    then: (resolve: (rows: unknown[]) => unknown) => resolve(fake.events),
  })
  const query = { select: () => query, from: () => query, where }
  return { db: query }
})
vi.mock('@/kit/days', async (actual) => ({ ...(await actual<typeof import('@/kit/days')>()), todayInStudio: () => '2026-12-08' }))

const project = (id: string, name: string, nextDay: string | null) => ({ id, name, nextDay, openTasks: 0, doneAt: null })
const weekly = (projectId: string, startDay: string) => ({
  id: `e-${projectId}`, title: 'Standup', startDay, endDay: startDay, startTime: null, endTime: null,
  location: '', notes: '', repeat: 'weekly', repeatUntil: null, projectId,
})

afterEach(() => {
  fake.projects = []
  fake.events = []
})

test("a project whose day comes from a repeating event sorts by name among projects with the same day", async () => {
  // The SQL sorted Bench (a task due on the 10th) before Armoire (no day it can see); Armoire's weekly event,
  // first on Thursday the 3rd, next falls on Thursday the 10th too
  fake.projects = [project('b', 'Bench', '2026-12-10'), project('a', 'Armoire', null), project('c', 'Cabinet', '2026-12-09')]
  fake.events = [weekly('a', '2026-12-03')]
  const listed = await listProjects('open')
  expect(listed.map((p) => [p.name, p.nextDay])).toEqual([
    ['Cabinet', '2026-12-09'],
    ['Armoire', '2026-12-10'],
    ['Bench', '2026-12-10'],
  ])
})

test('projects with no day come last, by name', async () => {
  fake.projects = [project('z', 'Zinc', null), project('y', 'Yew', null), project('x', 'Ash', '2026-12-20')]
  fake.events = [weekly('q', '2026-12-01')]
  expect((await listProjects('open')).map((p) => p.name)).toEqual(['Ash', 'Yew', 'Zinc'])
})
