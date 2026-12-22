import { BLANK_BOX, boxInputOf, boxTextOf, optionValuesOf, storedModeOf, suggestionFor, type BoxText, type SetupInput, type StoredProduct } from './shippingSetup'

// What the Shipping card holds while it is open: boxes as typed, one list for the whole product and a list for
// each value of any option the person has tried "Boxes differ by" on. Pure; the card is only its screen.

export type Group = { value: string | null; boxes: BoxText[] }

export type Draft = {
  /** What the segmented control shows: nothing chosen yet (null), boxes, or freight. */
  kind: 'parcel' | 'freight' | null
  /** The option the boxes differ by (its place among the product's option names), or null for the same boxes. */
  differBy: number | null
  /** The same boxes for every variant. */
  same: BoxText[]
  /** A list for each value of an option, once it has been picked. */
  byOption: Record<number, Group[]>
  freightCents: number | null
  /** Opened from what Shopify had, not from what was stored. */
  suggested: boolean
}

/** What the card needs of a product to open: its stored shipping, its options and variants, and what Shopify had. */
export type CardProduct = StoredProduct & { sizeText: string; variants: readonly (StoredProduct['variants'][number] & { weightLb: number | null })[] }

const copy = (boxes: readonly BoxText[]): BoxText[] => boxes.map((box) => ({ ...box }))
const asGroups = (groups: readonly { value: string; boxes: readonly BoxText[] }[]): Group[] => groups.map((group) => ({ value: group.value, boxes: copy(group.boxes) }))

/** The draft a product opens with, or null for one set by hand (the card shows those and does not edit them). */
export function initialDraft(product: CardProduct): Draft | null {
  const mode = storedModeOf(product)
  switch (mode.mode) {
    case 'hand':
      return null
    case 'same':
      return { kind: 'parcel', differBy: null, same: mode.boxes.map(boxTextOf), byOption: {}, freightCents: null, suggested: false }
    case 'freight':
      return { kind: 'freight', differBy: null, same: [{ ...BLANK_BOX }], byOption: {}, freightCents: mode.priceCents, suggested: false }
    case 'by': {
      const groups = mode.groups.map((group) => ({ value: group.value, boxes: group.boxes.map(boxTextOf) }))
      return { kind: 'parcel', differBy: mode.optionIndex, same: copy(groups[0].boxes), byOption: { [mode.optionIndex]: asGroups(groups) }, freightCents: null, suggested: false }
    }
    case 'unset': {
      const suggestion = suggestionFor(product)
      const groups = suggestion.groups.map((group) => ({ value: group.value, boxes: [group.box] }))
      return {
        kind: null,
        differBy: suggestion.differBy,
        same: copy(groups[0].boxes),
        byOption: suggestion.differBy === null ? {} : { [suggestion.differBy]: asGroups(groups as { value: string; boxes: BoxText[] }[]) },
        freightCents: null,
        suggested: true,
      }
    }
  }
}

/** Whether the suggestion put anything in the boxes: no banner is needed when it did not. */
export function suggestionFilled(draft: Draft): boolean {
  return listsOf(draft).some((group) => group.boxes.some((box) => Object.values(box).some((text) => text !== '')))
}

/** The lists the card shows now: the one for the whole product, or one for each value of the option picked. */
export function listsOf(draft: Draft): Group[] {
  if (draft.differBy === null) return [{ value: null, boxes: draft.same }]
  return draft.byOption[draft.differBy] ?? []
}

/** The same draft with the list at `place` (of `listsOf`) changed. */
export function withList(draft: Draft, place: number, boxes: BoxText[]): Draft {
  if (draft.differBy === null) return { ...draft, same: boxes }
  const groups = (draft.byOption[draft.differBy] ?? []).map((group, at) => (at === place ? { ...group, boxes } : group))
  return { ...draft, byOption: { ...draft.byOption, [draft.differBy]: groups } }
}

/**
 * Picks what the boxes differ by: an option's place, or null for the same boxes. A list for each value of an option
 * is made, from the boxes showing now, the first time it is picked; picked again, the lists typed there are back.
 * Going back to the same boxes keeps the first value's boxes, which is what the product itself would hold.
 */
export function pickDifferBy(draft: Draft, index: number | null, variants: readonly { optionValues: string[] }[]): Draft {
  if (index === draft.differBy) return draft
  const showing = listsOf(draft)
  if (index === null) return { ...draft, differBy: null, same: showing.length > 0 ? copy(showing[0].boxes) : draft.same }
  if (draft.byOption[index]) return { ...draft, differBy: index }
  const seed = showing.length > 0 ? showing[0].boxes : draft.same
  const groups = optionValuesOf(variants, index).map((value) => ({ value, boxes: copy(seed) }))
  return { ...draft, differBy: index, byOption: { ...draft.byOption, [index]: groups } }
}

/** What a save sends for the draft. Nothing chosen sends freight with no price, which is refused; the card never offers a save then. */
export function toSetupInput(draft: Draft): SetupInput {
  if (draft.kind === 'freight') return { kind: 'freight', priceCents: draft.freightCents }
  return { kind: 'parcel', differBy: draft.differBy, groups: listsOf(draft).map((group) => ({ value: group.value, boxes: group.boxes.map(boxInputOf) })) }
}
