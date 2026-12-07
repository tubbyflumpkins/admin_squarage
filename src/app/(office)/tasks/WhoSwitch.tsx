'use client'

import { useRouter } from 'next/navigation'
import Segmented from '@/kit/Segmented'

type Who = 'mine' | 'everyone'
const options = [
  { value: 'mine' as const, label: 'Mine' },
  { value: 'everyone' as const, label: 'Everyone' },
]

/** Mine or Everyone, kept in the address (`?who=everyone`; Mine is the plain /tasks). */
export default function WhoSwitch({ who }: { who: Who }) {
  const router = useRouter()
  return (
    <Segmented
      label="Whose tasks"
      compact
      options={options}
      value={who}
      onChange={(next) => router.push(next === 'everyone' ? '/tasks?who=everyone' : '/tasks')}
    />
  )
}
