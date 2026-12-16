// Writes the manifest of labs' built-in designs: src/catalog/presets.json, and each one's drawing as
// public/presets/<id>.svg. Reads labs' src/lib/presetDesigns.ts and writes only inside this repo; nothing under
// labs is written, formatted or touched. Run on a machine with labs beside this repo (~/code/labs, its
// node_modules installed) as `npm run labs:presets`, which runs it under labs' tsconfig: labs' file imports
// labs' `@/` modules, so this script uses no `@/` import of this repo (src/catalog/presets.ts is imported by a
// relative path, and has relative imports only). A second run with no change in labs changes no file.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { manifestOf } from '../src/catalog/presets'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const labsFile = resolve(repo, '../labs/src/lib/presetDesigns.ts')
const manifestFile = join(repo, 'src/catalog/presets.json')
const thumbsDir = join(repo, 'public/presets')

type LabsDesign = Parameters<typeof manifestOf>[0][number]

/** Writes the file only when its text differs, so an unchanged preset keeps its file as it was. */
function writeIfChanged(file: string, text: string): boolean {
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return false
  writeFileSync(file, text)
  return true
}

async function main() {
  if (!existsSync(labsFile)) throw new Error('Labs is not beside this repo (../labs/src/lib/presetDesigns.ts). Nothing written.')
  // Imported by its address, so this repo's typecheck never follows it into labs' `@/` imports
  const labs = (await import(pathToFileURL(labsFile).href)) as { PRESET_DESIGNS: readonly LabsDesign[] }
  // Read each field by name: the thumbnail of some presets is a getter that draws it on first read
  const designs = labs.PRESET_DESIGNS.map((design) => ({
    id: design.id,
    name: design.name,
    collection: design.collection,
    variant: design.variant,
    shelfType: design.shelfType,
    svgPreview: design.svgPreview,
  }))
  const { presets, thumbs } = manifestOf(designs)

  mkdirSync(thumbsDir, { recursive: true })
  let written = 0
  if (writeIfChanged(manifestFile, `${JSON.stringify(presets, null, 2)}\n`)) written++
  for (const thumb of thumbs) if (writeIfChanged(join(thumbsDir, `${thumb.id}.svg`), thumb.svg)) written++
  // A drawing whose preset is gone, or no longer has one
  const kept = new Set(thumbs.map((thumb) => `${thumb.id}.svg`))
  let removed = 0
  for (const file of readdirSync(thumbsDir)) {
    if (file.endsWith('.svg') && !kept.has(file)) {
      rmSync(join(thumbsDir, file))
      removed++
    }
  }
  console.log(`${presets.length} presets, ${thumbs.length} thumbnails. ${written} files written, ${removed} removed.`)
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'The presets could not be read.')
  process.exit(1)
})
