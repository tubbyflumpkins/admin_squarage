// public: product photos for the website, served without sign-in; only a photo of a product On the website, by its id, and nothing else
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import manifest from '@/catalog/photoBackup.json'
import { photoBackupOn } from '@/catalog/photoDisplay'
import { clientIp } from '@/email-capture/request'
import { createPhotoHandler } from '@/store/photo'
import { photoPathname } from '@/store/read'

export const dynamic = 'force-dynamic'

const serve = createPhotoHandler()

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const answer = await serve(
    { id, ip: clientIp(request.headers) },
    {
      lookup: photoPathname,
      read: async (sitePath) => {
        try {
          return new Uint8Array(await readFile(join(process.cwd(), 'public', sitePath)))
        } catch {
          return null
        }
      },
      backup: photoBackupOn({ PHOTO_BACKUP: process.env.PHOTO_BACKUP }),
      manifest,
      now: () => new Date(),
      log: (line) => console.error(line),
    },
  )
  return new Response(answer.body as BodyInit, { status: answer.status, headers: answer.headers })
}
