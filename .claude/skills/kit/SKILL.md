---
name: kit
description: Use when building or changing any page, card, list, form or dialog, adding a part to src/kit, or when npm run check reports a kit rule violation
---

# The kit

Every visual part of the admin lives in `src/kit`. Pages assemble these parts and lay them out; they never style anything themselves. The old admin failed because every page built its own card and nothing lined up. This rule is what stops that.

## The rule

Outside the exempt files (`src/kit/`, `src/shell/Navigation.tsx`, `src/shell/AccountMenu.tsx`):

- Every class in a `className` is a layout class. Variant prefixes (`md:`, `hover:`, `[&>p]:`) and `!` marks are stripped first, so `hover:bg-gray-100` is still `bg-gray-100` and still refused.
- Layout classes are `flex`, `inline-flex`, `grid`, `block`, `inline-block`, `hidden`, `contents`, `relative`, `absolute`, `sticky`, `fixed`, `truncate`, `sr-only`, `grow`, `shrink`, and anything starting `flex-`, `grid-`, `col-`, `row-`, `gap-`, `space-`, `items-`, `justify-`, `self-`, `place-`, `content-`, `order-`, `basis-`, `grow-`, `shrink-`, the margins and paddings (`m-` `mx-` `my-` `mt-` `mr-` `mb-` `ml-` `p-` `px-` `py-` `pt-` `pr-` `pb-` `pl-`), `w-`, `h-`, `min-w-`, `min-h-`, `max-w-`, `max-h-`, `size-`, `inset-`, `top-`, `right-`, `bottom-`, `left-`, `z-`, `overflow-`, and their negatives (`-mt-2`).
- The raw elements `<button`, `<input`, `<select`, `<textarea` and `<table` are not used. `Button`, the fields and `List` are.

`npx tsx scripts/verify-kit-rule.ts` (also the last step of `npm run check`) walks `src/**/*.tsx`, skipping `*.test.tsx`, prints `file:line  found` for each violation and exits 1. The rule itself is `scripts/kitRule.ts`, pure, tested in `scripts/kitRule.test.ts`.

**When it complains:** use a kit part, or add a prop or a part to the kit. Never widen the class list or the exempt list. A missing part is added to `src/kit` with a demo on `/kit` (one of `src/kit/demos/*Demo.tsx`) and a test beside it, never built on a page. A page that needs words styled uses `Text`; a page that needs a box uses `Card`.

### What the script reads, and what it cannot see

It reads:

- `className="…"` and `className='…'`
- inside `className={…}`: quoted strings, template literals (their static parts, and the strings inside their `${…}` parts, nested templates included), and string arguments to the class helpers `cn`, `clsx`, `classNames`, `classnames`, `cx`, `twMerge`, `twJoin`, including inside conditionals, arrays and object keys

It does not see, so review must:

- the parts of an expression that are not strings: `${tone}` or `${classesFor(x)}` inside a template is skipped
- a `className` it cannot read: a bare variable, a property, or a call to any other function (`className={styles}`, `className={toneOf(x)}`). Strings inside such a call are not read either
- strings compared with `===`, `!==`, `==` or `!=` (they are values, not classes), and index keys like `map['key']`
- class strings built anywhere outside the `className` attribute, such as a constant at the top of the file
- props that take classes under another name: `Dialog`'s `width` and `height`, `Popover`'s `width`, `className` and `panelClassName`. Hand them layout classes only
- inline `style={…}`. Use it only for layout values the classes cannot express

It also matches `<button` and the rest anywhere in the file, comments and strings included. Write "button" without the angle bracket when talking about one.

## Headings

h1 is `PageHeader` (every page has exactly one). h2 is `SectionLabel` and a `Dialog`'s title. h3 is a `Card`'s title. h4 is a `List` group label. `Text` can render as `h2` or `h3` where a heading has no part of its own. Demos render no h1.

## The parts

Each is a default export of its own file, imported as `@/kit/<Name>`. There is no barrel. Props in one line; `?` is optional.

**Display**

