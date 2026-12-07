/** What a page shows while it loads: one quiet line, centred. */
export default function Loading({ label = 'Loading' }: { label?: string }) {
  return (
    <p role="status" className="py-16 text-center text-[13px] text-squarage-black/50 motion-safe:animate-pulse">
      {label}
    </p>
  )
}
