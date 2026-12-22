'use client';

import { useEffect, useRef, type ReactNode } from 'react';

interface PopoverProps {
  open: boolean;
  onClose: () => void;
  /** The button that opens it; the panel is anchored to this. */
  trigger: ReactNode;
  /** Which way the panel opens from the trigger on large screens. */
  side?: 'up' | 'down';
  /** Which edge of the trigger the panel lines up with on large screens. */
  align?: 'left' | 'right';
  /** Panel width classes on large screens (e.g. `lg:w-[380px]`). Defaults to the trigger's width. */
  width?: string;
  /** Below `lg` the panel is a bottom sheet over a scrim instead of an anchored panel. */
  sheet?: boolean;
  panelClassName?: string;
  className?: string;
  /** The panel's role: a dialog, unless it only holds something that names itself (a menu), then null. */
  panelRole?: 'dialog' | null;
  children: ReactNode;
}

/**
 * A panel anchored to its trigger: click outside or Escape closes it. The trigger lives inside so
 * a click on it never counts as outside. On a phone (`sheet`) it rises from the bottom instead.
 */
export default function Popover({
  open,
  onClose,
  trigger,
  side = 'down',
  align = 'right',
  width = 'lg:w-full',
  sheet = true,
  panelClassName = '',
  className = '',
  panelRole = 'dialog',
  children,
}: PopoverProps) {
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  const anchored = `lg:absolute lg:z-50 lg:inset-x-auto ${side === 'up' ? 'lg:bottom-full lg:top-auto lg:mb-2' : 'lg:top-full lg:bottom-auto lg:mt-2'} ${
    align === 'right' ? 'lg:right-0' : 'lg:left-0'
  } ${width} lg:rounded-2xl`;
  const panel = sheet
    ? `fixed inset-x-0 bottom-0 z-50 max-h-[78dvh] rounded-t-2xl ${anchored}`
    : `absolute z-50 ${anchored.replace(/lg:/g, '')}`;

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      {trigger}
      {open && (
        <>
          {sheet && <div className="fixed inset-0 z-40 bg-squarage-black/20 lg:hidden" aria-hidden="true" onClick={onClose} />}
          <div
            role={panelRole ?? undefined}
            className={`${panel} flex flex-col overflow-hidden border border-gray-200 bg-white shadow-[0_20px_60px_rgba(51,51,51,0.18)] animate-popIn ${panelClassName}`}
          >
            {children}
          </div>
        </>
      )}
    </div>
  );
}
