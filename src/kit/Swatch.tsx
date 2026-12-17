const sizes = { sm: 'size-3.5', md: 'size-[18px]' }

// A colour as it is stored: #rgb or #rrggbb, nothing else (never a name, a function or a url)
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i
// A picture on this site: one slash at the start, then plain path characters only (no quote, bracket or space)
const SITE_PICTURE = /^\/(?!\/)[A-Za-z0-9_\-./]+$/

/**
 * A round splotch of a real colour, drawn beside the colour's name: a product's Blue, a chair's Merlot. `colour`
 * is a hex value (`#01BAD5`); `image` is a small picture on this site for a finish with no flat colour (a wood).
 * A thin line rings it, so white shows on a white card. With neither, or with a value that is not a hex colour or
 * a path on this site, a pale empty ring: the caller says "No colour on file" beside it. Decorative: the name
 * beside it says what it is. No hooks.
 */
export default function Swatch({ colour = null, image = null, size = 'md' }: { colour?: string | null; image?: string | null; size?: 'sm' | 'md' }) {
  const shape = `inline-block shrink-0 rounded-full align-middle ${sizes[size]}`
  if (colour !== null && HEX.test(colour)) {
    return <span aria-hidden="true" data-swatch="colour" className={`${shape} border border-squarage-black/15`} style={{ backgroundColor: colour }} />
  }
  if (image !== null && SITE_PICTURE.test(image)) {
    return (
      <span aria-hidden="true" data-swatch="image" className={`${shape} border border-squarage-black/15 bg-cover bg-center`} style={{ backgroundImage: `url("${image}")` }} />
    )
  }
  return <span aria-hidden="true" data-swatch="none" className={`${shape} border-2 border-gray-200 bg-white`} />
}
