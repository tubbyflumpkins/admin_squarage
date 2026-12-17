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
- `inset-ring*`, `inset-shadow*`, `content-[…]` and `content-(…)` look like layout but are not.
- The raw elements `<button`, `<input`, `<select`, `<textarea` and `<table` are not used. `Button`, the fields and `List` are. Nor is a `<style` element or `dangerouslySetInnerHTML`: a page has no styles or markup the rule cannot read.
- `style={{…}}` sets layout keys only: `width`, `height`, `minWidth`, `maxWidth`, `minHeight`, `maxHeight`, `gridTemplateColumns`, `gridTemplateRows`, `gridColumn`, `gridRow`, `gap`, `flex`, `flexBasis`, `order`, `top`, `right`, `bottom`, `left`.
- No class constants: a string anywhere in a `.ts` or `.tsx` file that reads as a class list is a violation even outside a `className`. It needs two tokens shaped like real classes, at least one of them decoration (`bg-`, `text-`, `rounded`, `border`, `shadow`, `font-`, `ring`, `opacity-`, `tracking-`, `leading-`, `underline`, `italic`, `uppercase`, `divide-`, `outline`, `fill-`, `stroke-`). Real-class shape: a variant (`md:`, `hover:`, `data-[state=open]:`, `group-hover/item:`, `[&>p]:`, `*:`), a hyphen, a bracket or a slash (`text-sm`, `w-[3px]`, `bg-black/5`). A bare class that is also a word (`border`, `ring`, `shadow`, `outline`, `italic`, `underline`, `uppercase`, `rounded`, `flex`, `hidden`) counts only when every token in the string is a class, so `'shadow border'` is caught and `'thin border around the ring'` is not.
- No stylesheet but `src/app/globals.css`: any other `.css` file under `src/`, a CSS module included, is a violation.
- One named exemption: a file named `*.email.ts` is an email template (HTML for mail clients, never rendered in the app): its markup is not scanned for classes, elements or styles.
  It holds template strings only, never a component, and may not live under `src/app` (refused there). The rule refuses in it any import (a statement, `import type` included, or a dynamic `import(…)`), a re-export (`export … from`, `export type` included), `require(…)`, `createElement`, `className` and `dangerouslySetInnerHTML`, anywhere in the file, strings included. HTML's own `class=` and `style=` are fine; so is the word "import" in prose, but not at the start of a line.

`npx tsx scripts/verify-kit-rule.ts` walks every file under `src/` (the `.ts` and `.tsx` ones, skipping `*.test.*` and `.d.ts`, and every `.css`), prints `file:line  found` for each violation and exits 1. It runs in `npm run check` and before `next build` in `npm run build`, so a break stops the build. The rule itself is `scripts/kitRule.ts`, pure, tested in `scripts/kitRule.test.ts`.

**When it complains:** use a kit part, or add a prop or a part to the kit. Never widen the class list or the exempt list. A missing part is added to `src/kit` with a demo on `/kit` (one of `src/kit/demos/*Demo.tsx`) and a test beside it, never built on a page. A page that needs words styled uses `Text`; a page that needs a box uses `Card`.

### What the script reads, and what it cannot see

It reads:

- `className="…"` and `className='…'`
- inside `className={…}`: quoted strings, template literals (their static parts, and the strings inside their `${…}` parts, nested templates included), and string arguments to the class helpers `cn`, `clsx`, `classNames`, `classnames`, `cx`, `twMerge`, `twJoin`, including inside conditionals, arrays and object keys
- the keys of an object literal written straight into `style={{…}}`, quoted or shorthand
- every other string literal and template in the file, comments and regular expressions skipped, for class constants
- `<style` and `dangerouslySetInnerHTML` anywhere in the file
- the path of every `.css` file under `src/`

It does not see, so review must:

