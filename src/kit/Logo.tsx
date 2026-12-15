'use client'

import { useCallback, useState } from 'react'
import AnimatedLogo, { hasAnimatedThisPageLoad, skipAnimation } from './AnimatedLogo'

/**
 * Labs' logo with "Admin" in place of "Labs", as labs' bar draws it: the green tiles roll in, then the word
 * fades in. `still` shows it finished at once, as labs' login page does. A screen reader hears "Squarage Admin".
 * `admin` false draws the studio's tiles alone, read as "Squarage": the pages a customer opens.
 */
export default function Logo({ instanceId, still = false, admin = true }: { instanceId: string; still?: boolean; admin?: boolean }) {
  // Labs' login page calls this as its module loads; here it waits for the browser, so the server never keeps it
  if (still && !hasAnimatedThisPageLoad && typeof window !== 'undefined') skipAnimation()
  const [wordVisible, setWordVisible] = useState(hasAnimatedThisPageLoad)
  const handleLogoComplete = useCallback(() => setWordVisible(true), [])
  if (!admin) return <AnimatedLogo className="h-[28px]" instanceId={instanceId} />
  return (
    <span className="flex items-end gap-2">
      <AnimatedLogo className="h-[28px]" instanceId={instanceId} onAnimationComplete={handleLogoComplete} />
      <span
        className="text-[39px] leading-none font-black text-squarage-green transition-opacity duration-500 motion-reduce:transition-none"
        style={{ opacity: still || wordVisible ? 1 : 0, marginBottom: '-0.18em' }}
      >
        Admin
      </span>
    </span>
  )
}
