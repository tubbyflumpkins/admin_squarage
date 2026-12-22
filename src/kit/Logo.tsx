'use client'

import { useCallback, useState } from 'react'
import AnimatedLogo, { hasAnimatedThisPageLoad } from './AnimatedLogo'

/**
 * Labs' logo with "Admin" in place of "Labs", as labs' bar draws it: the green tiles roll in, then the word
 * fades in. `still` shows it finished at once, as labs' login page does. A screen reader hears "Squarage Admin".
 * The office's logo only: a page a customer opens draws `Wordmark`, the studio's Small logo.
 */
export default function Logo({ instanceId, still = false }: { instanceId: string; still?: boolean }) {
  const [wordVisible, setWordVisible] = useState(hasAnimatedThisPageLoad)
  const handleLogoComplete = useCallback(() => setWordVisible(true), [])
  return (
    <span className="flex items-end gap-2">
      <AnimatedLogo className="h-[28px]" instanceId={instanceId} still={still} onAnimationComplete={handleLogoComplete} />
      <span
        className="text-[39px] leading-none font-black text-squarage-green transition-opacity duration-500 motion-reduce:transition-none"
        style={{ opacity: still || wordVisible ? 1 : 0, marginBottom: '-0.18em' }}
      >
        Admin
      </span>
    </span>
  )
}
