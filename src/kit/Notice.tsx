import type { ReactNode } from 'react'

// danger is announced at once, ok ("Saved.") politely, a neutral note not at all
const roles = { danger: 'alert', ok: 'status', neutral: undefined } as const

const tones = {
  danger: 'border-squarage-red/25 bg-squarage-red/5 text-squarage-red',
  ok: 'border-squarage-green/25 bg-squarage-green/5 text-squarage-green',
  neutral: 'border-gray-200 bg-white text-squarage-black/70',
}

/** The message a form shows above its buttons: what went wrong, what worked, or a plain note. A danger one is announced at once, an ok one politely. */
export default function Notice({ tone, children }: { tone: 'danger' | 'ok' | 'neutral'; children: ReactNode }) {
  return (
    <div role={roles[tone]} className={`rounded-xl border px-4 py-3 text-[13px] font-medium ${tones[tone]}`}>
      {children}
    </div>
  )
}
