'use client'

import { useEffect, useState } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import ConfirmButton from '@/kit/ConfirmButton'
import Facts from '@/kit/Facts'
import MeasureField from '@/kit/MeasureField'
import MoneyField from '@/kit/MoneyField'
import Notice from '@/kit/Notice'
import Pill from '@/kit/Pill'
import Segmented from '@/kit/Segmented'
import Select from '@/kit/Select'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import TextLink from '@/kit/TextLink'
import { useAction } from '@/lib/useAction'
import { initialDraft, listsOf, pickDifferBy, suggestionFilled, toSetupInput, withList, type CardProduct, type Draft } from './shippingDraft'
import { BLANK_BOX, BOX_FIELDS, boxInputOf, boxKey, boxProblems, buyLabel, checkSetup, groupKey, meaningLine, optionValuesOf, PRICE_KEY, storedModeOf, type BoxField, type BoxText } from './shippingSetup'
import { clearVariantShipping, saveProductShipping } from './setupActions'

const FIELD_LABEL: Record<BoxField, string> = { lengthIn: 'Length', widthIn: 'Width', heightIn: 'Height', weightLb: 'Weight' }
const FIELD_TEXT: Record<BoxField, Exclude<keyof BoxText, 'buyUrl'>> = { lengthIn: 'length', widthIn: 'width', heightIn: 'height', weightLb: 'weight' }
const FIELD_UNIT: Record<BoxField, string> = { lengthIn: 'in', widthIn: 'in', heightIn: 'in', weightLb: 'lb' }
const FIELD_UNIT_NAME: Record<BoxField, string> = { lengthIn: 'inches', widthIn: 'inches', heightIn: 'inches', weightLb: 'pounds' }
const SHOPIFY_BANNER = 'From Shopify: the weight, and the size of the piece plus 2 in a side. Shopify never had box sizes. Check before you save.'
const NOT_SET = "Not set. This product can't be bought on the website until shipping is set."

/**
 * A product's "Shipping": boxes (one list for every variant, or one list for each value of one option) or freight,
 * chosen with the segmented control, saved together with the variants. A product never set shows Not set and, once
 * Boxes is picked, what Shopify had as a suggestion that is not stored until it is saved. A product whose variants
 * were set one by one is shown and not edited here: Start over clears them.
 */
export default function ShippingCard({ productId, product }: { productId: string; product: CardProduct }) {
  const stored = storedModeOf(product)
  const [saved, setSaved] = useState(false)
  // A refusal is kept here, not in the form: a refused save refreshes the page, and the form opens afresh from what is stored
  const [refusal, setRefusal] = useState<string | null>(null)
  // What the card opened from: when the stored data changes (a save, another tab) the form opens afresh from it
  const opened = JSON.stringify([product.shipping, product.optionNames, product.sizeText, product.variants])
  const status = { unset: ['orange', 'Not set'], same: ['neutral', 'Boxes'], by: ['neutral', 'Boxes'], freight: ['neutral', 'Freight'], hand: ['neutral', 'Set by hand'] } as const
  const [tone, words] = status[stored.mode]
  return (
    <Card title="Shipping" action={<Pill tone={tone}>{words}</Pill>}>
      {stored.mode === 'hand' ? (
        <SetByHand productId={productId} rows={stored.rows} />
      ) : (
        <ShippingForm key={opened} productId={productId} product={product} saved={saved} onSaved={setSaved} refusal={refusal} onRefusal={setRefusal} />
      )}
    </Card>
  )
}

function SetByHand({ productId, rows }: { productId: string; rows: { id: string; title: string; summary: string }[] }) {
  const start = useAction(clearVariantShipping)
  return (
    <div className="flex flex-col gap-4">
      <Text size="sm" tone="muted">
        Set by hand. Each variant has its own shipping, and they do not follow one option. Start over clears them all, and the product&apos;s own stays.
      </Text>
      <Facts rows={rows.map((row) => ({ label: row.title, value: row.summary }))} />
      {start.message && <Notice tone="danger">{start.message}</Notice>}
      <div>
        <ConfirmButton label="Start over" confirmLabel="Clear them all?" tone="plain" busy={start.busy} onConfirm={() => void start.run({ id: productId })} />
      </div>
    </div>
  )
}

