import { z } from 'zod'
import { refusal, requireSectionForAction } from '@/auth/access'
import { issueUploadToken, photoStoreConfigured } from '@/catalog/blob'
import { photoBackupOn, UPLOADS_PAUSED } from '@/catalog/photoDisplay'
import { productExists } from '@/catalog/queries'
import { uploadPath } from '@/catalog/rules'
import { failureLine } from '@/lib/action'

// A product's photo goes from the browser straight to the photo store (a camera's photo is often over what a
// function accepts). The browser's upload call asks here first for a client token, which allows one file, to one
// pathname: `uploadPath(<a product there is>, <its name>)`, JPEG, PNG or WebP, at most 25 MB (blob.ts). Only
// asking for a token is answered: the store's completion callback is not used (it could not reach a developer's
// machine, and the middleware refuses a request with no session). The browser records the photo itself after.

const ask = z.object({
  type: z.literal('blob.generate-client-token'),
  payload: z.object({ pathname: z.string().max(500), clientPayload: z.string().max(1_000).nullable(), multipart: z.boolean() }),
})

// `catalog/<product id>/<name>`: one folder for the product, one name, nothing deeper
const PHOTO_PATH = /^catalog\/([^/]{1,255})\/([^/]+)$/

function answer(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } })
}

const NOT_ALLOWED = () => answer(400, 'That upload is not allowed.')

export async function POST(request: Request) {
  try {
    await requireSectionForAction('products')
    const parsed = ask.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return NOT_ALLOWED()
    const { pathname } = parsed.data.payload
    const match = PHOTO_PATH.exec(pathname)
    // The whole pathname is what uploadPath gives for that product and that name: a name made safe, no climb out
    if (!match || uploadPath(match[1], match[2]) !== pathname || !(await productExists(match[1]))) return NOT_ALLOWED()
    // The store is blocked while the repo backup is on: a page loaded before the switch cannot upload into it
    if (photoBackupOn({ PHOTO_BACKUP: process.env.PHOTO_BACKUP })) return answer(503, UPLOADS_PAUSED)
    if (!photoStoreConfigured()) return answer(503, 'Photo storage is not connected yet.')
    const { clientToken } = await issueUploadToken(request, parsed.data.payload)
    return Response.json({ type: 'blob.generate-client-token', clientToken }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    const refused = refusal(e)
    if (refused) return refused
    console.error(failureLine(e))
    return answer(500, 'The upload could not start. Try again.')
  }
}
