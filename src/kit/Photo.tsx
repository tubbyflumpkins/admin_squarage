'use client'

import { getImageProps } from 'next/image'
import { useCallback, useState } from 'react'
import { safeHttpUrl } from '@/lib/url'
import { optimizable, photoHostOf } from './photoHost'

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
 * What the `<img>` loads. A photo in our store (`optimizable`: exactly NEXT_PUBLIC_PHOTO_HOST, under `/catalog/`)
 * through Next's image optimizer: a srcset of the widths it serves, the browser picking one by `sizes`, so a 4.8 MB
 * original reaches the page as a few dozen KB of WebP. Any other address as it is.
 */
function sourcesOf(src: string, sizes: string): { sizes?: string; srcSet?: string; src: string } {
  if (!optimizable(src, photoHostOf(process.env.NEXT_PUBLIC_PHOTO_HOST))) return { src }
  let props: ReturnType<typeof getImageProps>['props']
  try {
    props = getImageProps({ src, alt: '', fill: true, sizes }).props
  } catch {
    // next/image refuses a host its config does not name (in development: a dev server that read
    // NEXT_PUBLIC_PHOTO_HOST after next.config.ts). As it is, then: slower, never a broken page
    return { src }
  }
  // sizes and srcset before src, as next/image orders them: a browser that reads src first may fetch it as well
  return { sizes: props.sizes, srcSet: props.srcSet, src: props.src }
}

/**
 * A photo filling its width at a fixed shape: `square` (the default), `portrait` (4:5) or `wide` (3:2). `cover`
 * crops it to the shape; `contain` fits all of it, for a line drawing. A plain lazy `<img>` that sends no referrer;
 * `src` is loaded only when it is http, https or a path on this site. With none, a refused one, or one that fails
 * to load (caught on mount too, for one that failed before the page woke up), a quiet gray box with no icon. The
 * box is named by `alt`; an empty `alt` is decorative. `sizes` says about how wide it is drawn (a CSS `sizes`
 * value, `16rem` by default: a grid tile), so a photo from our store is fetched no larger than that needs. If the
 * optimizer fails it (402 past the plan's limit, a 5xx, its fetch timing out), the plain address is tried once
 * before the gray box.
 */
export default function Photo({
  src,
  alt,
  ratio = 'square',
  fit = 'cover',
  rounded = true,
  sizes = '16rem',
}: {
  src: string | null
  alt: string
  ratio?: 'square' | 'portrait' | 'wide'
  fit?: 'cover' | 'contain'
  rounded?: boolean
  sizes?: string
}) {
  const safe = photoUrl(src)
  // How far this address has fallen back: the optimizer's sources first, then (only for those) the plain address,
  // then the gray box. Each address moves at most twice; a new address starts over.
  const [fallen, setFallen] = useState<{ src: string; step: 'plain' | 'failed' } | null>(null)
  const step = safe === null ? 'failed' : fallen?.src === safe ? fallen.step : 'optimized'
  const sources = safe === null || step !== 'optimized' ? { src: safe ?? '' } : sourcesOf(safe, sizes)
  const optimized = sources.src !== safe
  const fail = useCallback(() => {
    if (safe === null) return
    setFallen((now) => {
      const at = now?.src === safe ? now.step : 'optimized'
      return { src: safe, step: at === 'optimized' && optimized ? 'plain' : 'failed' }
    })
  }, [safe, optimized])
  const watch = useCallback(
    (img: HTMLImageElement | null) => {
      if (!img || !img.complete || img.naturalWidth !== 0) return
      // A drawing with no size of its own (an SVG with only a viewBox) loads with a natural width of 0 too:
      // decode() tells it from a broken image, rejecting only for the broken one. It answers later: by then the
      // image may have loaded after all, or left the page, and only one still there, loaded and widthless falls back
      if (typeof img.decode === 'function') {
        img.decode().catch(() => {
          if (img.isConnected && img.complete && img.naturalWidth === 0) fail()
        })
      } else fail()
    },
    [fail],
  )
  const shown = safe !== null && step !== 'failed'
  const frame = `relative block w-full overflow-hidden bg-squarage-black/[0.04] ${ratios[ratio]}${rounded ? ' rounded-xl' : ''}`

  if (!shown) {
    return alt === '' ? <span aria-hidden="true" className={frame} /> : <span role="img" aria-label={alt} className={frame} />
  }
  return (
    <span className={frame}>
      {/* eslint-disable-next-line @next/next/no-img-element -- a plain img; a store photo's sources come from getImageProps */}
      <img
        key={step}
        ref={watch}
        {...sources}
        alt={alt}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={fail}
        className={`absolute inset-0 size-full ${fits[fit]}`}
      />
    </span>
  )
}
