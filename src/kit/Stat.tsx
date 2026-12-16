/** One number with its label, and a quiet note under it. */
export default function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[13px] text-squarage-black/60">{label}</span>
      <span className="text-[28px] font-medium leading-tight text-squarage-black">{value}</span>
      {note !== undefined && <span className="text-[13px] text-squarage-black/60">{note}</span>}
    </div>
  )
}
