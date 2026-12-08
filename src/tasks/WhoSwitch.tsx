'use client'

import { useRouter } from 'next/navigation'
import Segmented from '@/kit/Segmented'

type Who = 'mine' | 'everyone'
const options = [
  { value: 'mine' as const, label: 'Mine' },
  { value: 'everyone' as const, label: 'Everyone' },
]

/**
 * Mine or Everyone, kept in the address of the page it is on (`?who=everyone`; Mine is the plain `path`). Home
 * and /tasks both use it.
 */
export default function WhoSwitch({ who, path }: { who: Who; path: '/' | '/tasks' }) {
  const router = useRouter()
  return (
    <Segmented
      label="Whose tasks"
      compact
      options={options}
      value={who}
      onChange={(next) => router.push(next === 'everyone' ? `${path}?who=everyone` : path)}
    />
  )
}
