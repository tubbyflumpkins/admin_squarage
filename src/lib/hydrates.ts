import { act, type ReactElement } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { vi } from 'vitest'

// For tests only (no page imports this).
//
// A page is drawn twice: by the server, then by the browser over the server's HTML (hydration). The two draws
// run on different machines, at different moments, and may be in different time zones. A component that reads
// its own clock or zone while drawing can make different elements or words on each side; React then reports a
// hydration error and throws the server's HTML away. `hydrationProblems` draws an element both ways, with the
// clock and the zone changed in between, and answers what React reported.

/** A moment and the machine's time zone, for one side of the draw. */
export type Machine = { now: string; zone: string }

/** A server in the far east a little before midnight UTC, and a browser in the far west a moment later: the two machines are on different calendar days. */
export const FAR_APART: { server: Machine; browser: Machine } = {
  server: { now: '2026-12-10T23:59:58Z', zone: 'Pacific/Kiritimati' },
  browser: { now: '2026-12-11T00:00:03Z', zone: 'Pacific/Pago_Pago' },
}

function setMachine(machine: Machine) {
  process.env.TZ = machine.zone
  vi.setSystemTime(new Date(machine.now))
}

/**
 * Draws `element()` on the server at one moment and zone, then hydrates it in the browser at another, and
 * answers the server's HTML, its words, and every problem React reported while matching the two (none is the pass).
 * `element` is called once per side, as each machine draws from the same props.
 */
export async function hydrationProblems(element: () => ReactElement, machines: { server: Machine; browser: Machine } = FAR_APART): Promise<{ html: string; words: string; problems: string[] }> {
  const zoneBefore = process.env.TZ
  const problems: string[] = []
  // Only the clock is faked: React's own scheduling keeps its real timers
  vi.useFakeTimers({ toFake: ['Date'] })
  const logged = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    problems.push(String(args[0] instanceof Error ? args[0].message : args[0]).split('\n')[0])
  })
  const container = document.createElement('div')
  document.body.appendChild(container)
  // React's act is used directly here (the testing library sets this only around its own calls)
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const actBefore = env.IS_REACT_ACT_ENVIRONMENT
  env.IS_REACT_ACT_ENVIRONMENT = true
  try {
    setMachine(machines.server)
    const serverHour = new Date().getHours()
    const html = renderToString(element())
    setMachine(machines.browser)
    // The check is worth nothing if this process cannot change its zone: say so instead of passing
    if (new Date(machines.server.now).getHours() === serverHour && machines.server.zone !== machines.browser.zone) throw new Error('hydrationProblems: the time zone could not be changed in this process.')
    // The server's own HTML of the test's element (renderToString above), as a browser receives it: never anything a person typed
    container.innerHTML = html
    let root: ReturnType<typeof hydrateRoot> | null = null
    await act(async () => {
      root = hydrateRoot(container, element(), {
        onRecoverableError: (error) => problems.push(String(error instanceof Error ? error.message : error).split('\n')[0]),
      })
      await Promise.resolve()
    })
    await act(async () => {
      ;(root as ReturnType<typeof hydrateRoot> | null)?.unmount()
      await Promise.resolve()
    })
    // `words`: what the server's page reads, without tags or React's own comments between pieces of text
    const words = html.replace(/<!--.*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
    return { html, words, problems: [...new Set(problems)] }
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = actBefore
    container.remove()
    logged.mockRestore()
    vi.useRealTimers()
    if (zoneBefore === undefined) delete process.env.TZ
    else process.env.TZ = zoneBefore
  }
}
