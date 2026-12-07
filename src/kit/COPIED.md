# Files copied from labs

Kit files taken from Squarage Labs (`~/code/labs`). Recopy them from labs rather than editing them here.

| File | Labs path | Copied | Changes |
|------|-----------|--------|---------|
| `Dialog.tsx` | `src/components/shared/Modal.tsx` | 2026-12-06 | changed: renamed Dialog; `backdrop` and `align` props dropped (no live scene behind an admin dialog); the frame is `role="dialog"` `aria-modal`, named by its title; focus moves into the frame on open and back to the opener on close, and Tab / Shift+Tab wrap inside the newest open dialog (focus trap); `onClose` is read from a latest-value ref and the open-dialog stack effect keys on `open` alone, so a re-render with a new inline `onClose` no longer moves a dialog to the top of the stack; the X is `type="button"`; adds `DialogBody` and `DialogActions` |
| `pillClasses.ts` | `src/components/shared/pill.ts` | 2026-12-06 | contents verbatim; file renamed, because `pill.ts` beside `Pill.tsx` makes `@/kit/Pill` resolve to the class strings on a case-insensitive disk (macOS) |
| `Popover.tsx` | `src/components/shared/Popover.tsx` | 2026-12-06 | verbatim. With `sheet={false}` it strips `lg:` from its classes at run time, so Tailwind never sees the plain forms: `src/app/globals.css` lists them in an `@source inline(...)` safelist. A new width passed to a Popover with `sheet={false}` must be added there too |
| `SectionLabel.tsx` | `src/components/shared/SectionLabel.tsx` | 2026-12-06 | changed: h3 → h2 |
| `Segmented.tsx` | `src/components/shared/Segmented.tsx` | 2026-12-06 | verbatim except its import: `./pill` → `./pillClasses` |
| `TextField.tsx` | `src/components/shared/TextField.tsx` | 2026-12-06 | look copied, behaviour our own: labs' input class string, but a plain controlled input with no debounce, a visible label and an error; the look and the label-and-error frame live in `Field.tsx`, shared with MoneyField, DateField and Select; adds an `autoComplete` prop, handed to the input (the login form's `username` and `current-password`) |
| `Toggle.tsx` | `src/components/shared/Toggle.tsx` | 2026-12-06 | changed: a `<button role="switch">` (keyboard operable) with a `rounded-full` track and thumb |
