import { refusal, requireSectionForAction } from '@/auth/access'
import { DRAWING_POLICY } from '@/catalog/drawingPolicy'
import { getSavedDesignThumb } from '@/catalog/queries'

// A saved labs design's drawing, for the design picker and a product's Design card, which draw it through the
// kit's Photo (an <img>): never put into a page. Its SVG comes from labs' table as labs stored it, so it is
// served as an image that may run nothing and load nothing (the policy), never sniffed as anything else.

const SAVED_ID_MAX = 255

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireSectionForAction('products')
    const { id } = await params
    const svg = id.length > SAVED_ID_MAX ? null : await getSavedDesignThumb(id)
    if (svg === null) {
      return new Response('Not found.', {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' },
      })
    }
    return new Response(svg, {
      headers: {
        'Content-Type': 'image/svg+xml',
        'Content-Security-Policy': DRAWING_POLICY,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=3600',
      },
    })
  } catch (e) {
    const refused = refusal(e)
    if (refused) return refused
    throw e
  }
}
