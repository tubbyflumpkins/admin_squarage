'use client'

import { useCallback, useState } from 'react'
import { safeHttpUrl } from '@/lib/url'

/**
 * A link's small icon, such as a quick link's site icon: a 16px rounded image. With no `src`, a `src` that is
 * not http or https, or an image that fails to load, the name's first letter in a quiet circle. Decorative
 * (the name beside it says what it is), and it sends no referrer to the site it loads from.
 */
export default function LinkIcon({ src, name }: { src: string | null; name: string }) {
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
        width={16}
        height={16}
        referrerPolicy="no-referrer"
        onError={() => setFailed(safe)}
        className="h-4 w-4 shrink-0 rounded-[4px] object-contain"
      />
    )
  }
  const letter = Array.from(name.trim())[0]?.toUpperCase() ?? ''
  return (
    <span
      aria-hidden="true"
      className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-gray-100 text-[10px] leading-none font-medium text-squarage-black/60"
    >
      {letter}
    </span>
  )
}
