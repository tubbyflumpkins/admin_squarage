'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ActionResult } from './result'

/** What a person is told when the call itself failed: the request never came back, or the action threw. */
const UNREACHABLE = 'That did not save. Try again.'

const NO_FIELDS: Record<string, string> = {}

/**
 * Calls a server action and never rejects: a throw or a rejection becomes a failure with the fixed message.
 * For a quick action on a row (a tick, a Remove, a Move up) that shows its failure as a toast, where two rows
 * may be acted on in quick succession. Anything with a form or a dialog uses `useAction`.
 */
export async function callAction<Input, Data>(action: (input: Input) => Promise<ActionResult<Data>>, input: Input): Promise<ActionResult<Data>> {
  try {
    return await action(input)
  } catch {
    return { ok: false, message: UNREACHABLE }
  }
}

/**
 * One action, called from a component: `run(input)` resolves true on ok (after `onDone` gets the data), false
 * on a failure, whose `message` and `fields` (each field's message, by name) stay until the next run or
 * `clear()`. `busy` while it runs. A second run while one is in flight calls nothing and resolves false.
 * After the component unmounts, nothing is set and `onDone` is not called.
 */
export function useAction<Input, Data>(
  action: (input: Input) => Promise<ActionResult<Data>>,
  opts?: { onDone?: (data: Data) => void },
): { run: (input: Input) => Promise<boolean>; busy: boolean; message: string | null; fields: Record<string, string>; clear: () => void } {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [fields, setFields] = useState(NO_FIELDS)
  const inFlight = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const onDone = opts?.onDone
  const run = useCallback(
    async (input: Input) => {
      if (inFlight.current) return false
      inFlight.current = true
      setBusy(true)
      setMessage(null)
      setFields(NO_FIELDS)
      const result = await callAction(action, input)
      inFlight.current = false
      if (!mounted.current) return result.ok
      setBusy(false)
      if (result.ok) {
        onDone?.(result.data)
        return true
      }
      setMessage(result.message)
      setFields(result.fields ?? NO_FIELDS)
      return false
    },
    [action, onDone],
  )

  const clear = useCallback(() => {
    setMessage(null)
    setFields(NO_FIELDS)
  }, [])

  return { run, busy, message, fields, clear }
}
