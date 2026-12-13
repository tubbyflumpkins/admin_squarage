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
 * Saved designs' names may be customers': they are shown here to admins only.
 */
export default function DesignPicker({
  designs,
  initial,
  useLabel,
  busy = false,
  message = null,
  onUse,
  onCancel,
}: {
  designs: readonly DesignRef[]
  /** The design chosen when it opens, or null. */
  initial: string | null
  /** The primary button's words for a design chosen and for none. */
  useLabel: (chosen: DesignRef | null) => string
  busy?: boolean
  message?: string | null
  onUse: (chosen: DesignRef | null) => void
  onCancel: () => void
}) {
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<DesignFilter>('all')
  const [selected, setSelected] = useState<string | null>(initial)
  const chosen = designs.find((design) => design.id === selected) ?? null
  const shown = designsMatching(designs, search, filter)

  return (
    <>
      <DialogBody>
        <div className="flex items-center gap-3">
          <div className="grow">
            <TextField label="Search designs" hideLabel value={search} onChange={setSearch} placeholder="Search by name" autoFocus />
          </div>
          <Segmented label="Show" options={FILTERS} value={filter} onChange={setFilter} compact />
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
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="primary" busy={busy} onClick={() => onUse(chosen)}>
          {useLabel(chosen)}
        </Button>
      </DialogActions>
    </>
  )
}
