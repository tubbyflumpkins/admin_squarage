import { act, renderHook } from '@testing-library/react'
import type { ActionResult } from './result'
import { callAction, useAction } from './useAction'

/** An action whose answer the test hands over when it likes. */
function deferred<Data>() {
  let answer!: (result: ActionResult<Data>) => void
  let refuse!: (error: unknown) => void
  const action = vi.fn(
    (input: { id: string }) =>
      new Promise<ActionResult<Data>>((resolve, reject) => {
        void input
        answer = resolve
        refuse = reject
      }),
  )
  return { action, answer: (r: ActionResult<Data>) => answer(r), refuse: (e: unknown) => refuse(e) }
}

describe('callAction', () => {
  test('an ok result passes through', async () => {
    expect(await callAction(async (n: number) => ({ ok: true as const, data: n * 2 }), 4)).toEqual({ ok: true, data: 8 })
  })

  test('a failure passes through with its message and fields', async () => {
    const failure = { ok: false as const, message: 'Check the marked fields.', fields: { title: 'Add a title.' } }
    expect(await callAction(async () => failure, null)).toEqual(failure)
  })

  test('a throw, or a rejection, becomes the fixed failure and never rejects', async () => {
    const thrown = () => {
      throw new Error('Failed to fetch')
    }
    expect(await callAction(thrown as () => Promise<ActionResult>, null)).toEqual({ ok: false, message: 'That did not save. Try again.' })
    expect(await callAction(() => Promise.reject(new TypeError('Failed to fetch')), null)).toEqual({ ok: false, message: 'That did not save. Try again.' })
  })
})

describe('useAction', () => {
  test('ok: busy while it runs, then onDone gets the data and the message is clear', async () => {
    const { action, answer } = deferred<{ id: string }>()
    const onDone = vi.fn()
    const { result } = renderHook(() => useAction(action, { onDone }))
    let ran!: Promise<boolean>
    act(() => {
      ran = result.current.run({ id: 'a' })
    })
    expect(result.current.busy).toBe(true)
    await act(async () => answer({ ok: true, data: { id: 'n1' } }))
    expect(await ran).toBe(true)
    expect(onDone).toHaveBeenCalledWith({ id: 'n1' })
    expect(result.current).toMatchObject({ busy: false, message: null, fields: {} })
  })

  test('a failure sets message and fields; the next run clears them; clear() clears them', async () => {
    const action = vi.fn(async (): Promise<ActionResult> => ({ ok: false, message: 'Check the marked fields.', fields: { title: 'Add a title.' } }))
    const onDone = vi.fn()
    const { result } = renderHook(() => useAction(action, { onDone }))
    let ok!: boolean
    await act(async () => {
      ok = await result.current.run(undefined)
    })
    expect(ok).toBe(false)
    expect(onDone).not.toHaveBeenCalled()
    expect(result.current).toMatchObject({ busy: false, message: 'Check the marked fields.', fields: { title: 'Add a title.' } })

    action.mockResolvedValueOnce({ ok: true, data: undefined })
    await act(async () => {
      ok = await result.current.run(undefined)
    })
    expect(ok).toBe(true)
    expect(result.current).toMatchObject({ message: null, fields: {} })

    await act(async () => {
      await result.current.run(undefined)
    })
    expect(result.current.message).toBe('Check the marked fields.')
    act(() => result.current.clear())
    expect(result.current).toMatchObject({ message: null, fields: {} })
  })

  test('a second run while the first is in flight calls nothing and resolves false', async () => {
    const { action, answer } = deferred<undefined>()
    const { result } = renderHook(() => useAction(action))
    let first!: Promise<boolean>
    let second!: Promise<boolean>
    act(() => {
      first = result.current.run({ id: 'a' })
    })
    act(() => {
      second = result.current.run({ id: 'b' })
    })
    expect(await second).toBe(false)
    expect(action).toHaveBeenCalledTimes(1)
    await act(async () => answer({ ok: true, data: undefined }))
    expect(await first).toBe(true)
    // Once it has answered, a run runs again
    act(() => {
      void result.current.run({ id: 'c' })
    })
    expect(action).toHaveBeenCalledTimes(2)
  })

  test('a rejected action gives the fixed message', async () => {
    const { action, refuse } = deferred<undefined>()
    const { result } = renderHook(() => useAction(action))
    let ran!: Promise<boolean>
    act(() => {
      ran = result.current.run({ id: 'a' })
    })
    await act(async () => refuse(new TypeError('Failed to fetch')))
    expect(await ran).toBe(false)
    expect(result.current).toMatchObject({ busy: false, message: 'That did not save. Try again.', fields: {} })
  })

  test('unmounted during a run, it sets nothing and calls no onDone (no act warning)', async () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { action, answer } = deferred<undefined>()
    const onDone = vi.fn()
    const { result, unmount } = renderHook(() => useAction(action, { onDone }))
    let ran!: Promise<boolean>
    act(() => {
      ran = result.current.run({ id: 'a' })
    })
    unmount()
    answer({ ok: true, data: undefined })
    expect(await ran).toBe(true)
    expect(onDone).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  test('unmounted during a failing run, it still resolves false and sets nothing', async () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { action, refuse } = deferred<undefined>()
    const { result, unmount } = renderHook(() => useAction(action))
    let ran!: Promise<boolean>
    act(() => {
      ran = result.current.run({ id: 'a' })
    })
    unmount()
    refuse(new Error('gone'))
    expect(await ran).toBe(false)
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })
})
