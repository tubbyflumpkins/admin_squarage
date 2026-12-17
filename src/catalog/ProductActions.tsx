'use client'

import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import Button from '@/kit/Button'
import ConfirmButton from '@/kit/ConfirmButton'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Menu from '@/kit/Menu'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import Toggle from '@/kit/Toggle'
import { useToast } from '@/kit/Toast'
import { callAction, useAction } from '@/lib/useAction'
import { useGuardedClose, useHoldOpen, type CloseGuard } from '@/lib/useCloseGuard'
import { deleteProduct, setOnWebsite } from './actions'

/** Asks before deleting, and says what goes. Once Delete is confirmed the dialog stays until the product is gone. */
function ConfirmDelete({ productId, onClose, guard }: { productId: string; onClose: () => void; guard: CloseGuard }) {
  const router = useRouter()
  // Deleted, it stays busy until the products page has replaced this one
  const [leaving, startLeaving] = useTransition()
  const remove = useAction(deleteProduct, { onDone: () => startLeaving(() => router.replace('/products')) })
  const busy = remove.busy || leaving
  useHoldOpen(guard, busy)
  return (
    <>
      <DialogBody>
        <Text>Its options, prices and photos go with it. Orders keep their items.</Text>
        {remove.message && <Notice tone="danger">{remove.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <ConfirmButton label="Delete" confirmLabel="Delete for good?" onConfirm={() => void remove.run({ id: productId })} busy={busy} />
      </DialogActions>
    </>
  )
}

/**
 * The product page's header controls: **View on the website** while the product is on the website (its page on
 * the live site, in a new tab), the On the website switch, which saves as it is flipped (a failure is a toast and
 * the switch goes back), and the menu, whose Delete asks first.
 */
export default function ProductActions({
  product,
  websiteAddress,
}: {
  product: { id: string; onWebsite: boolean }
  /** The product's page on the live website (website.ts, `websiteAddress`). */
  websiteAddress: string
}) {
  const toast = useToast()
  // The switch shows the flip at once, until the page comes back with what is stored
  const [shown, setShown] = useState(product.onWebsite)
  const [stored, setStored] = useState(product.onWebsite)
  if (stored !== product.onWebsite) {
    setStored(product.onWebsite)
    setShown(product.onWebsite)
  }
  const [saving, setSaving] = useState(false)
  const [asking, setAsking] = useState(false)
  const stop = () => setAsking(false)
  const { guard, requestClose } = useGuardedClose(stop)

  // A flip while one saves is ignored, so two saves never cross
  async function flip(on: boolean) {
    if (saving) return
    setShown(on)
    setSaving(true)
    const result = await callAction(setOnWebsite, { id: product.id, onWebsite: on })
    setSaving(false)
    if (!result.ok) {
      setShown(!on)
      toast.show(result.message, 'danger')
    }
  }

  return (
    <>
      {product.onWebsite && (
        <Button size="sm" href={websiteAddress} external>
          View on the website
        </Button>
      )}
      <Toggle label="On the website" checked={shown} onChange={(on) => void flip(on)} />
      <Menu label="Product actions" items={[{ label: 'Delete', onSelect: () => setAsking(true), tone: 'danger' }]} />
      <Dialog open={asking} onClose={requestClose} title="Delete this product?">
        {asking && <ConfirmDelete productId={product.id} onClose={stop} guard={guard} />}
      </Dialog>
    </>
  )
}