function ShippingForm({
  productId,
  product,
  saved,
  onSaved,
  refusal,
  onRefusal,
}: {
  productId: string
  product: CardProduct
  saved: boolean
  onSaved: (saved: boolean) => void
  refusal: string | null
  onRefusal: (message: string | null) => void
}) {
  const [draft, setDraft] = useState<Draft>(() => initialDraft(product)!)
  const [attempted, setAttempted] = useState(false)
  const save = useAction(saveProductShipping, { onDone: () => onSaved(true) })

  useEffect(() => {
    if (save.message) onRefusal(save.message)
  }, [save.message, onRefusal])
  const change = (next: Draft) => {
    setDraft(next)
    onSaved(false)
    onRefusal(null)
  }
  const optionChoices = product.optionNames.flatMap((name, index) => (optionValuesOf(product.variants, index).length >= 2 ? [{ value: String(index), label: `Boxes differ by: ${name}` }] : []))
  const lists = listsOf(draft)
  const showBanner = draft.suggested && draft.kind === 'parcel' && suggestionFilled(draft)

  function submit() {
    setAttempted(true)
    if (draft.kind === null) return
    const input = toSetupInput(draft)
    if (!checkSetup(input).ok) return
    onRefusal(null)
    void save.run({ id: productId, ...input })
  }

  const freightProblem = draft.kind === 'freight' ? (() => {
    const checked = checkSetup(toSetupInput(draft))
    return !checked.ok ? checked.fields[PRICE_KEY] : undefined
  })() : undefined

  return (
    <div className="flex flex-col gap-4">
      <div className="max-w-xs">
        <Segmented
          label="How this ships"
          options={[
            { value: 'parcel', label: 'Boxes' },
            { value: 'freight', label: 'Freight' },
          ]}
          value={draft.kind ?? 'none'}
          onChange={(kind) => change({ ...draft, kind: kind === 'freight' ? 'freight' : 'parcel' })}
        />
      </div>

      {draft.kind === null && <Text tone="muted">{NOT_SET}</Text>}

      {draft.kind === 'parcel' && (
        <>
          {showBanner && <Notice tone="neutral">{SHOPIFY_BANNER}</Notice>}
          {optionChoices.length > 0 && (
            <div className="max-w-sm">
              <Select
                label="Which boxes"
                hideEmpty
                value={draft.differBy === null ? 'same' : String(draft.differBy)}
                options={[{ value: 'same', label: 'Same boxes for every variant' }, ...optionChoices]}
                onChange={(pick) => change(pickDifferBy(draft, pick === null || pick === 'same' ? null : Number(pick), product.variants))}
              />
            </div>
          )}
          {lists.map((group, place) => (
            <BoxList
              key={`${draft.differBy}:${group.value}`}
              place={place}
              heading={group.value}
              boxes={group.boxes}
              attempted={attempted}
              groupProblem={listProblem(draft, place)}
              onChange={(boxes) => change(withList(draft, place, boxes))}
            />
          ))}
        </>
      )}

      {draft.kind === 'freight' && (
        <div className="flex flex-col gap-2">
          <div className="max-w-xs">
            <MoneyField label="Freight price, each" cents={draft.freightCents} onChange={(cents) => change({ ...draft, freightCents: cents })} error={attempted || draft.freightCents !== null ? freightProblem : undefined} />
          </div>
          <Text size="sm" tone="muted">
            Charged once for each one a customer buys. No carrier price is looked up.
          </Text>
          {draft.freightCents === 0 && (
            <Text size="sm" tone="muted">
              Freight is free for this product.
            </Text>
          )}
        </div>
      )}

      {(save.message ?? refusal) && <Notice tone="danger">{save.message ?? refusal}</Notice>}

      {draft.kind !== null && (
        <div className="flex items-center gap-3">
          <Button variant="primary" busy={save.busy} onClick={submit}>
            Save
          </Button>
          {saved && (
            <span role="status">
              <Text as="span" size="sm" tone="green">
                Saved
              </Text>
            </span>
          )}
        </div>
      )}
    </div>
  )
}

