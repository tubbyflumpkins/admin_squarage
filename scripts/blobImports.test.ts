import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { blobImportProblems } from './blobImports'

const ROOT = join(__dirname, '..')

/** Every source file under a folder, relative to the repo with forward slashes. */
function sources(folder: string): string[] {
  return readdirSync(join(ROOT, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(?:[cm]?[jt]sx?)$/.test(entry.name))
    .map((entry) => relative(ROOT, join(entry.parentPath, entry.name)).split('\\').join('/'))
}

test("nothing in src/ or scripts/ deletes from the photo store: only blob.ts, upload.ts and importShopifyBlob.ts use the SDK, each only its own names", () => {
  const files = [...sources('src'), ...sources('scripts')]
  expect(files).toContain('src/catalog/blob.ts')
  expect(files).toContain('src/catalog/upload.ts')
  expect(files).toContain('scripts/importShopifyBlob.ts')
  expect(files.flatMap((path) => blobImportProblems(path, readFileSync(join(ROOT, path), 'utf8')))).toEqual([])
})

test('the two files may take their own names, and nothing else', () => {
  expect(blobImportProblems('src/catalog/blob.ts', "import { BlobError, BlobNotFoundError, head } from '@vercel/blob'\nimport { handleUpload } from '@vercel/blob/client'")).toEqual([])
  expect(blobImportProblems('src/catalog/upload.ts', "import { upload } from '@vercel/blob/client'")).toEqual([])
  expect(blobImportProblems('src/catalog/upload.ts', "import { upload, put } from '@vercel/blob/client'").map((p) => p.what)).toEqual(['imports put from @vercel/blob/client'])
  expect(blobImportProblems('src/catalog/upload.ts', "import { head } from '@vercel/blob'").map((p) => p.what)).toEqual(['imports @vercel/blob'])
  expect(blobImportProblems('scripts/importShopifyBlob.ts', "import { put } from '@vercel/blob'")).toEqual([])
  expect(blobImportProblems('scripts/importShopifyBlob.ts', "import { put, del } from '@vercel/blob'").map((p) => p.what)).toEqual(['imports del from @vercel/blob'])
  expect(blobImportProblems('scripts/importShopifyBlob.ts', "import { upload } from '@vercel/blob/client'").map((p) => p.what)).toEqual(['imports @vercel/blob/client'])
})

test.each([
  ['a named del', 'src/catalog/blob.ts', "import { del, head } from '@vercel/blob'"],
  ['del renamed', 'src/catalog/blob.ts', "import { del as remove } from '@vercel/blob'"],
  ['a namespace import', 'src/catalog/blob.ts', "import * as blob from '@vercel/blob'"],
  ['a default import', 'src/catalog/blob.ts', "import blob from '@vercel/blob'"],
  ['a re-export of del', 'src/catalog/blob.ts', "export { del } from '@vercel/blob'"],
  ['a re-export of everything', 'src/catalog/photos.ts', "export * from '@vercel/blob'"],
  ['a type-only re-export', 'src/catalog/photos.ts', "export type { HeadBlobResult } from '@vercel/blob'"],
  ['any other file importing it', 'src/catalog/actions.ts', "import { head } from '@vercel/blob'"],
  ['a script importing it', 'scripts/import-photos.ts', "import { put } from '@vercel/blob'"],
  ['a dynamic import', 'src/catalog/actions.ts', "const { del } = await import('@vercel/blob')"],
  ['a dynamic import in an allowed file', 'src/catalog/blob.ts', "const sdk = await import('@vercel/blob')"],
  ['a require', 'scripts/clean.cjs', "const { del } = require('@vercel/blob')"],
  ['import =', 'src/catalog/x.ts', "import blob = require('@vercel/blob')"],
  ['another entry of the package', 'src/catalog/x.ts', "import { del } from '@vercel/blob/dist/index.js'"],
  ['a side-effect import', 'src/catalog/blob.ts', "import '@vercel/blob'"],
])('refused: %s', (_, path, source) => {
  expect(blobImportProblems(path, source)).not.toEqual([])
})

test('a comment or a string never counts', () => {
  expect(blobImportProblems('src/catalog/x.ts', "// import { del } from '@vercel/blob'\nconst words = \"import { del } from '@vercel/blob'\"")).toEqual([])
})
