'use client'

import { useId, type KeyboardEvent } from 'react'
import EmptyState from './EmptyState'
import Photo from './Photo'
import { focusRing } from './pillClasses'

const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])

/**
 * The tile an arrow key moves to from `from`: left and right the one before or after; up and down the tile in
 * the row above or below whose middle is nearest across, read from where the tiles are drawn. Null at an edge.
 */
function nextTile(tiles: HTMLElement[], from: HTMLElement, key: string): HTMLElement | null {
  const at = tiles.indexOf(from)
  if (key === 'ArrowLeft') return tiles[at - 1] ?? null
  if (key === 'ArrowRight') return tiles[at + 1] ?? null
  const here = from.getBoundingClientRect()
  const middle = (r: DOMRect) => r.left + r.width / 2
  const rows = tiles
    .map((tile) => ({ tile, rect: tile.getBoundingClientRect() }))
    .filter(({ rect }) => (key === 'ArrowDown' ? rect.top > here.top + 1 : rect.top < here.top - 1))
  if (rows.length === 0) return null
  // The nearest row in that direction, then the tile in it nearest across
  const rowTop = key === 'ArrowDown' ? Math.min(...rows.map((r) => r.rect.top)) : Math.max(...rows.map((r) => r.rect.top))
  const row = rows.filter((r) => Math.abs(r.rect.top - rowTop) <= 1)
  row.sort((a, b) => Math.abs(middle(a.rect) - middle(here)) - Math.abs(middle(b.rect) - middle(here)))
  return row[0].tile
}

/**
 * A grid of tiles to pick one thing from, such as a labs design or a product for an order line. Each tile is a
 * button with its picture (fitted whole on a quiet ground, for a line drawing) and its title, a quiet meta line
 * under it. The one `selected` (by its key) is `aria-pressed`, outlined and tinted green with a green title, so it
 * is never mistaken for the focus ring (a green line alone). A click, Enter or Space hands its item to `onSelect`;
 * the page holds what is selected. Every tile is in the Tab order, and the arrow keys move
 * between tiles: left and right by one, up and down to the nearest tile in the row above or below. The picture is
 * decorative: the tile is named by its title and described by its meta. No items: `EmptyState`.
 */
export default function PickGrid<T>({
  label,
  items,
  itemKey,
  photoOf,
  titleOf,
  metaOf,
  selected,
  onSelect,
  empty,
}: {
  /** The grid's accessible name, such as "Labs designs". */
  label: string
  items: readonly T[]
  itemKey: (item: T) => string
  /** The picture's address, or null for the quiet gray box. */
  photoOf: (item: T) => string | null
  titleOf: (item: T) => string
  metaOf?: (item: T) => string
  /** The key of the item picked, or null. */
  selected: string | null
  onSelect: (item: T) => void
  empty: { title: string; hint?: string }
}) {
  const id = useId()
  if (items.length === 0) return <EmptyState title={empty.title} hint={empty.hint} />

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!ARROWS.has(event.key) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const tiles = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-pick-tile]'))
    const from = (event.target as HTMLElement).closest<HTMLElement>('[data-pick-tile]')
    if (!from) return
    // The page never scrolls under an arrow here, even at an edge
    event.preventDefault()
    nextTile(tiles, from, event.key)?.focus()
  }

  return (
    <div role="group" aria-label={label} onKeyDown={onKeyDown}>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3">
        {items.map((item, index) => {
          const key = itemKey(item)
          const isSelected = key === selected
          const meta = metaOf?.(item)
          return (
            <li key={key} className="flex">
              <button
                type="button"
                data-pick-tile=""
                aria-pressed={isSelected}
                aria-labelledby={`${id}-${index}-title`}
                aria-describedby={meta ? `${id}-${index}-meta` : undefined}
                onClick={() => onSelect(item)}
                className={`flex w-full flex-col gap-2 rounded-2xl border p-2 text-left transition-colors ${
                  isSelected ? 'border-squarage-green bg-squarage-green/5 ring-1 ring-squarage-green' : 'border-gray-200 bg-white hover:border-gray-300'
                } ${focusRing}`}
              >
                <Photo src={photoOf(item)} alt="" fit="contain" sizes="12rem" />
                <span className="flex flex-col gap-0.5 px-1 pb-1">
                  <span id={`${id}-${index}-title`} className={`text-[13px] font-medium ${isSelected ? 'text-squarage-green' : 'text-squarage-black'}`}>
                    {titleOf(item)}
                  </span>
                  {meta && (
                    <span id={`${id}-${index}-meta`} className="text-[12px] text-squarage-black/60">
                      {meta}
                    </span>
                  )}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
