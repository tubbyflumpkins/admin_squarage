// The labs design a product is made from: a labs preset (`preset-…`, from the committed manifest) or a design saved
// in labs (`labs_designs`, `design-…`). Pure and client-safe: the picker filters with these.
import type { Preset } from './presets'

/** Labs' Design page. Labs has no address for one design, so a product says which to pick there. */
export const LABS_DESIGN_URL = 'https://labs.squarage.com/design'

/** A labs design as the picker and the Design card show it. A saved design's name may be a customer's. */
export type DesignRef = {
  id: string
  kind: 'preset' | 'saved'
  name: string
  collection: string
  variant: string | null
  /** Its drawing's address on this site, or null with none. */
  thumbUrl: string | null
}

export type DesignFilter = 'all' | 'preset' | 'saved'

/** A preset's id starts `preset-`; anything else is a saved design's. */
export function designKind(id: string): 'preset' | 'saved' {
  return id.startsWith('preset-') ? 'preset' : 'saved'
}

/** A saved design's drawing, served by its own guarded route. */
export function savedThumbUrl(id: string): string {
  return `/products/designs/${encodeURIComponent(id)}/thumb`
}

/** A preset as a DesignRef: its drawing is the committed file, when it has one. */
export function presetRef(preset: Preset): DesignRef {
  return {
    id: preset.id,
    kind: 'preset',
    name: preset.name,
    collection: preset.collection,
    variant: preset.variant,
    thumbUrl: preset.thumb ? `/presets/${preset.id}.svg` : null,
  }
}

/** "Preset" or "Saved design". */
export function kindLabel(kind: DesignRef['kind']): string {
  return kind === 'preset' ? 'Preset' : 'Saved design'
}

/** A design's quiet line in the picker: its labs collection, then its kind ("Warped · Preset"). */
export function designMeta(design: Pick<DesignRef, 'kind' | 'collection'>): string {
  const collection = design.collection.charAt(0).toUpperCase() + design.collection.slice(1)
  return collection === '' ? kindLabel(design.kind) : `${collection} · ${kindLabel(design.kind)}`
}

/** The designs whose name holds `search` (without case, trimmed; blank is all), of the kind asked, in their order. */
export function designsMatching(designs: readonly DesignRef[], search: string, filter: DesignFilter): DesignRef[] {
  const words = search.trim().toLowerCase()
  return designs.filter((design) => (filter === 'all' || design.kind === filter) && (words === '' || design.name.toLowerCase().includes(words)))
}
