// Labs' built-in designs (its presets), as a committed manifest: `presets.json`, written by `npm run labs:presets`
// (scripts/labs-presets.ts) from labs' own list, with each thumbnail as `public/presets/<id>.svg`. A Vercel build
// has no labs folder, so the manifest is a file. Pure, and relative imports only: the script loads this file
// under labs' tsconfig, where `@/` is labs' own source.
import manifest from './presets.json'

/** One labs preset: what a product needs to name it and show it. `thumb` says whether its drawing is a file. */
export type Preset = { id: string; name: string; collection: string; variant: string | null; shelfType: string; thumb: boolean }

/** Labs' presets, in labs' order. */
export const PRESETS: readonly Preset[] = manifest

// A preset's id is also its thumbnail's file name
const PRESET_ID = /^preset-[a-z0-9-]+$/

/**
 * The manifest of labs' presets as labs lists them: each one's id, name, collection, variant (null when it has
 * none) and shelf type, in labs' order, and its drawing apart (`thumbs`, exactly as labs gives it) when it has
 * one. Nothing else of labs' objects is kept. Throws on two presets sharing an id, or on an id that is not
 * `preset-` and lower-case letters, digits and hyphens.
 */
export function manifestOf(
  designs: readonly { id: string; name: string; collection?: string; variant?: string; shelfType: string; svgPreview?: string }[],
): { presets: Preset[]; thumbs: { id: string; svg: string }[] } {
  const presets: Preset[] = []
  const thumbs: { id: string; svg: string }[] = []
  const seen = new Set<string>()
  for (const design of designs) {
    if (!PRESET_ID.test(design.id)) throw new Error(`Not a preset id: ${design.id}`)
    if (seen.has(design.id)) throw new Error(`Two presets share the id ${design.id}`)
    seen.add(design.id)
    const svg = design.svgPreview ?? ''
    presets.push({
      id: design.id,
      name: design.name,
      collection: design.collection ?? '',
      variant: design.variant ?? null,
      shelfType: design.shelfType,
      thumb: svg !== '',
    })
    if (svg !== '') thumbs.push({ id: design.id, svg })
  }
  return { presets, thumbs }
}
