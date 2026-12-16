'use client'

import { useId } from 'react'
import { safeHttpUrl } from '@/lib/url'
import EmptyState from './EmptyState'
import { Icon } from './IconButton'
import LinkIcon from './LinkIcon'
import Menu, { type MenuItem } from './Menu'
import { focusRing } from './pillClasses'

export type LinkTile = {
  key: string
  /** The tile's accessible name and its tooltip; never shown as words on the tile. */
  name: string
  /** An address outside the app, opened in a new tab. Anything but http or https draws the tile with no link. */
  href: string
  /** The site's icon address, or null for the name's first letter. */
  icon: string | null
  /** The small corner menu (Edit, Move, Remove): its button's accessible name and its items. */
  menu?: { label: string; items: readonly MenuItem[] }
}

const tileLook = 'flex size-12 items-center justify-center rounded-xl bg-squarage-black/[0.04]'

/**
 * Links as a grid of square tiles, like the pinned tabs of Arc or Zen: each a soft rounded tile with the site's
 * icon in its middle and no words. The name is the tile's accessible name, and a small tooltip under it on hover
 * or keyboard focus, lined up with the tile's right edge and cut short at 12rem. A tile opens its address in a
 * new tab (`rel="noopener noreferrer"`); the address goes through `safeHttpUrl` here, so one that is not http or
 * https draws the tile with no link. With `menu`, a small round 24px button sits on the tile's top right corner:
 * it shows on hover and while focus is in the tile, and is always in the Tab order, after the tile. The grid
 * wraps, fixed 48px tiles spread evenly across the width.
 */
export default function LinkTiles({ tiles, empty }: { tiles: readonly LinkTile[]; empty: { title: string; hint?: string } }) {
  const hintId = useId()
  if (tiles.length === 0) return <EmptyState title={empty.title} hint={empty.hint} />
  return (
    <>
      <span id={hintId} hidden>
        Opens in a new tab.
      </span>
      <ul className="grid grid-cols-[repeat(auto-fill,3rem)] justify-between gap-x-2 gap-y-3">
        {tiles.map((tile) => {
          const safe = safeHttpUrl(tile.href)
          const icon = <LinkIcon src={tile.icon} name={tile.name} size="md" />
          return (
            <li key={tile.key} className="group/tile relative">
              {safe === null ? (
                <span role="img" aria-label={tile.name} className={`peer/tile ${tileLook}`}>
                  {icon}
                </span>
              ) : (
                <a
                  href={safe}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={tile.name}
                  aria-describedby={hintId}
                  className={`peer/tile ${tileLook} transition-colors hover:bg-squarage-black/[0.08] ${focusRing}`}
                >
                  {icon}
                </a>
              )}
              {/* Not drawn until wanted, held to the tile's right edge and growing leftward (as the menu opens), at most
                  12rem with an ellipsis: a long name on the last tile of a row never reaches past the page's edge */}
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-full right-0 z-10 mt-1.5 hidden max-w-48 min-w-12 truncate rounded-lg border border-gray-200 bg-white px-2 py-1 text-center text-[12px] font-medium text-squarage-black shadow-[0_4px_12px_rgba(51,51,51,0.08)] peer-hover/tile:block peer-focus-visible/tile:block"
              >
                {tile.name}
              </span>
              {tile.menu && (
                <div className="absolute -top-2 -right-2 opacity-0 transition-opacity group-focus-within/tile:opacity-100 group-hover/tile:opacity-100 has-[[aria-expanded=true]]:opacity-100">
                  <Menu
                    label={tile.menu.label}
                    items={tile.menu.items}
                    trigger={
                      <span className="flex size-6 items-center justify-center rounded-full border border-gray-200 bg-white text-squarage-black/60 hover:text-squarage-black [&>svg]:size-3.5">
                        <Icon icon="more" />
                      </span>
                    }
                  />
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </>
  )
}
