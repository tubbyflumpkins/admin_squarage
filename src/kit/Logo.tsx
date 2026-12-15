'use client'

import { useCallback, useState } from 'react'
import AnimatedLogo, { hasAnimatedThisPageLoad, skipAnimation } from './AnimatedLogo'

/**
 * Labs' logo with "Admin" in place of "Labs", as labs' bar draws it: the green tiles roll in, then the word
 * fades in. `still` shows it finished at once, as labs' login page does. A screen reader hears "Squarage Admin".
 * `word` "Squarage" writes the studio's name beside the tiles instead, on the pages a customer opens (under them
 * where both do not fit, as on a phone); a screen reader hears it once, from the tiles.
 */
export default function Logo({ instanceId, still = false, word = 'Admin' }: { instanceId: string; still?: boolean; word?: 'Admin' | 'Squarage' }) {
  // Labs' login page calls this as its module loads; here it waits for the browser, so the server never keeps it
  if (still && !hasAnimatedThisPageLoad && typeof window !== 'undefined') skipAnimation()
  const [wordVisible, setWordVisible] = useState(hasAnimatedThisPageLoad)
  const handleLogoComplete = useCallback(() => setWordVisible(true), [])
  // The studio's name may sit under the tiles where the two do not fit side by side (a phone); the bar's never wraps
  return (
    <span className={word === 'Squarage' ? 'flex flex-wrap items-end justify-center gap-x-2 gap-y-3' : 'flex items-end gap-2'}>
      <AnimatedLogo className="h-[28px]" instanceId={instanceId} onAnimationComplete={handleLogoComplete} />
      <span
        className="text-[39px] leading-none font-black text-squarage-green transition-opacity duration-500 motion-reduce:transition-none"
        style={{ opacity: still || wordVisible ? 1 : 0, marginBottom: '-0.18em' }}
        // The tiles are already named "Squarage": the name written out is not said twice
        aria-hidden={word === 'Squarage' || undefined}
      >
        {word}
      </span>
    </span>
  )
}
