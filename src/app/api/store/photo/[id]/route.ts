// public: product photos for the website, served without sign-in; only a photo of a product On the website, by its id, and nothing else
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import manifest from '@/catalog/photoBackup.json'
import { photoBackupOn } from '@/catalog/photoDisplay'
import { backupFileFor, PHOTO_ID } from '@/store/photoFile'
import { photoPathname } from '@/store/read'

export const dynamic = 'force-dynamic'

const NOT_FOUND = () => new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!PHOTO_ID.test(id)) return NOT_FOUND()
  try {
    const pathname = await photoPathname(id)
    if (pathname === null) return NOT_FOUND()
    const file = backupFileFor(pathname, { backup: photoBackupOn({ PHOTO_BACKUP: process.env.PHOTO_BACKUP }), manifest })
    if (!file) return NOT_FOUND()
    const bytes = await readFile(join(process.cwd(), 'public', file.sitePath))
    // No cookie, no session. A photo's bytes for its id do not change, so the copy may be kept a year.
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': file.contentType,
        'Content-Length': String(bytes.byteLength),
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch {
    console.error('Store photo: could not serve a photo')
    return new Response('Try again', { status: 503, headers: { 'Cache-Control': 'no-store' } })
  }
}
