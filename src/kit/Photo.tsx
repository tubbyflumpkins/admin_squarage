'use client'

import { useCallback, useState } from 'react'
import { safeHttpUrl } from '@/lib/url'

const ratios = { square: 'aspect-square', portrait: 'aspect-[4/5]', wide: 'aspect-[3/2]' }
const fits = { cover: 'object-cover', contain: 'object-contain' }

// A path on this site: one slash at the start (not `//`, another host; not `/\`, which a browser reads as `//`),
// no backslash anywhere and nothing unprintable
const SITE_PATH = /^\/(?![/\\])[^\\\u0000-\u001f\u007f]*$/

// A photo's address is stored, never typed: a bare `images/a.png` is not taken for the host `images`
const HTTP_SCHEME = /^https?:/i

/** The address to load, or null: an http or https one through `safeHttpUrl`, or a path on this site. */
function photoUrl(src: string | null): string | null {
  if (src === null) return null
  const trimmed = src.trim()
  if (SITE_PATH.test(trimmed)) return trimmed
  return HTTP_SCHEME.test(trimmed) ? safeHttpUrl(trimmed) : null
}

/**
 * A photo filling its width at a fixed shape: `square` (the default), `portrait` (4:5) or `wide` (3:2). `cover`
 * crops it to the shape; `contain` fits all of it, for a line drawing. A plain lazy `<img>` that sends no referrer;
 * `src` is loaded only when it is http, https or a path on this site. With none, a refused one, or one that fails
 * to load (caught on mount too, for one that failed before the page woke up), a quiet gray box with no icon. The
 * box is named by `alt`; an empty `alt` is decorative.
 */
export default function Photo({
  src,
  alt,
  ratio = 'square',
  fit = 'cover',
  rounded = true,
}: {
  src: string | null
  alt: string
  ratio?: 'square' | 'portrait' | 'wide'
  fit?: 'cover' | 'contain'
  rounded?: boolean
}) {
  const safe = photoUrl(src)
  const [failed, setFailed] = useState<string | null>(null)
  const watch = useCallback(
    (img: HTMLImageElement | null) => {
      if (!img || !safe || !img.complete || img.naturalWidth !== 0) return
      // A drawing with no size of its own (an SVG with only a viewBox) loads with a natural width of 0 too:
      // decode() tells it from a broken image, rejecting only for the broken one
      if (typeof img.decode === 'function') img.decode().catch(() => setFailed(safe))
      else setFailed(safe)
    },
    [safe],
  )
  const shown = safe !== null && failed !== safe
  const frame = `relative block w-full overflow-hidden bg-squarage-black/[0.04] ${ratios[ratio]}${rounded ? ' rounded-xl' : ''}`

  if (!shown) {
    return alt === '' ? <span aria-hidden="true" className={frame} /> : <span role="img" aria-label={alt} className={frame} />
  }
  return (
    <span className={frame}>
      {/* eslint-disable-next-line @next/next/no-img-element -- a plain img: the Blob store, labs or this site, never the optimizer */}
      <img
        ref={watch}
        src={safe}
        alt={alt}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(safe)}
        className={`absolute inset-0 size-full ${fits[fit]}`}
      />
    </span>
  )
}
