'use client'

import { useCallback, useState } from 'react'
import { safeHttpUrl } from '@/lib/url'

const sizes = {
  sm: { px: 16, img: 'h-4 w-4 rounded-[4px]', letter: 'h-4 w-4 text-[10px]' },
  md: { px: 24, img: 'h-6 w-6 rounded-md', letter: 'h-6 w-6 text-[12px]' },
}

/**
 * A link's small icon, such as a quick link's site icon: a rounded image, 16px (`sm`, beside a name) or 24px
 * (`md`, inside a link tile). With no `src`, a `src` that is not http or https, or an image that fails to load,
 * the name's first letter in a quiet circle. Decorative (the name beside it, or the tile's name, says what it
 * is), and it sends no referrer to the site it loads from.
 */
export default function LinkIcon({ src, name, size = 'sm' }: { src: string | null; name: string; size?: 'sm' | 'md' }) {
  const look = sizes[size]
  const safe = src === null ? null : safeHttpUrl(src)
  const [failed, setFailed] = useState<string | null>(null)
  // An image that failed before the page woke up never fires onError, so a broken one is caught as it mounts
  const watch = useCallback(
    (img: HTMLImageElement | null) => {
      if (img && img.complete && img.naturalWidth === 0 && safe) setFailed(safe)
    },
    [safe],
  )

  if (safe && failed !== safe) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a plain img: an outside site's icon, from any host
      <img
        ref={watch}
        src={safe}
        alt=""
        width={look.px}
        height={look.px}
        referrerPolicy="no-referrer"
        onError={() => setFailed(safe)}
        className={`${look.img} shrink-0 object-contain`}
      />
    )
  }
  const letter = Array.from(name.trim())[0]?.toUpperCase() ?? ''
  return (
    <span
      aria-hidden="true"
      className={`flex ${look.letter} shrink-0 items-center justify-center rounded-full bg-gray-100 leading-none font-medium text-squarage-black/60`}
    >
      {letter}
    </span>
  )
}
