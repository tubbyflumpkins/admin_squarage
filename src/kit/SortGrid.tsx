'use client'

import { useId, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import { Icon } from './IconButton'
import Menu, { type MenuItem } from './Menu'
import Photo from './Photo'
import { focusRing } from './pillClasses'

/** One box of tiles. A grid with a single box and no label is drawn as a plain grid, with no box around it. */
export type SortBox<T> = {
  key: string
  /** The box's heading, such as a colour's name. */
  label?: string
  /** Drawn before the label: a Swatch. */
  mark?: ReactNode
  /** A quiet line after the label, such as "No colour on file". */
  note?: string
  /** Its tiles, in the order to show. */
  items: readonly T[]
  /** What the box says while it is empty. */
  empty?: string
  /** Its tiles stay put and nothing is dropped in it. */
  fixed?: boolean
}

/** Where a tile was dropped: the box, and the key of the tile it goes just before (null: last in that box, or with `across="box"` from another box, no place at all). */
export type SortDrop = { box: string; before: string | null }

/** Whether dropping the tile there would leave it where it is: on itself, or just before the tile already after it (or last when it is last), in its own box. */
function stays<T>(box: SortBox<T>, from: { key: string; box: string }, to: SortDrop, itemKey: (item: T) => string): boolean {
  if (from.box !== to.box) return false
  if (to.before === from.key) return true
  const at = box.items.findIndex((item) => itemKey(item) === from.key)
  const next = box.items[at + 1]
  return at !== -1 && (next === undefined ? null : itemKey(next)) === to.before
}

/**
 * How wide a box is drawn: as wide as its tiles side by side (10rem each, the gaps and the box's own edge), one
 * tile's width while it is empty, and never wider than the row. So boxes of one photo sit side by side.
 */
function boxWidth(tiles: number): string {
  const count = Math.max(1, tiles)
  return `min(100%, ${count * 10 + (count - 1) * 0.75 + 1.625}rem)`
}

/**
 * Tiles with photos that are rearranged by dragging, in one grid or in several boxes: a product's photos, in
 * the order the website shows them, one box a colour. A tile is dragged to another place in its box, or into
 * another box; a green line shows where it will land (the box turns green for its end), and letting go hands the
 * tile's key and the place to `onMove`. The page holds the order and saves it: the grid only draws what it is
 * given. A tile dropped where it already is calls nothing. Boxes are as wide as their tiles and sit side by
 * side, wrapping to the next row.
 *
 * `across="box"`: a tile dragged to ANOTHER box is dropped on that box as a whole. No line is drawn there, only
 * the box turns green, and `onMove` is handed `before: null`: the page decides where it lands among that box's
 * tiles (a product's photos keep their place in the product's order). Inside its own box a tile is placed as ever.
 *
 * Dragging needs a mouse. The same moves are in each tile's small menu (`menuOf`: Move earlier, Move later, Move
 * to…), which works by keyboard and by touch: give every grid one. A tile itself is a button named by its title
 * and described by its meta; a press, Enter or Space hands it to `onSelect`. A `fixed` box takes no drop and its
 * tiles do not drag. The photo is decorative.
 */
export default function SortGrid<T>({
  label,
  boxes,
  itemKey,
  photoOf,
  titleOf,
  metaOf,
  markOf,
  pillOf,
  menuOf,
  onSelect,
  onMove,
  across = 'place',
}: {
  /** The grid's accessible name, such as "Photos". */
  label: string
  boxes: readonly SortBox<T>[]
  itemKey: (item: T) => string
  /** The picture's address, or null for the quiet gray box. */
  photoOf: (item: T) => string | null
  titleOf: (item: T) => string
  /** A quiet line under the title. */
  metaOf?: (item: T) => string | undefined
  /** Drawn before the meta: a Swatch. */
  markOf?: (item: T) => ReactNode
  /** A small tag under the meta: a Pill. */
  pillOf?: (item: T) => ReactNode
  /** The tile's menu, the keyboard and touch way to move it: its button's accessible name and its items. */
  menuOf?: (item: T) => { label: string; items: readonly MenuItem[] } | undefined
  onSelect: (item: T) => void
  /** A tile was dropped somewhere new. */
  onMove: (key: string, to: SortDrop) => void
  /** What a drag into another box points at: a place among its tiles (the default), or the box as a whole. */
  across?: 'place' | 'box'
}) {
  const id = useId()
  // What is being dragged, for the handlers (set as the drag starts); `dragging` only dims its tile, a moment
  // later, so the picture the browser takes of the tile as the drag starts is not the dimmed one
  const drag = useRef<{ key: string; box: string } | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  // Where the drag points now. `whole`: at a box as a whole (`across="box"`, from another box): no line is drawn
  const [over, setOver] = useState<(SortDrop & { whole?: boolean }) | null>(null)
  const lone = boxes.length === 1 && boxes[0].label === undefined

  const point = (drop: SortDrop) => setOver((now) => (now && now.box === drop.box && now.before === drop.before && !now.whole ? now : drop))
  /** Whether the tile being dragged is dropped on this box as a whole: it comes from another box, and `across` says so. */
  const whole = (box: SortBox<T>) => across === 'box' && drag.current !== null && drag.current.box !== box.key
  const pointAtBox = (box: SortBox<T>) => setOver((now) => (now && now.box === box.key && now.whole ? now : { box: box.key, before: null, whole: true }))
  function end() {
    drag.current = null
    setDragging(null)
    setOver(null)
  }

  function start(event: DragEvent<HTMLElement>, box: SortBox<T>, item: T) {
    // A picture drags on its own in a browser: in a fixed box nothing does
    if (box.fixed) return event.preventDefault()
    const key = itemKey(item)
    drag.current = { key, box: box.key }
    event.dataTransfer.effectAllowed = 'move'
    // Firefox starts no drag without data
    event.dataTransfer.setData('text/plain', titleOf(item))
    // The whole tile follows the pointer, also when the drag began on its picture
    if (typeof event.dataTransfer.setDragImage === 'function') {
      const rect = event.currentTarget.getBoundingClientRect()
      event.dataTransfer.setDragImage(event.currentTarget, event.clientX - rect.left, event.clientY - rect.top)
    }
    setTimeout(() => {
      if (drag.current?.key === key) setDragging(key)
    }, 0)
  }
  function overTile(event: DragEvent<HTMLElement>, box: SortBox<T>, at: number) {
    if (!drag.current || box.fixed) return
    event.preventDefault()
    // The box's own handler is for its empty part: it must not hear this one
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    if (whole(box)) return pointAtBox(box)
    const rect = event.currentTarget.getBoundingClientRect()
    const next = box.items[at + (event.clientX > rect.left + rect.width / 2 ? 1 : 0)]
    point({ box: box.key, before: next === undefined ? null : itemKey(next) })
  }
  function overBox(event: DragEvent<HTMLElement>, box: SortBox<T>) {
    if (!drag.current || box.fixed) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (whole(box)) return pointAtBox(box)
    // Between two tiles the last place pointed at stays; coming in over the empty part is the box's end
    setOver((now) => (now && now.box === box.key ? now : { box: box.key, before: null }))
  }
  function drop(event: DragEvent<HTMLElement>, box: SortBox<T>) {
    const from = drag.current
    if (!from || box.fixed) return
    event.preventDefault()
    const to: SortDrop = over && over.box === box.key && !whole(box) ? { box: over.box, before: over.before } : { box: box.key, before: null }
    end()
    if (!stays(box, from, to, itemKey)) onMove(from.key, to)
  }
  function onKey(event: KeyboardEvent<HTMLElement>, item: T) {
    if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
    event.preventDefault()
    onSelect(item)
  }

  return (
    <div role="group" aria-label={label} className={lone ? 'flex flex-col gap-3' : 'flex flex-wrap gap-3'}>
      {boxes.map((box, boxAt) => {
        const hot = over !== null && over.box === box.key
        const headingId = `${id}-${boxAt}-label`
        const tiles = (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-3">
            {box.items.map((item, at) => {
              const key = itemKey(item)
              const meta = metaOf?.(item)
              const pill = pillOf?.(item)
              const menu = menuOf?.(item)
              const mark = markOf?.(item)
              const lands = hot && !over.whole && over.before === key
              const landsAfter = hot && !over.whole && over.before === null && at === box.items.length - 1
              return (
                <li
                  key={key}
                  data-sort-tile={key}
                  draggable={!box.fixed}
                  onDragStart={(event) => start(event, box, item)}
                  onDragOver={(event) => overTile(event, box, at)}
                  onDragEnd={end}
                  className={`relative transition-opacity ${dragging === key ? 'opacity-40' : ''}`}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    aria-labelledby={`${id}-${boxAt}-${at}-title`}
                    aria-describedby={meta ? `${id}-${boxAt}-${at}-meta` : undefined}
                    onClick={() => onSelect(item)}
                    onKeyDown={(event) => onKey(event, item)}
                    className={`flex h-full cursor-pointer flex-col overflow-hidden rounded-2xl border border-gray-200 bg-white text-left transition-colors hover:border-gray-300 ${focusRing}`}
                  >
                    <Photo src={photoOf(item)} alt="" sizes="10rem" rounded={false} />
                    <span className="flex flex-col items-start gap-0.5 px-2.5 pt-2 pb-2.5">
                      <span id={`${id}-${boxAt}-${at}-title`} className="text-[13px] font-medium [overflow-wrap:anywhere] text-squarage-black">
                        {titleOf(item)}
                      </span>
                      {meta && (
                        <span className="flex items-center gap-1.5 text-[12px] text-squarage-black/60">
                          {mark}
                          <span id={`${id}-${boxAt}-${at}-meta`}>{meta}</span>
                        </span>
                      )}
                      {pill !== undefined && pill !== null && pill !== false && <span className="mt-1">{pill}</span>}
                    </span>
                  </div>
                  {menu && (
                    <div className="absolute top-1.5 right-1.5 z-10 has-[[aria-expanded=true]]:z-20">
                      <Menu
                        label={menu.label}
                        items={menu.items}
                        trigger={
                          <span className="flex size-6 items-center justify-center rounded-full border border-gray-200 bg-white text-squarage-black/60 hover:text-squarage-black [&>svg]:size-3.5">
                            <Icon icon="more" />
                          </span>
                        }
                      />
                    </div>
                  )}
                  {(lands || landsAfter) && (
                    <span aria-hidden="true" data-sort-line="" className={`pointer-events-none absolute top-1 bottom-1 w-0.5 rounded-full bg-squarage-green ${lands ? '-left-[7px]' : '-right-[7px]'}`} />
                  )}
                </li>
              )
            })}
          </ul>
        )
        const body =
          box.items.length === 0 ? (
            <p className={`rounded-xl border border-dashed px-3 py-5 text-center text-[13px] text-squarage-black/50 ${hot ? 'border-squarage-green/60' : 'border-gray-200'}`}>
              {box.empty ?? 'Nothing here yet.'}
            </p>
          ) : (
            tiles
          )
        const drops = {
          onDragOver: (event: DragEvent<HTMLElement>) => overBox(event, box),
          onDrop: (event: DragEvent<HTMLElement>) => drop(event, box),
          onDragLeave: (event: DragEvent<HTMLElement>) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver((now) => (now && now.box === box.key ? null : now))
          },
        }
        if (lone) {
          return (
            <div key={box.key} data-sort-box={box.key} {...drops}>
              {body}
            </div>
          )
        }
        return (
          <section
            key={box.key}
            data-sort-box={box.key}
            aria-labelledby={box.label === undefined ? undefined : headingId}
            {...drops}
            style={{ flexBasis: boxWidth(box.items.length) }}
            className={`max-w-full shrink-0 grow-0 rounded-2xl border p-3 transition-colors ${hot ? 'border-squarage-green/60 bg-squarage-green/[0.04]' : 'border-gray-200 bg-squarage-black/[0.015]'}`}
          >
            {box.label !== undefined && (
              <h4 id={headingId} className="mb-2.5 flex items-center gap-2 text-[13px] font-medium text-squarage-black">
                {box.mark}
                <span>{box.label}</span>
                {box.note && <span className="font-normal text-squarage-black/50">{box.note}</span>}
              </h4>
            )}
            {body}
          </section>
        )
      })}
    </div>
  )
}