/** The words for a list that has no box, or too many: the check's, for the list at `place`. */
function listProblem(draft: Draft, place: number): string | undefined {
  const checked = checkSetup(toSetupInput(draft))
  return checked.ok ? undefined : checked.fields[groupKey(place)]
}

function BoxList({
  place,
  heading,
  boxes,
  attempted,
  groupProblem,
  onChange,
}: {
  place: number
  heading: string | null
  boxes: BoxText[]
  attempted: boolean
  groupProblem: string | undefined
  onChange: (boxes: BoxText[]) => void
}) {
  const change = (at: number, key: keyof BoxText, value: string) => onChange(boxes.map((box, i) => (i === at ? { ...box, [key]: value } : box)))
  return (
    <div className="flex flex-col gap-3" role="group" aria-label={heading ?? 'Boxes'}>
      {heading !== null && (
        <Text size="lg" weight="medium">
          {heading}
        </Text>
      )}
      {boxes.map((box, at) => {
        const problems = boxProblems(boxInputOf(box))
        const messages: string[] = []
        const marked = new Set<BoxField>()
        if (problems) {
          for (const field of BOX_FIELDS) {
            const message = problems.fields[field]
            // "Enter the length." waits for a save; a number that is out of bounds is said at once
            if (message && (attempted || box[FIELD_TEXT[field]].trim() !== '')) {
              marked.add(field)
              if (!messages.includes(message)) messages.push(message)
            }
          }
          if (problems.box) messages.push(problems.box)
        }
        const why = `${boxKey(place, at)}-why`
        const link = box.buyUrl?.trim() ?? ''
        const linkName = link === '' ? null : buyLabel(link)
        return (
          <div key={at} className="flex flex-col gap-2">
            <div className="flex min-h-8 items-center justify-between gap-3">
              <Text size="sm" tone="muted" weight="medium">
                Box {at + 1}
              </Text>
              {boxes.length > 1 && (
                <Button size="sm" onClick={() => onChange(boxes.filter((_, i) => i !== at))}>
                  <span className="sr-only">Remove box {at + 1}</span>
                  <span aria-hidden="true">Remove</span>
                </Button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {BOX_FIELDS.map((field) => (
                <MeasureField
                  key={field}
                  label={FIELD_LABEL[field]}
                  unit={FIELD_UNIT[field]}
                  unitName={FIELD_UNIT_NAME[field]}
                  value={box[FIELD_TEXT[field]]}
                  onChange={(value) => change(at, FIELD_TEXT[field], value)}
                  invalid={marked.has(field)}
                  describedBy={why}
                />
              ))}
            </div>
            <div id={why} aria-live="polite">
              {messages.map((message) => (
                <Text key={message} size="sm" tone="danger">
                  {message}
                </Text>
              ))}
            </div>
            {linkName !== null && (
              <Text size="sm" tone="muted">
                Buy this box:{' '}
                <TextLink href={link} external tone="default">
                  {linkName}
                </TextLink>
              </Text>
            )}
            <TextField
              label="Link to buy this box (optional)"
              type="url"
              placeholder="https://www.uline.com/"
              value={box.buyUrl ?? ''}
              onChange={(value) => change(at, 'buyUrl', value)}
              error={attempted ? problems?.fields.buyUrl : undefined}
            />
          </div>
        )
      })}
      {groupProblem && <Text size="sm" tone="danger">{groupProblem}</Text>}
      <div>
        <Button size="sm" disabled={boxes.length >= 10} onClick={() => onChange([...boxes, { ...BLANK_BOX }])}>
          Add a box
        </Button>
      </div>
      <Text size="sm" tone="muted">
        {meaningLine(boxes)}
      </Text>
    </div>
  )
}
