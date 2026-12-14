'use client'

import { useState } from 'react'
import Button from '@/kit/Button'
import { DialogActions, DialogBody } from '@/kit/Dialog'
import Notice from '@/kit/Notice'
import PickGrid from '@/kit/PickGrid'
import Segmented from '@/kit/Segmented'
import TextField from '@/kit/TextField'
import { designMeta, designsMatching, type DesignFilter, type DesignRef } from './designs'

/** The picker's dialog width: four tiles across. It is never taller than the screen; the tiles scroll. */
export const PICKER_WIDTH = 'w-[min(92vw,760px)]'

const FILTERS: readonly { value: DesignFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'preset', label: 'Presets' },
  { value: 'saved', label: 'Saved' },
]

/**
 * A labs design to make a product from, as the body and buttons of a dialog (its owner holds the `Dialog`): a
 * search over the names, All, Presets or Saved, the designs as tiles with their drawings, then **No design** (a
 * quiet button that clears the choice), Cancel, and the primary button, which hands on the design chosen or null.
 * Only a tile on screen is chosen: a pick the search or filter hides is dropped, and is not back when it is shown
 * again unless picked again. While `busy`, No design and Cancel wait.
 * Saved designs' names may be customers': they are shown here to admins only.
 */
export default function DesignPicker({
  designs,
  initial,
  primaryLabel,
  busy = false,
  message = null,
  onUse,
  onCancel,
}: {
  designs: readonly DesignRef[]
  /** The design chosen when it opens, or null. */
  initial: string | null
  /** The primary button's words for a design chosen and for none. */
  primaryLabel: (chosen: DesignRef | null) => string
  busy?: boolean
  message?: string | null
  onUse: (chosen: DesignRef | null) => void
  onCancel: () => void
}) {
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<DesignFilter>('all')
  const [selected, setSelected] = useState<string | null>(initial)
  const shown = designsMatching(designs, search, filter)
  // Only a tile on screen is picked: one the search or filter hides is no pick, and stays none when it is shown again
  const chosen = shown.find((design) => design.id === selected) ?? null

  function narrow(nextSearch: string, nextFilter: DesignFilter) {
    setSearch(nextSearch)
    setFilter(nextFilter)
    if (selected !== null && !designsMatching(designs, nextSearch, nextFilter).some((design) => design.id === selected)) setSelected(null)
  }

  return (
    <>
      <DialogBody>
        <div className="flex items-center gap-3">
          <div className="grow">
            <TextField label="Search designs" hideLabel value={search} onChange={(text) => narrow(text, filter)} placeholder="Search by name" autoFocus />
          </div>
          <Segmented label="Show" options={FILTERS} value={filter} onChange={(next) => narrow(search, next)} compact />
        </div>
        <PickGrid
          label="Labs designs"
          items={shown}
          itemKey={(design) => design.id}
          photoOf={(design) => design.thumbUrl}
          titleOf={(design) => design.name}
          metaOf={designMeta}
          selected={chosen?.id ?? null}
          onSelect={(design) => setSelected(design.id)}
          empty={{ title: 'No designs match.' }}
        />
        {message && <Notice tone="danger">{message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={() => setSelected(null)} disabled={busy}>
          No design
        </Button>
        <Button onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button variant="primary" busy={busy} onClick={() => onUse(chosen)}>
          {primaryLabel(chosen)}
        </Button>
      </DialogActions>
    </>
  )
}
