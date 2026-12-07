'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { focusRing } from './pillClasses';

interface DialogProps {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  children: ReactNode;
  /** Tailwind width classes for the modal frame, e.g. `w-[min(92vw,440px)]`. */
  width?: string;
  /** Optional fixed height classes for taller modals like preset editors. */
  height?: string;
  /** When true, hides the built-in close button (X). */
  hideClose?: boolean;
}

/** The modals open right now, oldest first: only the newest answers Escape, so a picker over a form closes alone. */
const openModals: symbol[] = [];

/** The page's own overflow, kept while any dialog has the page's scroll locked. */
let pageOverflow = '';

/** The first dialog to open locks the page's scroll; the last to close gives it back as it was. */
function lockPage() {
  if (openModals.length === 0) {
    pageOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
}
function unlockPage() {
  if (openModals.length === 0) document.body.style.overflow = pageOverflow;
}

/**
 * Standard center-screen modal with backdrop blur, rounded corners,
 * and soft shadow. No hard section dividers: children control their
 * own spacing for a modern look. Rendered into document.body, so a
 * modal opened from inside a card (whose backdrop blur would otherwise
 * contain a fixed overlay) still covers the page.
 */
export default function Dialog({
  open,
  onClose,
  title,
  children,
  width = 'w-[min(92vw,440px)]',
  height,
  hideClose,
}: DialogProps) {
  const titleId = useId();

  // A portal needs the document: mount into it after the first render
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const frameRef = useRef<HTMLDivElement>(null);

  // The latest onClose, read when a key is pressed, so the stack effect below runs only when `open`
  // changes: a parent re-rendering with a new inline onClose must not move its dialog to the top
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const token = Symbol('modal');
    lockPage();
    openModals.push(token);
    const onKey = (e: KeyboardEvent) => {
      if (openModals[openModals.length - 1] !== token) return;
      if (e.key === 'Escape') onCloseRef.current();
      else if (e.key === 'Tab' && frameRef.current) trapTab(e, frameRef.current);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      const at = openModals.indexOf(token);
      if (at >= 0) openModals.splice(at, 1);
      unlockPage();
    };
  }, [open]);

  // Keyboard focus moves into the dialog when it opens (unless a field in it took focus) and back to the
  // opener when it closes. The opener is noted in state as `open` turns true, during that render, so it
  // is read before a field's autoFocus can move focus (React's "adjust state when a prop changes").
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  if (open && opener === null && typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
    setOpener(document.activeElement);
  } else if (!open && opener !== null) {
    setOpener(null);
  }
  useEffect(() => {
    if (!open || !mounted) return;
    if (frameRef.current && !frameRef.current.contains(document.activeElement)) frameRef.current.focus();
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, [open, mounted, opener]);

  // A press that starts inside (selecting a field's text) and is let go over the backdrop is not a click outside;
  // only a press that starts and ends on the backdrop closes the dialog
  const pressedBackdrop = useRef(false);

  if (!open || !mounted) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-squarage-black/20 backdrop-blur-md animate-fadeIn p-4"
      onPointerDown={(e) => {
        pressedBackdrop.current = e.target === e.currentTarget;
      }}
      // A press that starts on the backdrop and is let go inside is not one either: its click lands on the
      // backdrop (the nearest element holding both ends), so where it was let go is noted here
      onPointerUp={(e) => {
        if (e.target !== e.currentTarget) pressedBackdrop.current = false;
      }}
      onClick={(e) => {
        const outside = pressedBackdrop.current && e.target === e.currentTarget;
        pressedBackdrop.current = false;
        if (outside) onClose();
      }}
    >
      <div
        ref={frameRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        className={`relative bg-cream rounded-3xl shadow-2xl shadow-squarage-black/20 animate-popIn flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden outline-none ${width} ${height ?? ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        {(title || !hideClose) && (
          <div className="px-7 pt-6 pb-2 flex shrink-0 items-start justify-between gap-3">
            {title ? (
              <h2 id={titleId} className="text-[22px] font-bold tracking-[0.01em] text-squarage-black leading-tight">
                {title}
              </h2>
            ) : (
              <span />
            )}
            {!hideClose && (
              <button
                type="button"
                onClick={onClose}
                className={`w-9 h-9 rounded-full flex items-center justify-center text-squarage-black/40 hover:text-squarage-black hover:bg-squarage-black/5 transition-colors text-[22px] shrink-0 -mr-1 -mt-1 ${focusRing}`}
                aria-label="Close"
              >
                &times;
              </button>
            )}
          </div>
        )}
        {/* The body scrolls between the title and the actions. A form around DialogBody and DialogActions is
            this wrapper's child, so it is made a column too */}
        <div className="flex min-h-0 flex-1 flex-col [&>form]:flex [&>form]:min-h-0 [&>form]:flex-1 [&>form]:flex-col">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Tab past the last control comes round to the first, Shift+Tab before the first to the last: the page behind is never reached. */
function trapTab(e: KeyboardEvent, frame: HTMLElement) {
  const all = Array.from(frame.querySelectorAll<HTMLElement>(FOCUSABLE));
  if (all.length === 0) {
    e.preventDefault();
    frame.focus();
    return;
  }
  const first = all[0];
  const last = all[all.length - 1];
  const at = document.activeElement;
  const inside = at instanceof Node && frame.contains(at) && at !== frame;
  if (e.shiftKey && (!inside || at === first)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (!inside || at === last)) {
    e.preventDefault();
    first.focus();
  }
}

/** A dialog's fields, stacked, inset to line up with its title. Scrolls when the dialog is taller than the screen. */
export function DialogBody({ children }: { children: ReactNode }) {
  return <div className="min-h-0 overflow-y-auto px-7 pb-2 flex flex-col gap-4">{children}</div>;
}

/** A dialog's buttons, right-aligned along its foot. */
export function DialogActions({ children }: { children: ReactNode }) {
  return <div className="shrink-0 px-7 pt-4 pb-6 flex items-center justify-end gap-2">{children}</div>;
}
