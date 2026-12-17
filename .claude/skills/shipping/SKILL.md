---
name: shipping
description: Use when touching how an order is shipped from admin: buying, printing, voiding or tracking a label through Shippo, the order page's Shipping card, the Shipping page, a shipment's states, the shipped email, or the money rule that a label is never bought twice or lost
---

# Shipping an order (task A6)

The office ships a paid order from its page: buys the carrier's label through Shippo, prints it, and the customer is told. Pricing the customer's shipping at checkout is the `storefront` skill; this is what happens after payment. A shipment covers the whole order (no table ties lines to a shipment); an order may have more than one (a replacement, a second box).

## Files

```
src/shipping/shippo.ts          the only file that knows Shippo: quoteShipment (checkout prices) and the label calls: quoteLabel, getRate, purchaseLabel, findPurchase, getTransaction, listLabelsOf (every label of a shipment's rate, strict), refundLabel (same guard, timeouts, failure classes)
src/shipping/buy.ts             THE BUY RULE (read its table): buyLabel, checkPurchase; pure of the database and Shippo
src/shipping/shipStatements.ts  every write's SQL (pure): beginBuying, completeBought, releaseBuying, voidShipment, addByHand, handOff, changeAddress
src/shipping/shipLive.ts        the real store and Shippo behind buy.ts; after() sends the shipped email
src/shipping/shipActions.ts     the 'use server' actions (Orders section): getLabelPrices, buyShippingLabel, checkLabelPurchase, voidLabel, refreshTracking, readShipmentLabels, markShipmentDelivered, undoShipmentDelivered, addTrackingByHand, markHandedOff, sendShippedNow, changeShipTo
src/shipping/labels.ts          pure and client-safe: statuses, the stored address, the service in force, a stored label, by-hand rules, days waited
src/shipping/shipQueries.ts     the card's read (getOrderShipping) and the page's (readShippingBoard); shipView.ts the plain data they hand over
src/shipping/OrderShippingCard.tsx   the order page's card; ShippingBoard.tsx the page's three lists; the page is src/app/(office)/orders/shipping
scripts/fakeShippo.ts           the fake: rates with ids, purchases (modes: declined, lostafter, lostbefore, slowafter, queued, results, slowsecond...), transactions, the list (modes: error, short, siblingserror), refunds, tracking
```

## The money rule: a label paid for is never lost and never bought twice

1. "Get label prices" asks Shippo for rates (nothing bought). The quote's shipment carries the mark `squarage-order:<order id>` (Shippo's shipment `metadata`). "Buy label · $X" (or "Buy another label · $X" when the order already has one) is the second press, on a rate chosen from them. The press carries the boxes, the price shown and the number of live shipments the page showed.
2. Before anything is written, `buyLabel` ties the rate to this order as it is now: it reads the rate (the price must equal the price shown, in cents), then Shippo's own shipment for the rate: its mark must be this order's, its `address_to` (name, street, line 2, city, state, ZIP) and its parcels must equal what the order holds now and the press sends. Any difference: "The address or boxes changed. Get label prices again." The number of boxes comes from Shippo's shipment, never the browser. A rate that already has a transaction at Shippo is not bought again. A fully refunded order (`stripe_paid_cents` > 0 and refunded >= paid) and a cancelled one never reach Shippo for prices or a purchase (a part refund can ship).
3. A `shipments` row in status `buying` is written BEFORE Shippo is called, in a batch behind the order's row lock (`beginBuying`): it fails if the order already has a `buying` row, a live shipment made in the last 60 seconds, or a number of live shipments other than the one the page showed (so a second label is only a deliberate one: "This order already has a label. Reload the page.").
4. The purchase is `POST /transactions` with `async: false` and `metadata: squarage-shipment:<row id>`.
5. Shippo made the label: the row becomes `shipped` (label bought is shipped), with Shippo's own amount as `cost_cents` (read from the rate if the transaction has none), every label and the number of boxes stored, in one statement that also queues the shipped email row when ticked (if a Check again completed the row first, the email is queued after). Releasing statuses, because Shippo said it made nothing: an ERROR transaction, 400, 401, 403, 404, 422, 429 (it refused before doing the work; the row is deleted and Shippo's words shown). Never releasing: time out, drop, 5xx, 408, 409, an answer that is not a transaction, a transaction still being made: the row STAYS `buying`.
6. "Check again" (`checkPurchase`) asks Shippo for the transaction with that mark (the list read to its end) or by its id (an id Shippo answers 404 for is looked for by the mark instead, so a row is never stuck on an id that cannot be read), with every other label of its rate: made, the row is completed (with its cost and boxes); given back already, it is completed as `voided` (a record that money went and came back); failed, the row is deleted with Shippo's words; being made or in a state we do not know (its word is said), it stays. **Not found never releases a row**, however old.
7. The owner's "Release" (`releaseUnconfirmed`; it never deletes what Shippo did not refuse): only from 30 minutes (`RELEASE_AFTER_MS`) after the row was made, only after a FRESH full read of Shippo: a label that has appeared is saved instead; none, or a state we do not know, releases; an unreadable list never does. Two presses, worded "Shippo has no record of this label. Release it", with "Only do this if no label arrived. If one shows up later in Shippo, void it there."

