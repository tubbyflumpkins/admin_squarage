import { WORDMARK_HEIGHT, WORDMARK_PATH, WORDMARK_WIDTH } from './wordmarkArt'

export { WORDMARK_HEIGHT, WORDMARK_WIDTH }

/**
 * The studio's Small logo, from labs' brand assets: "Squarage Studio" on one line in the brand green, no tiles.
 * The logo of the pages a customer opens (the pay page). One picture of outlines, so it needs no font, and a
 * screen reader hears its name once. 320 px wide, about the weight of the bar's tiles, and never wider than the
 * column it sits in (a narrow phone); its height follows its own shape. Server-safe: no hooks.
 */
export default function Wordmark() {
  return (
    <svg role="img" aria-label="Squarage Studio" viewBox={`0 0 ${WORDMARK_WIDTH} ${WORDMARK_HEIGHT}`} className="block h-auto w-80 max-w-full fill-squarage-green">
      <path d={WORDMARK_PATH} fillRule="nonzero" />
    </svg>
  )
}
