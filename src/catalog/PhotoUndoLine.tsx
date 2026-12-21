'use client'

import { useState } from 'react'
import Button from '@/kit/Button'
import Text from '@/kit/Text'
import { useToast } from '@/kit/Toast'
import { callAction } from '@/lib/useAction'
import { undoPhotoMove } from './actions'
import type { ProductPhoto } from './catalog'
import { leftAsMoved, type PhotoUndo } from './photoOrder'

/** The last photo move a card made and saved: how to put it back, and a line saying what it did. */
export type LastMove = { undo: PhotoUndo; said: string }

/**
 * The line that follows a photo move: what it did, and **Undo**, which puts every photo back exactly as it was
 * (`undoPhotoMove`: the places, and what the moved photo was tied to and showed). Drawn only while the photos
 * are still as the move left them, so it goes when anything else changes them, and it does not outlive the page.
 * If the database finds they have changed all the same, the refusal is a toast and nothing moves.
 */
export default function PhotoUndoLine({ photos, last, onDone }: { photos: readonly ProductPhoto[]; last: LastMove | null; onDone: () => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  if (!last || !leftAsMoved(photos, last.undo)) return null

  async function undo(move: LastMove) {
    setBusy(true)
    const result = await callAction(undoPhotoMove, move.undo)
    setBusy(false)
    onDone()
    if (result.ok) toast.show('Put back.')
    else toast.show(result.message, 'danger')
  }

  return (
    <div role="status" className="flex flex-wrap items-center gap-3">
      <Text size="sm" tone="muted">
        {last.said}
      </Text>
      <Button size="sm" onClick={() => void undo(last)} busy={busy}>
        Undo
      </Button>
    </div>
  )
}