**A release keeps a record**: the row becomes `voided` with its transaction id if any and a `released` mark (who, when, Shippo's word) in the stored labels; the card lists it as "Released attempt". Check again on it looks for the attempt's label by its mark: one that turned up is recorded (`found`), said loudly, and Void label refunds it. Only a plain Shippo refusal deletes a row (nothing was at stake). Remove tracking / Undo delivered also keep the row (`voided`, a waiting email ended, a sent one told to the office); a delete would take the email record with it.

Before the insert, the address compared with Shippo's shipment is tested again inside the insert's own statement (`addressIs`: text compared exactly after trimming the characters JavaScript's `trim()` strips (`JS_TRIM`, handed to `btrim`, which alone strips only spaces), no case folding on either side, the state alone upper-cased), so a Change address in between buys nothing.

A row left `buying` is never shown to a customer and is not a shipment anywhere; the order is busy while it stands.

## States

`buying` (not confirmed), `shipped` (a label bought, or tracking added by hand), `in_transit`, `delivered`, `returned`, `failure` (from Shippo's tracking word), `voided`. `isLive` is "not buying and not voided": the order state (`orderStateOf`), the customer's status call and the Shipping page read live shipments only. Void asks Shippo for the refund of EVERY label of the shipment, each outcome kept; only when every label is refunded is the shipment `voided` (the order waiting again, its queued email ended). Until then the stored labels remember which were refunded and keep only the files of the labels that still stand (a refunded label is no longer one press from the printer), the card says "1 of 3 labels refunded. Void again to finish.", the customer still sees the shipment, and a retry asks only for the rest. That record is written only on a live shipment (`rememberRefunded`), so a second void pressed in another tab cannot write over the first's. A shipment with no Shippo label (by hand, a delivery done) is not voided: "Remove tracking" / "Undo delivered" deletes it, with no Shippo call. A local delivery or a pickup is one row: no carrier, no label, `delivered` at once (Mark delivered / Mark picked up; no email), written behind the order's row lock like every other shipment write (`handOffBatch`). By hand (freight, a label bought elsewhere): carrier, number, an `https:` address only.

**Mark delivered on a Shippo label has a way back**: Undo delivered (`undoShipmentDelivered`, two presses, a batch behind the order's lock: `undoDelivered`) sets a delivered row that has a Shippo transaction to `shipped` with `delivered_at` null. Shippo is not asked. A carrier's later DELIVERED sets it again; any other carrier word never moves a delivered row (Refresh tracking then says "Marked delivered already."). Void label is hidden on a delivered row and refused by the server ("Undo delivered first."); after the undo it shows again. A hand shipment's own Undo (`removeShipment`) is a different thing: it takes the row off.

**The labels of a shipment are Shippo's list, not the record alone.** A purchase of several boxes is answered with the first label; the others are read once, by the rate (`GET /transactions/?rate=`). That read can fail or come back short (a label not listed yet, or still `WAITING`), and the row is then saved `shipped` with fewer labels than `boxes` (`labelsShort`). Every one of them was paid for. So:

- `voidLabel` ALWAYS reads Shippo's own list of the shipment's rate first (`readLabels` over `listLabelsOf`: strict, it throws when the transaction or the list cannot be read), writes what it learned into the stored labels at once, and asks a refund for every label in that list. If the read fails the void is refused ("Shippo could not list this shipment's labels. Nothing was voided. Try again."): no refund is asked, nothing is marked. A label still being made keeps the shipment from being voided ("Void again in a minute.").
- `refreshTracking` and the card's **Read labels again** (`readShipmentLabels`) read the same list when the record is short, and save the rest (`rememberLabels`, compare and set on the stored value, so a void written in between is never undone).
- The card says "1 of 2 labels read. The rest were paid for too. Read them again." with the button until the list is whole; the Shipping page says "1 of 2 labels read" in the row; a voided shipment whose list was never whole keeps a quiet line saying so.
- The list itself is not taken on trust (`listRateTransactions`): it asks for a page of 100 (Shippo's default is 5; a shipment has at most 20 labels) and is `malformed`, so every caller refuses, when the answer has a `next` page, a row of another rate or of none, or a row with no id. A short list that looked whole would lose a paid label at a void, or let a used rate be bought again. The fake answers both wrong shapes (`list: nofilter`, `list: smallpages`).
- `withShippoList` (labels.ts) is the merge: listed labels that were made are added after the ones on record (not one `waiting`, not one `failed`); the files to print are the standing ones.
- The fake answers the short read (`list: short`), the failed read (`list: siblingserror`) and a second label still being made (`purchase: slowsecond`). A fake kinder than Shippo hid the last real bug here: keep these modes when the fake changes.

Several boxes: one transaction a box. `shipments.label_url` holds one address, or JSON `{ labels, transactions, boxes?, refunded? }` (no schema change); `decodeLabels` reads both. **Any future reader of this column, in this app or the other app that shares the database, must read it that way: a multi-box shipment's value is JSON, not an address.** The label link Shippo returns is signed and good for a year.

## What reaches Shippo

A quote or purchase gets: the ship-from from Settings (name, address, phone, and the studio's own email, which USPS asks for), the recipient's NAME and street address from `orders.ship_to`, and the parcels. Never the customer's email, never their phone. A checkout's price quote still sends no name. Shippo's own messages are shown to the office and never logged: a failure is logged as its class.

Boxes start from the order's lines (each line's product or variant set-up times its quantity; a link's shelf line has no product or variant on file, so it has no boxes and the office types them: nothing reads a link's "Ships like") and are edited for this one shipment: not saved to the product. The default service is the rate whose carrier and service token match the chosen offer stored with the checkout (`chosenService` over `checkouts.offers`, found by the order's `shipping_service`); if today's rates lack it the others are shown with a notice and none is picked. An order edited to a local delivery or pickup after payment no longer has the carrier service as current (`serviceInForce`).

## The address

`orders.ship_to` (data) and `orders.address` (text) change together, in one statement (Change address on the card); a paid order is marked `changedAt` ("Changed after payment"). `changedAt` is the LAST change only: no history of earlier addresses is kept. A live shipment made before `changedAt` shows "A label was bought for the old address. Void it and buy again." `saveOrderDetails` refuses an address text sent alone for an order whose address is data.

## The Shipping page

`/orders/shipping` (the Orders section, a button beside the Orders heading, not in the bar): Waiting to ship (paid, not cancelled, not refunded in full, a shipping or local delivery, no live shipment, oldest first; an order with an unconfirmed `buying` row says "Label not confirmed"), On their way (live, not delivered, a cancelled order's too with "Cancelled", returned and failed ones with their word; Print label), Delivered lately (30 days). Rows are two lines (the kit List's `roomy`).

## The shipped email

Queued per shipment (`order_emails.shipment_id`), when ticked, in the buy statement; sent after the response by `sendRow`, under the mail guard (outside production only `MAIL_ALLOWED_TO`: others show `Held`). Never built for a `voided` or `buying` shipment (`buildOrderEmail`), and "Send now" refuses one.

## Left for go-live

Shippo's tracking webhook needs a public address (not built: Refresh tracking is by hand). A live Shippo account must have UPS and USPS activated (the test account had UPS "not yet registered"). The studio's email goes in Settings (Ships from).

## What the card tells the office

- A voided shipment whose email was sent: "The customer was emailed this tracking before the label was voided. Tell them." (no automatic email). Its cost reads "refund asked" until Check refund finds Shippo's own word REFUNDED on every label (remembered as `settled` in the stored labels).
- "Refunded in full" is one SQL rule (`shipStatements.ts:refundedInFull`) read by the buy, the eligibility read, the card, by-hand and the Shipping page.
- Add tracking by hand refuses a number the order already has (under the order's row lock, so two presses at once make one row and one email); a different number is accepted at any time.
- A voided label's refund is read from Shippo's own words: REFUNDED is final ("refunded"); REFUNDPENDING or a queued refund is "refund asked <day>" (the day kept in the stored labels, `askedAt`), and after 14 days "Not refunded after 14 days. Ask Shippo."; REFUNDREJECTED, REFUNDERROR or ERROR is a warning and never reads as money back; a plain SUCCESS means the label still stands and the refund never registered ("Shippo shows this label as still good. The refund did not register. Void it again, or look at it in Shippo.", with **Void label** on the voided row: `voidLabel` asks again for each label that is not refunded and the record goes back to "refund asked"); any other word is shown as Shippo's. Check refund reads them, and on a shipment voided with fewer labels on record than boxes it reads Shippo's list of the rate first, so a label nobody asked a refund for is found.
- In Shippo's real transactions LIST a row's `rate` is a string id (a single transaction's is an object): the mark path, the sibling match and the cost (read from the rate when the row has none) all work with a string.
- **Real Shippo returns a parcel's sides longest first, as four-decimal text** (sent 18 x 18 x 34, read back 34.0000 x 18.0000 x 18.0000), so a rate's boxes are compared as a set of sorted numbers (`labels.ts:shipmentDifference`), and a refusal says whether the address or the boxes changed. The fake answers the same way.
- USPS is refused by Shippo without a sender email: with none in Settings (Ships from) a USPS rate is listed with a note and cannot be bought, and the server refuses it before Shippo is called. A carrier that is not switched on (Shippo's own sentence, matched on "not yet registered" or "Activate Account") is said in the studio's words first. An answer with no rates and no reason, or with a reason that passes by itself (Shippo's words matched for a time out, "temporarily", "try again", "unavailable", a throttle: `PASSING` in shipActions.ts), is asked once more after 1.5 seconds; still empty, it reads "Shippo sent no prices this time." (with Shippo's words after it), never "no service for that address". Any other reason is not asked again and is shown as Shippo's. Today's price is shown against what the customer paid. A two-press confirm on the card stays 30 seconds.
