'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

type Tone = 'ok' | 'danger'
type Toast = { id: number; message: string; tone: Tone }

/** How long a toast stays, in milliseconds. */
const STAY = 4000

const ToastContext = createContext<{ show: (message: string, tone?: Tone) => void } | null>(null)

/** Holds the page's toasts and draws them: pills at the bottom centre, each gone after 4 seconds. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const nextId = useRef(0)
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())

  // No timer outlives the provider
  useEffect(() => {
    const pending = timers.current
    return () => {
      pending.forEach(clearTimeout)
      pending.clear()
    }
  }, [])

  const show = useCallback((message: string, tone: Tone = 'ok') => {
    const id = nextId.current++
    setToasts((all) => [...all, { id, message, tone }])
    const timer = setTimeout(() => {
      timers.current.delete(timer)
      setToasts((all) => all.filter((t) => t.id !== id))
    }, STAY)
    timers.current.add(timer)
  }, [])

  const value = useMemo(() => ({ show }), [show])

  return (
    <ToastContext.Provider value={value}>
      {children}
      {/* Always present, so a screen reader is already listening when an ok toast arrives; danger toasts are alerts */}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-6 z-[60] flex flex-col items-center gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            role={t.tone === 'danger' ? 'alert' : undefined}
            className="animate-popIn flex items-center gap-2.5 rounded-full border border-gray-200 bg-white px-5 py-2.5 text-sm font-medium text-squarage-black shadow-[0_10px_30px_rgba(51,51,51,0.14)]"
          >
            <span
              aria-hidden="true"
              className={`h-2 w-2 shrink-0 rounded-full ${t.tone === 'danger' ? 'bg-squarage-red' : 'bg-squarage-green'}`}
            />
            {t.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}

/** Shows a short message at the bottom of the page. Needs a ToastProvider above it. */
export function useToast() {
  const context = useContext(ToastContext)
  if (!context) throw new Error('useToast needs a ToastProvider above it')
  return context
}
