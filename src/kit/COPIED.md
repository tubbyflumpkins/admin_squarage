# Files copied from labs

Kit files taken from Squarage Labs (`~/code/labs`). Recopy them from labs rather than editing them here.

| File | Labs path | Copied | Changes |
|------|-----------|--------|---------|
| `pillClasses.ts` | `src/components/shared/pill.ts` | 2026-12-06 | contents verbatim; file renamed, because `pill.ts` beside `Pill.tsx` makes `@/kit/Pill` resolve to the class strings on a case-insensitive disk (macOS) |
| `SectionLabel.tsx` | `src/components/shared/SectionLabel.tsx` | 2026-12-06 | changed: h3 → h2 |
| `Segmented.tsx` | `src/components/shared/Segmented.tsx` | 2026-12-06 | verbatim except its import: `./pill` → `./pillClasses` |
| `TextField.tsx` | `src/components/shared/TextField.tsx` | 2026-12-06 | look copied, behaviour our own: labs' input class string, but a plain controlled input with no debounce, a visible label and an error; the look and the label-and-error frame live in `Field.tsx`, shared with MoneyField, DateField and Select |
| `Toggle.tsx` | `src/components/shared/Toggle.tsx` | 2026-12-06 | changed: a `<button role="switch">` (keyboard operable) with a `rounded-full` track and thumb |
