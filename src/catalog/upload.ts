import { upload } from '@vercel/blob/client'
import { callAction } from '@/lib/useAction'
import { addPhoto } from './actions'
import { MAX_PHOTO_BYTES, PHOTO_SIDE_MAX, PHOTO_TYPES, uploadPath } from './rules'

// The browser's side of adding a product's photos, and the only file that calls the photo store's upload.
// Each file is checked and measured here, sent straight to the store (the token route allows one file to one
// pathname), then recorded by addPhoto, which asks the store about the address before it writes a row. One at a
// time; a file that fails is named and the rest carry on.

/** The route that hands out an upload's token (src/app/api/catalog/upload). */
export const UPLOAD_ROUTE = '/api/catalog/upload'

export type Size = { width: number; height: number }

/** A file that did not become a photo, and why, in a sentence. */
export type Failure = { name: string; why: string }

/** The picture's width and height as the browser decodes it (turned as the camera meant), or null when it cannot. */
export async function measure(file: File): Promise<Size | null> {
  try {
    const bitmap = await createImageBitmap(file)
    const size = { width: bitmap.width, height: bitmap.height }
    bitmap.close()
    return size.width > 0 && size.height > 0 ? size : null
  } catch {
    return null
  }
}

/** One file: checked, measured, uploaded, recorded. Why it failed, or null when it is the product's photo now. */
async function sendPhoto(productId: string, file: File): Promise<string | null> {
  if (!(PHOTO_TYPES as readonly string[]).includes(file.type)) return 'It is not a JPEG, PNG or WebP.'
  if (file.size > MAX_PHOTO_BYTES) return 'It is over 25 MB.'
  const size = await measure(file)
  if (!size) return 'It could not be read as a picture.'
  if (size.width > PHOTO_SIDE_MAX || size.height > PHOTO_SIDE_MAX) return 'It is over 20,000 pixels on a side.'
  let url: string
  try {
    url = (await upload(uploadPath(productId, file.name), file, { access: 'public', handleUploadUrl: UPLOAD_ROUTE, contentType: file.type })).url
  } catch {
    return 'It did not upload. Try again.'
  }
  const recorded = await callAction(addPhoto, { productId, url, ...size })
  return recorded.ok ? null : recorded.message
}

/**
 * Every file, one at a time, in the order picked: `onStep(at, total)` before each (1-based), for the line that
 * reads "Uploading 2 of 5". Answers the files that failed, each with why.
 */
export async function sendPhotos(productId: string, files: readonly File[], onStep: (at: number, total: number) => void): Promise<Failure[]> {
  const failures: Failure[] = []
  for (const [at, file] of files.entries()) {
    onStep(at + 1, files.length)
    const why = await sendPhoto(productId, file)
    if (why !== null) failures.push({ name: file.name, why })
  }
  return failures
}