- the parts of an expression that are not strings: `${tone}` or `${classesFor(x)}` inside a template is skipped
- a `className` it cannot read: a bare variable, a property, or a call to any other function (`className={styles}`, `className={toneOf(x)}`). Strings inside such a call are not read either
- strings compared with `===`, `!==`, `==` or `!=` (they are values, not classes), and index keys like `map['key']`
- a class constant of one class (`'rounded'`), or of layout classes only, or whose decoration is none of the listed prefixes (`'flex size-4 animate-spin'`), or built up from pieces (`'bg-' + tone`), or of bare words mixed with prose (`'a shadow border'`)
- a `style` it cannot read: a variable (`style={box}`), a spread (`{...base}`), a computed key
- props that take classes under another name: `Dialog`'s `width` and `height`, `Popover`'s `width`, `className` and `panelClassName`. Hand them layout classes only
- the string scan is a light tokenizer, not a parser: an apostrophe in JSX text (`Don't`) or an unusual regular expression can make it skip or misread the strings after it on the page. Write `&apos;` in JSX text

It can still raise a false alarm, which stops the build: a string of hyphenated words where one starts like decoration (`'text-only follow-up'`), or a lower-case phrase made only of class words (`'shadow outline'`). Reword it, or move the words into JSX text.

It also matches `<button` and the rest anywhere in the file, comments and strings included. Write "button" without the angle bracket when talking about one.

## Headings

h1 is `PageHeader` (every page has exactly one). h2 is `SectionLabel` and a `Dialog`'s title. h3 is a `Card`'s title. h4 is a `List` group label. `Text` can render as `h2` or `h3` where a heading has no part of its own. Demos render no h1.

## The parts

Each is a default export of its own file, imported as `@/kit/<Name>`. There is no barrel. Props in one line; `?` is optional.

**Display**