- `Text`: words, the only way a page styles them. `as?: 'p' | 'span' | 'h2' | 'h3'`, `size?: 'sm' | 'md' | 'lg'`, `tone?: 'default' | 'muted' | 'danger' | 'green'`, `weight?: 'regular' | 'medium' | 'bold'`, `children`.
- `PageHeader`: the top of a page and its one h1. `title`, `actions?` (right side), `children?` (a quiet line beneath).
- `SectionLabel`: a section's h2 inside a page. `children`. Copied from labs.
- `Card`: a white rounded box. `title?` (h3), `href?` (the title links to the tool's full page), `action?` (right of the title), `children`. The parent places it.
- `Button`: a pill action. `variant?: 'primary' | 'secondary' | 'danger'` (default secondary), `type?: 'button' | 'submit'`, `href?` (renders a link), `disabled?`, `onClick?`, `children`. One `primary` per view.
- `Pill`: a small status tag. `tone?: 'neutral' | 'green' | 'orange' | 'red' | 'blue'`, `children`.
- `PersonChip`: an owner's initials badge and first name. `name: string | null` (null shows "Nobody").
- `Stat`: one number with its label. `label`, `value` (a formatted string), `note?`.
- `EmptyState`: what an empty list or card shows. `title`, `hint?`, `action?`.

**Inputs** (all controlled: every change is handed on at once)

- `TextField`: `label`, `value`, `onChange(text)`, `type?: 'text' | 'email' | 'password'`, `name?`, `placeholder?`, `required?`, `multiline?`, `hideLabel?`, `autoFocus?`, `autoComplete?`, `error?`.
- `MoneyField`: an amount in cents, shown as "$1,850" when not being edited. `label`, `cents: number | null`, `onChange(cents | null)`, `error?`. See the warning below.
- `DateField`: a day, with the browser's date input. `label`, `value: Day | null`, `onChange(day | null)`, `error?`.
- `Select`: one choice from a short list, with the browser's menu. `label`, `value: T | null`, `options: { value, label }[]`, `onChange(value | null)`, `placeholder?`, `error?`. The empty first option hands on null.
- `Segmented`: a green pill that glides between a few options. `label` (its accessible name), `options`, `value`, `onChange`, `compact?`, `className?` (layout only). Copied from labs.
- `Toggle`: an on/off switch with its label beside it. `checked`, `onChange(on)`, `label`.
- `CheckCircle`: the round tick box of a to-do. `checked`, `onChange(checked)`, `label` (for a screen reader), `disabled?`.
- `Field.tsx` (named exports `Field`, `controlProps`, `inputClass`): the label-and-error frame and the input look. For building new fields inside the kit only.

**Overlays**

- `Dialog`: a modal. `open`, `onClose`, `title?` (h2, names the dialog), `width?`, `height?`, `hideClose?`, `children`. Put fields in `DialogBody` and buttons in `DialogActions` (named exports of `@/kit/Dialog`). It traps Tab, hands focus back to the opener on close, and stacks: Escape and Tab belong to the newest open dialog only. Copied from labs, changed.
- `Menu`: a short list of actions behind a button. `trigger`, `label`, `align?: 'left' | 'right'`, `items: { label, href?, onSelect?, tone?: 'danger' }[]`. Escape closes the menu without closing a dialog around it.
- `Popover`: the anchored panel under `Menu`. Copied verbatim from labs; reach for `Menu` or `Dialog` first.
- `Tabs`: a page's views as links, so the tab is in the address. `label`, `tabs: { label, href }[]`, `current` (the href shown as current).
- `Toast`: `useToast().show(message, tone?: 'ok' | 'danger')`, a pill at the bottom for 4 seconds. Needs `ToastProvider` above it; the office layout already has one.

**List** (`@/kit/List`, the one list every tool uses)

`columns: { key, header?, width?, align?: 'left' | 'right', render(row) }[]`, `rows?` or `groups?: { key, label, rows, tone?: 'danger' }[]`, `rowKey(row)`, `rowHref?(row)`, `leading?(row)`, `showHeader?`, `dense?` (the Home card size), `empty: { title, hint? }`, `footer?`.

- It is one grid and every row is a subgrid, so columns line up across rows and groups whatever their content. `width` is a grid track; the first column defaults to `1fr`, the rest to `max-content`.
- A group with no rows is not drawn. With no rows at all it shows `EmptyState` from `empty`.
- With `rowHref` the whole row opens the page, and the first column is wrapped in that link: keep it plain content. Controls go in `leading` (a 28px slot, never inside the link, made for a `CheckCircle`) or in later columns.
- It has no hooks, so a server page can pass it render functions.

## Values

- Days are `Day` strings, `'YYYY-MM-DD'`, never `Date` (`src/kit/days.ts`). `todayInStudio()` is today in the studio's time zone (`America/Los_Angeles`), not the server's. `formatDay(day, today)` gives "Today", "Tomorrow", "Dec 13".
- Money is integer cents (`src/kit/money.ts`). `parseMoney(text)` reads "$1,850.50" exactly, or returns null. `formatMoney(cents, { cents?: 'auto' | 'always' })`.
- `initials(name)` is in `src/kit/format.ts`.

## MoneyField and forms

`MoneyField` hands on cents at every keystroke that parses. While the text cannot be read it keeps the last good amount and marks its input invalid (`setCustomValidity`). That only protects a real form submit. So a form holding a `MoneyField` must be a real `<form>`, without `noValidate`, submitted through `onSubmit`. Never save from a button's `onClick` beside the fields.

## Copied from labs

`src/kit/COPIED.md` lists every file taken from labs, its labs path and what changed. Recopy a verbatim file from labs rather than editing it here, and update the table when you do.
