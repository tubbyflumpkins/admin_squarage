/**
 * The pill language shared with the public site's Shelf Builder: round, thin gray outlines,
 * green for whatever is selected. Class strings only, so a <button>, <label> or <Link> can wear them.
 */

export const focusRing =
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-squarage-green';

/** A choice pill: green when active, outlined when not. `sm` is the one-line size the cards use. */
export function pillClass(active: boolean, size: 'sm' | 'md' = 'sm'): string {
  const pad = size === 'sm' ? 'px-3.5 py-1 text-[13px]' : 'px-4 py-2 text-sm';
  const look = active
    ? 'border-squarage-green bg-squarage-green text-white'
    : 'border-gray-300 bg-white text-squarage-black/80 hover:border-gray-400';
  return `rounded-full border font-medium transition-colors duration-200 ${pad} ${look} ${focusRing}`;
}

/** The quiet action (Save, Load, Cancel). */
export const secondaryPill = `rounded-full border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-squarage-black transition-colors duration-200 hover:border-gray-400 disabled:cursor-not-allowed disabled:text-gray-400 disabled:hover:border-gray-300 ${focusRing}`;

/** The one action a view is for. */
export const primaryPill = `rounded-full bg-squarage-green px-5 py-2 text-sm font-bold text-white transition-colors duration-200 hover:bg-squarage-green/90 disabled:cursor-not-allowed disabled:bg-gray-300 ${focusRing}`;

/** A small destructive or warning action: outlined, colours on hover. */
export const dangerPill = `rounded-full border border-gray-300 bg-white px-3.5 py-1 text-[13px] font-medium text-squarage-black/80 transition-colors duration-200 hover:border-squarage-red hover:text-squarage-red ${focusRing}`;
