'use client';

import { focusRing } from './pillClasses';

interface SegmentedProps<T extends string> {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  /** Small, for a secondary choice (units, tabs). */
  compact?: boolean;
  /** Accessible name for the group. */
  label: string;
  className?: string;
}

/** The site's segmented pill: one green selection that glides between the options. */
export default function Segmented<T extends string>({ options, value, onChange, compact = false, label, className = '' }: SegmentedProps<T>) {
  const active = options.findIndex((o) => o.value === value);
  return (
    <div
      role="group"
      aria-label={label}
      className={`relative grid rounded-full bg-squarage-black/[0.06] p-1 ${compact ? 'w-max' : 'w-full'} ${className}`}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-y-1 left-1 transition-transform duration-200 ease-out motion-reduce:transition-none ${active < 0 ? 'opacity-0' : ''}`}
        style={{ width: `calc((100% - 0.5rem) / ${options.length})`, transform: `translateX(${Math.max(0, active) * 100}%)` }}
      >
        <div className="h-full w-full rounded-full bg-squarage-green shadow-sm" />
      </div>
      {options.map((option, index) => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          aria-pressed={index === active}
          className={`relative z-10 truncate rounded-full font-medium transition-colors duration-200 ${focusRing} ${
            compact ? 'px-3 py-1 text-[13px]' : 'px-2 py-2 text-sm'
          } ${index === active ? 'text-white' : 'text-squarage-black/70 hover:text-squarage-black'}`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
