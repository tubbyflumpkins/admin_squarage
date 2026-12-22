'use client'

import { useState } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import Dialog from '@/kit/Dialog'
import Photo from '@/kit/Photo'
import Text from '@/kit/Text'
import TextLink from '@/kit/TextLink'
import { useAction } from '@/lib/useAction'
import { useGuardedClose, useHoldOpen, type CloseGuard } from '@/lib/useCloseGuard'
import { setProductDesign } from './actions'
import DesignPicker, { PICKER_WIDTH } from './DesignPicker'
import { LABS_DESIGN_URL, kindLabel, type DesignRef } from './designs'
import { LABS_DESIGN_EXPLAINED } from './website'

/** The picker, made afresh each time it opens, starting on the design the product has; held open while it saves, so a refusal shows in it. */
function ChangeDesign({
  productId,
  designs,
  current,
  onClose,
  guard,
}: {
  productId: string
  designs: readonly DesignRef[]
  current: string | null
  onClose: () => void
  guard: CloseGuard
}) {
  const save = useAction(setProductDesign, { onDone: onClose })
  useHoldOpen(guard, save.busy)
  return (
    <DesignPicker
      designs={designs}
      initial={current}
      primaryLabel={(chosen) => (chosen ? 'Use this design' : 'Use no design')}
      busy={save.busy}
      message={save.message}
      onUse={(chosen) => void save.run({ id: productId, designId: chosen?.id ?? null })}
      onCancel={onClose}
    />
  )
}

/**
 * A product's labs design: its drawing, its labs name and whether it is a preset or a saved design, then **Open
 * labs** (labs' Design page in a new tab: labs has no address for one design, so the line says which to pick),
 * and Change. A stored design labs no longer has says so; with none, "No labs design." and Choose. Under it, a
 * quiet line of what choosing a design does (website.ts: it changes nothing on the website).
 */
export default function DesignCard({
  productId,
  designId,
  design,
  designs,
}: {
  productId: string
  /** What the product stores, or null. */
  designId: string | null
  /** That design as labs has it now, or null (none stored, or labs no longer has it). */
  design: DesignRef | null
  designs: readonly DesignRef[]
}) {
  const [picking, setPicking] = useState(false)
  const close = () => setPicking(false)
  const { guard, requestClose } = useGuardedClose(close)
  return (
    <Card
      title="Design"
      action={
        <Button size="sm" onClick={() => setPicking(true)}>
          {designId === null ? 'Choose' : 'Change'}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
      {design ? (
        <div className="flex items-center gap-5">
          <div className="w-32 shrink-0">
            <Photo src={design.thumbUrl} alt={`The drawing of ${design.name}`} fit="contain" />
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <Text weight="medium">{design.name}</Text>
            <Text size="sm" tone="muted">
              {kindLabel(design.kind)}
            </Text>
            <div className="mt-2 flex flex-col gap-0.5">
              <Text size="sm">
                <TextLink href={LABS_DESIGN_URL} tone="default" external>
                  Open labs
                </TextLink>
              </Text>
              <Text size="sm" tone="muted">
                Pick {design.name} in the Designs list.
              </Text>
            </div>
          </div>
        </div>
      ) : (
        <Text tone="muted">{designId === null ? 'No labs design.' : 'This design is no longer in labs.'}</Text>
      )}
        <Text size="sm" tone="muted">
          {LABS_DESIGN_EXPLAINED}
        </Text>
      </div>
      <Dialog open={picking} onClose={requestClose} title="Labs design" width={PICKER_WIDTH}>
        {picking && <ChangeDesign productId={productId} designs={designs} current={design?.id ?? null} onClose={close} guard={guard} />}
      </Dialog>
    </Card>
  )
}
