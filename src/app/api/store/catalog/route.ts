// public: the website's server reads the product feed here; it checks its own bearer secret (STORE_API_SECRET), rate-limited
import type { NextRequest } from 'next/server'
import { clientIp } from '@/email-capture/request'
import manifest from '@/catalog/photoBackup.json'
import { photoBackupOn } from '@/catalog/photoDisplay'
import { createCatalogHandler } from '@/store/catalog'
import { readFeedRows } from '@/store/read'
import { storeOrigin } from '@/store/origin'

export const dynamic = 'force-dynamic'

const handle = createCatalogHandler()

export async function GET(request: NextRequest) {
  const answer = await handle(
    { authorization: request.headers.get('authorization'), ip: clientIp(request.headers) },
    {
      read: readFeedRows,
      secret: process.env.STORE_API_SECRET,
      origin: storeOrigin(process.env.STORE_PHOTO_ORIGIN, request.nextUrl.origin),
      backup: photoBackupOn({ PHOTO_BACKUP: process.env.PHOTO_BACKUP }),
      manifest,
      now: () => new Date(),
      log: (line) => console.error(line),
    },
  )
  return Response.json(answer.body, { status: answer.status, headers: { 'Cache-Control': 'no-store', ...answer.headers } })
}