- `Logo`: labs' rolling green tiles and "Admin", read as "Squarage Admin". `instanceId` (unique on the page), `still?` (shown finished, as on the login page; it also stops the bar's logo rolling on that page load), `word?: 'Admin' | 'Squarage'` ("Admin" by default; "Squarage" writes the studio's name beside the tiles, heard once: the customer's pay page). Rolls once a page load; with reduced motion it shows at once. Wraps `AnimatedLogo`, copied verbatim from labs (named exports `hasAnimatedThisPageLoad`, `skipAnimation`); reach for `Logo`.
- `Text`: words, the only way a page styles them. `as?: 'p' | 'span' | 'h2' | 'h3'`, `size?: 'sm' | 'md' | 'lg'`, `tone?: 'default' | 'muted' | 'danger' | 'green'`, `weight?: 'regular' | 'medium' | 'bold'`, `numeric?` (figures in even columns, for amounts and counts), `children`.
- `TextLink`: a link in words, such as a list's "Done (14)": quiet, green on hover, the focus ring. `href`, `tone?: 'muted' | 'default'` (muted by default), `external?` (an address outside the app, such as a project's link: a plain link in a new tab with `rel="noopener noreferrer"` and a hidden "(opens in a new tab)" for a screen reader. Its `href` goes through `safeHttpUrl` in the part itself, so a stored `javascript:` or `data:` address, however it got in, draws the words alone with no link), `children`. It takes the size of the text around it (put it inside a `Text`). Server-safe.
- `PageHeader`: the top of a page and its one h1. `title`, `actions?` (right side), `children?` (a quiet line beneath).
- `SectionLabel`: a section's h2 inside a page. `children`. Copied from labs.
- `Card`: a white rounded box. `title?` (h3), `href?` (the title links to the tool's full page), `action?` (right of the title; a sm Button), `children`. The parent places it. The title row is at least 32px tall, a sm Button's height, so cards side by side line up whether or not one has an action (a md Button there would make its row taller).
- `Button`: a pill action. `variant?: 'primary' | 'secondary' | 'danger'` (default secondary), `size?: 'md' | 'sm'` (md 38px tall, the fields' height; sm 32px, 13px type; every variant the same height per size), `type?: 'button' | 'submit'`, `href?` (renders a link), `download?` (with href: a plain link that saves a file, its name), `disabled?`, `busy?` (while it saves: disabled, `aria-busy`, a small ring over its words, which keep its width and its name; a busy link is drawn as a disabled button), `onClick?`, `children`. One `primary` per view.
- `ConfirmButton`: a Button that asks in place before it acts, such as a dialog's Delete. `label`, `confirmLabel` ("Delete for good?"), `onConfirm`, `busy?` (shows `confirmLabel` with the ring), `disabled?`, `tone?: 'danger' | 'plain'` (danger by default; plain is the secondary look). The first press shows `confirmLabel` and focuses the button; the second calls `onConfirm`. Escape (stopped there, so a dialog around it stays open), focus moving away, or four seconds puts it back. It shows no failure: the caller shows the action's `message` beside it, in the dialog's `Notice`. A confirm that needs words (what goes with it) is a small `Dialog` from a row's Menu instead. Its demo is with the overlays.
- `IconButton`: a round, quiet 38px button (a md Button's height, so they line up in a toolbar) with a small drawn icon, such as the week's arrows. `label` (its accessible name), `icon: 'left' | 'right' | 'plus' | 'close' | 'more'`, `onClick?`, `href?` (renders a link), `disabled?`.
- `LinkIcon`: a link's small icon, such as a quick link's site icon. `src: string | null`, `name`, `size?: 'sm' | 'md'` (16px beside a name, the default; 24px inside a link tile). A rounded image, decorative (empty alt) and sent with no referrer; `src` goes through `safeHttpUrl` in the part, so anything but http or https is never loaded. With no `src`, a refused one, or an image that fails to load (caught on mount too, for one that failed before hydration), the name's first letter in a quiet circle.
- `LinkTiles`: links as a grid of square tiles, like Arc's or Zen's pinned tabs: Home's quick links. `tiles: { key, name, href, icon: string | null, menu?: { label, items } }[]` (in the order to show; `items` are `Menu`'s, type `MenuItem`), `empty: { title, hint? }`. Each tile is 48px, soft and rounded, a quiet gray fill a little stronger on hover, the focus ring, with a md `LinkIcon` in its middle and no words. The name is the tile's accessible name ("Opens in a new tab." its description) and a small tooltip under it on hover or keyboard focus, not drawn otherwise, held to the tile's right edge and growing leftward, cut short at 12rem with an ellipsis (so a long name on a row's last tile never widens the page). It opens `href` in a new tab with `rel="noopener noreferrer"`; `href` goes through `safeHttpUrl` in the part, so a refused one draws the tile as a named image with no link (its menu stays). `menu` puts a small round 24px more button on the tile's top right corner, shown on hover, while focus is in the tile and while its menu is open, always in the Tab order after the tile; the menu opens leftward, so keep the grid in a right-hand column. The grid wraps, 48px tracks spread evenly across the width. No tiles: `EmptyState`. Its demo is with the List.
- `Photo`: a picture at a fixed shape, filling its width: a product's photo, a labs design's drawing. `src: string | null`, `alt` (names it; empty is decorative), `ratio?: 'square' | 'portrait' | 'wide'` (1:1 by default, 4:5, 3:2), `fit?: 'cover' | 'contain'` (cover crops to the shape; contain fits all of it on the quiet ground, for a line drawing), `rounded?` (true by default; false inside a card that rounds it). A plain lazy `<img>` with no referrer. `sizes?` (a CSS sizes value, `16rem` by default) says about how wide it is drawn: a photo in our store (`optimizable` in `photoHost.ts`, the host `NEXT_PUBLIC_PHOTO_HOST`) is drawn through Next's image optimizer as a srcset (`getImageProps`), every other address as it is (the products skill, "Light photos"). An optimized photo that fails to load is tried once more at its plain address, and only then is the gray box; a new `src` starts over. A page shows a picture through it (or `LinkIcon`), never a raw `<img>`. `src` loads only when it is a path on this site (one `/`, not `//` or `/\`) or carries an explicit `http:`/`https:` and passes `safeHttpUrl`; with none, a refused one (`javascript:`, `//host/x`, a bare `images/a.png`) or one that fails to load (caught on mount too, a size-less SVG told apart by `decode()`), a quiet gray box with no icon, still named by `alt`.
- `MediaCard`: one thing in a grid of things with photos, a product on the Products page. `href` (inside the app) or `onSelect` (never both: a type error; the card is then one button, such as a product's photo opening its dialog), `photo: { src: string | null; alt }`, `title`, `meta?` (the price line), `note?` (one more quiet line under the meta, text or a small Pill, such as how a product ships; part of the card's description), `pill?` (beside the title, "Off the website"; never interactive: it sits inside the card's one link or button, so a button or link in it would nest). A white rounded card, the photo on top (portrait, cover), the title and a quiet meta line under it. The whole card is one link (or one button), named by the title and described by the meta; the title turns green on hover, nothing moves. No hooks but `useId`: a server page can render it with `href` (with `onSelect`, a client component: a function cannot cross from the server). The parent lays the cards out in a grid. The ones that open are demoed with the List.
- `PickGrid`: a grid of tiles to pick one thing from, a labs design or a product for an order line. `label` (the group's accessible name), `items`, `itemKey(item)`, `photoOf(item): string | null`, `titleOf(item)`, `metaOf?(item)`, `selected` (the picked item's key, or null), `onSelect(item)`, `empty: { title, hint? }`. Each tile is a button (a `Photo` with `fit="contain"`, decorative, then the title and a quiet meta line), named by its title and described by its meta; the selected one is `aria-pressed`, outlined and tinted green. Click, Enter or Space picks; every tile is in the Tab order; the arrow keys move focus, left and right by one, up and down to the nearest tile in the row above or below as drawn, without picking. Tracks of at least 9rem fill the width. The page holds what is picked. No items: `EmptyState`. Its demo is with the List. It shares no tile styles with `LinkTiles` (an icon-only 48px tile there).
- `Pill`: a small status tag. `tone?: 'neutral' | 'green' | 'orange' | 'red' | 'blue'`, `children`.
- `PersonChip`: an owner's initials badge and first name. `name: string | null` (null shows "Nobody").
- `Facts`: a quiet two-column list of labels and values, such as an order's customer or its money. `rows: { label: string; value: ReactNode }[]`. A description list; a value keeps the line breaks it was typed with (an address). No box: put it in a `Card`.
- `Receipt`: what an order comes to, as a customer reads it (the pay page). `label` (names the list of lines), `lines: { key, title, detail?, amount }[]` (`detail` a quiet line under the title, "2 × $450.00"), `totals: { label, amount, strong? }[]` (under a thin line; `strong` the total, heavier). Amounts are strings the caller writes (`formatMoney`), in even figures. A long title wraps beside its amount, so it reads at 390px. The lines are a list, the sums a description list. No box: put it in a `Card`. No hooks.
- `EmailFrame`: an email as its reader sees it, in a frame. `html` (a whole document), `title` (names the frame), `width?: 'phone' | 'desktop'` (390px or 680px; desktop by default). Sandboxed with nothing allowed (no script, form or followed link), 640px tall, the email scrolls inside it. The Emails tab's template preview.
- `Pager`: Newer and Older for a list read a page at a time. `label`, `page` (from 1), `pages`, `hrefFor(page)`. Nothing when there is one page; the end one is drawn disabled. The page is in the address, so a server page reads it.
- `Stat`: one number with its label. `label`, `value` (a formatted string), `note?`.
- `BarChart`: grouped vertical bars, such as revenue beside expenses by month. `label` (names the figure), `series: { name, tone: 'green' | 'neutral' }[]` (two at most is the habit: the green one is the subject, neutral the comparison), `groups: { label, values }[]` (one value per series, in the series' order), `format(value)` (writes a value, `formatMoney`). One scale for every series from a zero baseline; a value above zero is at least 2px, one at or below zero is flat; zero everywhere draws flat bars. No gridlines or axis numbers. A legend above. Each bar is `role="img"` named "Revenue, Mar: $375" for a screen reader; each group is a named tab stop, and on hover or focus shows a small panel of its values (hidden from a screen reader, which reads the bars), held inside the chart's width. Twelve groups of two fit a desktop page without scrolling. No hooks: a server page can render it.
- `EmptyState`: what an empty list or card shows. `title`, `hint?`, `action?`.
- `Notice`: the message a form shows above its buttons. `tone: 'danger' | 'ok' | 'neutral'`, `children`. A soft rounded box tinted by its tone; `danger` is `role="alert"` (announced at once), `ok` is `role="status"` (announced politely), `neutral` neither. Show an action's `message` in one.
- `Divider`: a thin gray line. No props; the parent spaces it.
- `Loading`: a quiet centred line while something loads, `role="status"`. `label?` (default "Loading"). The office's `loading.tsx` shows it under the bar while a page loads.

**Inputs** (all controlled: every change is handed on at once)

The six fields take the same `name?`, `required?` and `disabled?`, handed to the control. Disabled, every input wears one look, the secondary Button's (`disabledLook`).

- `TextField`: `label`, `value`, `onChange(text)`, `type?: 'text' | 'email' | 'password' | 'url'`, `name?`, `placeholder?`, `required?`, `disabled?`, `readOnly?` (shown, focusable and selectable, never typed over: a value to copy, such as an order's payment link), `multiline?`, `rows?` (a multiline box's height in lines, 4 by default), `hideLabel?`, `autoFocus?`, `autoComplete?`, `error?`.
- `MoneyField`: an amount in cents, shown as "$1,850" when not being edited. `label`, `cents: number | null`, `onChange(cents | null)`, `name?`, `required?`, `disabled?`, `error?`. See the warning below.
- `DateField`: a day, with the browser's date input. `label`, `value: Day | null`, `onChange(day | null)`, `name?`, `required?`, `disabled?`, `error?`.
- `TimeField`: a time of day, with the browser's time input. `label`, `value: string | null` (`'HH:MM'`, 24-hour), `onChange(time | null)`, `name?`, `required?`, `disabled?`, `error?`.
- `MeasureField`: a measure typed as text, such as a side in inches or a weight in pounds. `label`, `value: string`, `onChange(text)`, `unit` (shown inside the box at the right), `invalid?`, `describedBy?` (the id of the words, under the row of boxes, that say why; used only while invalid), `name?`, `disabled?`. It hands on exactly what is typed, so "12." is never lost; reading it and saying what is wrong are the caller's.
- `NumberField`: a whole number, such as a count of days. `label`, `value: number | null`, `onChange(n | null)`, `min?`, `max?`, `suffix?` (a word after the box, such as "days"; it describes the input), `name?`, `required?`, `disabled?`, `error?`. Emptied it hands on null; anything else that is not a whole number in range is never handed on (see below).
- `Select`: one choice from a short list, with the browser's menu. `label`, `value: T | null`, `options: { value, label }[]`, `onChange(value | null)`, `placeholder?`, `name?`, `required?`, `disabled?`, `error?`. The empty first option hands on null. For a list row (a line's state on the Schedule, in `trailing`): `hideLabel?` (the label for a screen reader only), `compact?` (a sm Button tall, 32px, so it sits inside a row) and `hideEmpty?` (no empty option, for a choice that is never none; it stays while the value is null).
- `Segmented`: a green pill that glides between a few options. `label` (its accessible name), `options`, `value`, `onChange`, `compact?`, `className?` (layout only). Copied from labs.
- `FilePicker`: a Button that opens the browser's file picker, "Add photos". `label`, `accept` (the input's own, `image/*`), `multiple?`, `disabled?`, `size?: 'md' | 'sm'` (the Button's; sm in a card's title row), `onFiles(files: File[])`. The file input is hidden and out of the Tab order; it is emptied after each pick, so the same file can be picked twice; a cancelled picker calls nothing. Not one of the six fields: no `name`, no form value, the files go to `onFiles`.
- `Toggle`: an on/off switch with its label beside it. `checked`, `onChange(on)`, `label`, `disabled?`.
- `CheckCircle`: the round tick box of a to-do. `checked`, `onChange(checked)`, `label` (for a screen reader), `disabled?`.
- `Field.tsx` (named exports `Field`, `controlProps`, `look`, `inputClass`, `disabledLook`): the label-and-error frame, the input look (`look`, without a height; `inputClass` is it at the one-line 38px height) and the kit's one disabled look. For building new parts inside the kit only.

**Overlays**

- `Dialog`: a modal. `open`, `onClose`, `title?` (h2, names the dialog), `width?`, `height?`, `hideClose?`, `children`. Put fields in `DialogBody` and buttons in `DialogActions` (named exports of `@/kit/Dialog`); a `<form>` around them goes straight inside the `Dialog`. The dialog is never taller than the screen: the title and the actions stay and `DialogBody` scrolls. While any dialog is open the page does not scroll. Only a press that starts and ends on the backdrop closes it. It traps Tab, hands focus back to the opener on close, and stacks: Escape and Tab belong to the newest open dialog only. Copied from labs, changed.
- `Menu`: a short list of actions behind a button. `trigger?` (left out, the button is the kit's round more icon, IconButton's look: use that for every row and page menu), `label`, `align?: 'left' | 'right'`, `items: { label, href?, onSelect?, tone?: 'danger' }[]`. Escape closes the menu without closing a dialog around it. In a `List` row it goes in `trailing`.
- `Popover`: the anchored panel under `Menu`. Copied verbatim from labs; reach for `Menu` or `Dialog` first. With `sheet={false}` its plain classes come from a safelist in `globals.css` (see `COPIED.md`).
- `Tabs`: a page's views as links, so the tab is in the address. `label`, `tabs: { label, href }[]`, `current` (the href shown as current).
- `Toast`: `useToast().show(message, tone?: 'ok' | 'danger')`, a pill at the bottom for 4 seconds. Needs `ToastProvider` above it; the office layout already has one.

**List** (`@/kit/List`, the one list every tool uses)

`columns: { key, header?, width?, align?: 'left' | 'right', render(row) }[]`, `rows?` or `groups?: { key, label, rows, tone?: 'danger' }[]`, `rowKey(row)`, `rowHref?(row)` or `onRowSelect?(row)` (never both: a type error) with `canSelect?(row)` (a row it refuses is drawn plain, no button and no hover), `leading?(row)`, `trailing?(row)`, `showHeader?`, `dense?` (the Home card size), `roomy?` (rows of two lines, a name with a quiet line beneath: at least 56px tall and growing, not the fixed 44px; the Shipping page's), `empty: { title, hint? }`, `footer?`.

- It is one grid and every row is a subgrid, so columns line up across rows and groups whatever their content. `width` is a grid track; the first column defaults to `1fr`, the rest to `max-content`. Any fractional track (`2fr`) is kept from widening (`minmax(0,2fr)`).
- A group with no rows is not drawn. With no rows at all it shows `EmptyState` from `empty`.
- With `rowHref` the whole row opens the page, and the first column is wrapped in that link: keep it plain content. Controls go in `leading` (a 28px slot, made for a `CheckCircle`) or `trailing` (as wide as its content, made for a row `Menu`, never clipped), never in a column. Both sit above the row's link. A link in a later column still works; a button there does not.
- With `onRowSelect` the whole row is pressable instead (to open a dialog, say): the first column is wrapped in the kit's own button, stretched over the row, so a click anywhere on it, or Enter or Space on it, hands the row on. The same rules hold: plain content in the first column, controls in `leading` and `trailing`, which sit above it and never select the row. The list keeps no hooks: the page's client component holds what is selected.
- It has no hooks, so a server page can pass it render functions.

**Calendar** (`@/kit/MonthGrid`, `@/kit/WeekColumns`; the only place a calendar is styled)

Both take `today: Day` (from the server's `todayInStudio()`, never the browser's clock), `items: Record<Day, { key, label, time?, quiet?, onSelect?() }[]>` (each day's lines in the order to show; `time` already written for people, "2pm"; `quiet` draws a line gray, for a task due) and `onSelectDay?(day, why: 'day' | 'more')`. Each day is a `group` named "Wednesday, December 9", `aria-current="date"` on today; a press on its empty part is a cover button named "Select Wednesday, December 9" (`why` is `'day'`). A line's own press calls its `onSelect` only, never the day's. Lines are plain: the time, quiet, then the title. No coloured blocks.

- `MonthGrid`: `month` (any day in it). Whole weeks, Monday first, four to six rows; thin light lines, quiet day numbers, the 1st written "Jan 1", today in a green round, the days outside the month quieter. Four lines a day at most, then "2 more", which calls `onSelectDay(day, 'more')`.
- `WeekColumns`: `weekStart` (a Monday). Seven columns, each day's name and number, then every line it has; long titles run on.
- Their shared pieces (`DayNumber`, `DayCover`, `EntryLine`, the `CalendarEntry` type) are in `calendarParts.tsx`, for these two only.

## Values

- Days are `Day` strings, `'YYYY-MM-DD'`, never `Date` (`src/kit/days.ts`). `todayInStudio()` is today in the studio's time zone (`America/Los_Angeles`), not the server's. `dayOfInstant(at)` is the studio day a timestamp falls on. `formatDay(day, today)` gives "Today", "Tomorrow", "Dec 13". `addDays(day, n)`, `compareDays(a, b)` (-1, 0, 1), `startOfWeek(day)` (Monday) and `endOfWeek(day)` (Sunday) work on the strings through `Date.UTC`, so no clock change shifts them. `isDay(text)` is true only for a real date in that form; use it on anything typed or read in. For calendars: `addMonths(day, n)` (clamped: Jan 31 and one is Feb 28), `startOfMonth`, `endOfMonth`, `daysBetween(a, b)` (every day, both ends), `countDays(a, b)` (a number), `weekdayOf(day)` (Monday 0), `formatTime('14:30')` ("2:30pm", "9am"), `timeOfInstant(at)` (the studio's 'HH:MM' at a moment, for formatTime), `formatMonth(day)` ("December 2026"), `shortMonth(month)` ("Jan" for 1, a chart's month labels), `formatWeek(monday)` ("Dec 7 to 13, 2026"), `formatLongDay(day)` ("Wednesday, December 9").
- Money is integer cents (`src/kit/money.ts`). `parseMoney(text)` reads "$1,850.50" exactly, or returns null. `formatMoney(cents, { cents?: 'auto' | 'always' })`.
- `initials(name)` is in `src/kit/format.ts`.

## MoneyField, NumberField and forms

`MoneyField` hands on cents at every keystroke that parses. While the text cannot be read it keeps the last good amount and marks its input invalid (`setCustomValidity`). That only protects a real form submit. So a form holding a `MoneyField` must be a real `<form>`, without `noValidate`, submitted through `onSubmit`. Never save from a button's `onClick` beside the fields.

`NumberField` works the same way: while its box holds what is not a whole number in `min`..`max` ("2.5", "40" past max, text the browser cannot read) the parent keeps the last good value and the input is marked invalid (`setCustomValidity`), so it too needs a real `<form>` submitted through `onSubmit`.

## Copied from labs

`src/kit/COPIED.md` lists every file taken from labs, its labs path and what changed. Recopy a verbatim file from labs rather than editing it here, and update the table when you do.
