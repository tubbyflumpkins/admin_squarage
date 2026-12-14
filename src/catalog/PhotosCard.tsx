'use client'

import { useState } from 'react'
import Card from '@/kit/Card'
import EmptyState from '@/kit/EmptyState'
import FilePicker from '@/kit/FilePicker'
import MediaCard from '@/kit/MediaCard'
import Notice from '@/kit/Notice'
import Pill from '@/kit/Pill'
import Text from '@/kit/Text'
import type { ProductPhoto, Variant } from './catalog'
import PhotoDialog from './PhotoDialog'
import { UPLOADS_PAUSED } from './photoDisplay'
import { PHOTO_TYPES, variantTitle } from './rules'
import { sendPhotos, type Failure } from './upload'

/**
 * A product's "Photos": **Add photos** (several at once, each measured, uploaded straight to the photo store and
 * recorded, one at a time, a line counting along; a file that fails is named and the rest carry on), then the
 * photos in their order, each named by its alt text (or `Photo <n>`), the option it belongs to (or Every option)
 * quiet under it once the product has options, and a Dimensions pill on the drawing. A photo opens its dialog.
 * With no store connected the card says so at once and Add photos is disabled; the photos open and save as ever.
 */
export default function PhotosCard({
  productId,
  optionNames,
  variants,
  photos,
  storeConnected,
  uploadsPaused = false,
}: {
  productId: string
  optionNames: string[]
  variants: Variant[]
  photos: ProductPhoto[]
  /** Whether the photo store is connected (blob.ts), read by the page. */
  storeConnected: boolean
  /** Whether uploads are paused while the repo backup is on (PHOTO_BACKUP, photoDisplay.ts), read by the page. */
  uploadsPaused?: boolean
}) {
  const [progress, setProgress] = useState<{ at: number; total: number } | null>(null)
  const [failures, setFailures] = useState<Failure[]>([])
  const [openId, setOpenId] = useState<string | null>(null)
  const at = photos.findIndex((photo) => photo.id === openId)
  const titles = new Map(variants.map((variant) => [variant.id, variantTitle(variant.optionValues)]))
  // With no options there is nothing a photo belongs to: no option on a tile, none in its dialog
  const hasOptions = optionNames.length > 0

  async function add(files: File[]) {
    setFailures([])
    setProgress({ at: 1, total: files.length })
    try {
      setFailures(await sendPhotos(productId, files, (step, total) => setProgress({ at: step, total })))
    } finally {
      setProgress(null)
    }
  }

  return (
    <Card title="Photos" action={<FilePicker label="Add photos" accept={PHOTO_TYPES.join(',')} multiple size="sm" disabled={!storeConnected || uploadsPaused || progress !== null} onFiles={(files) => void add(files)} />}>
      <div className="flex flex-col gap-4">
        {progress && (
          <div role="status">
            <Text size="sm" tone="muted">
              Uploading {progress.at} of {progress.total}
            </Text>
          </div>
        )}
        {uploadsPaused ? (
          <Notice tone="neutral">{UPLOADS_PAUSED}</Notice>
        ) : (
          !storeConnected && <Notice tone="neutral">Photo storage is not connected yet.</Notice>
        )}
        {failures.length > 0 && (
          <Notice tone="danger">
            {failures.map((failure, i) => (
              <span key={i} className="block">
                {failure.name}: {failure.why}
              </span>
            ))}
          </Notice>
        )}
        {photos.length === 0 ? (
          <EmptyState title="No photos yet." hint="The first one leads on the Products page." />
        ) : (
          <>
            <div className="grid grid-cols-4 items-start gap-4">
              {photos.map((photo, place) => (
                <MediaCard
                  key={photo.id}
                  onSelect={() => setOpenId(photo.id)}
                  photo={{ src: photo.url, alt: '' }}
                  title={photo.alt || `Photo ${place + 1}`}
                  meta={hasOptions ? (photo.variantId && titles.get(photo.variantId)) || 'Every option' : undefined}
                  pill={photo.isDimensions ? <Pill>Dimensions</Pill> : undefined}
                />
              ))}
            </div>
            <Text size="sm" tone="muted">
              The first photo that is not the drawing leads on the Products page.
            </Text>
          </>
        )}
      </div>
      <PhotoDialog photo={at === -1 ? null : photos[at]} place={{ at, count: photos.length }} optionNames={optionNames} variants={variants} onClose={() => setOpenId(null)} />
    </Card>
  )
}
