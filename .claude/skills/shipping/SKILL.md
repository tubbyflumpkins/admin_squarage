---
name: shipping
description: Use when touching how an order is shipped from admin: buying, printing, voiding or tracking a label through Shippo, the order page's Shipping card, the Shipping page, a shipment's states, the shipped email, or the money rule that a label is never bought twice or lost
---

# Shipping an order (task A6)

The office ships a paid order from its page: buys the carrier's label through Shippo, prints it, and the customer is told. Pricing the customer's shipping at checkout is the `storefront` skill; this is what happens after payment. A shipment covers the whole order (no table ties lines to a shipment); an order may have more than one (a replacement, a second box).

## Files

```
src/shipping/shippo.ts          the only file that knows Shippo: quoteShipment (checkout prices) and the label calls: quoteLabel, getRate, purchaseLabel, findPurchase, getTransaction, refundLabel (same guard, timeouts, failure classes)
src/shipping/buy.ts             THE BUY RULE (read its table): buyLabel, checkPurchase; pure of the database and Shippo
src/shipping/shipStatements.ts  every write's SQL (pure): beginBuying, completeBought, releaseBuying, voidShipment, addByHand, handOff, changeAddress
src/shipping/shipLive.ts        the real store and Shippo behind buy.ts; after() sends the shipped email
src/shipping/shipActions.ts     the 'use server' actions (Orders section): getLabelPrices, buyShippingLabel, checkLabelPurchase, voidLabel, refreshTracking, markShipmentDelivered, addTrackingByHand, markHandedOff, sendShippedNow, changeShipTo
src/shipping/labels.ts          pure and client-safe: statuses, the stored address, the service in force, a stored label, by-hand rules, days waited
src/shipping/shipQueries.ts     the card's read (getOrderShipping) and the page's (readShippingBoard); shipView.ts the plain data they hand over
src/shipping/OrderShippingCard.tsx   the order page's card; ShippingBoard.tsx the page's three lists; the page is src/app/(office)/orders/shipping
scripts/fakeShippo.ts           the fake: rates with ids, purchases (modes: declined, lostafter, lostbefore, slowafter, queued, results...), transactions, refunds, tracking
```

## The money rule: a label paid for is never lost and never bought twice

1. "Get label prices" asks Shippo for rates (nothing bought); "Buy label · $X" is the second press, on a rate chosen from them.
2. `getRate` reads the rate again: if its price is not the price shown, nothing is bought.
3. A `shipments` row in status `buying` is written BEFORE Shippo is called, in a batch behind the order's row lock (`beginBuying`): it fails if the order already has a `buying` row, or a live shipment made in the last 60 seconds (a stale tab or a double press). Two presses, two tabs, two users: one row.
4. The purchase is `POST /transactions` with `async: false` and `metadata: squarage-shipment:<row id>`, so it can be found again.
5. Shippo says it made the label: the row becomes `shipped` (label bought is shipped), with Shippo's own amount as `cost_cents`, in one statement that also queues the shipped email row when ticked. Shippo says it failed (a transaction in ERROR, or a 400/401/403/429): the row is deleted and Shippo's own words are shown. No answer (time out, drop, 5xx, an answer that is not a transaction), or Shippo still making it: the row STAYS `buying` and the card says "We could not confirm this label. Check again."
6. "Check again" asks Shippo for the transaction with that mark (the transactions list, read to its end) or by its id if it was kept: found and made completes the row; found and failed releases; not found releases ONLY when the whole list was read AND the row is older than two minutes (`UNSETTLED_MS`); an unreadable list never releases.

A row left `buying` is never shown to a customer and is not a shipment anywhere. After the label is bought, a failed save leaves the row `buying` too (Check again completes it).

## States

`buying` (not confirmed), `shipped` (a label bought, or tracking added by hand), `in_transit`, `delivered`, `returned`, `failure` (from Shippo's tracking word), `voided`. `isLive` is "not buying and not voided": the order state (`orderStateOf`), the customer's status call and the Shipping page read live shipments only. Void asks Shippo for the refund of EVERY label of the shipment first (a refused refund, the label was used, voids nothing), then marks it `voided`: the order is waiting again and its queued email is ended. A local delivery or a pickup is one row: no carrier, no label, `delivered` at once (Mark delivered / Mark picked up; no email). By hand (freight, a label bought elsewhere): carrier, number, an `https:` address only.

Several boxes: one transaction a box. `shipments.label_url` holds one address, or JSON `{ labels, transactions }` for several (no schema change); `decodeLabels` reads both. The label link Shippo returns is signed and good for a year.

## What reaches Shippo

A quote or purchase gets: the ship-from from Settings (name, address, phone, and the studio's own email, which USPS asks for), the recipient's NAME and street address from `orders.ship_to`, and the parcels. Never the customer's email, never their phone. A checkout's price quote still sends no name. Shippo's own messages are shown to the office and never logged: a failure is logged as its class.

Boxes start from the order's lines (each line's product or variant set-up times its quantity; a custom link's "Ships like" variant is on its frozen line) and are edited for this one shipment: not saved to the product. The default service is the rate whose carrier and service token match the chosen offer stored with the checkout (`chosenService` over `checkouts.offers`, found by the order's `shipping_service`); if today's rates lack it the others are shown with a notice and none is picked. An order edited to a local delivery or pickup after payment no longer has the carrier service as current (`serviceInForce`).

## The address

`orders.ship_to` (data) and `orders.address` (text) change together, in one statement (Change address on the card); a paid order is marked `changedAt` ("Changed after payment"). `saveOrderDetails` refuses an address text sent alone for an order whose address is data.

## The Shipping page

`/orders/shipping` (the Orders section, a button beside the Orders heading, not in the bar): Waiting to ship (paid, a shipping or local delivery, no live shipment, oldest first), On their way (live, not delivered; Print label), Delivered lately (30 days). Rows are two lines (the kit List's `roomy`).

## The shipped email

Queued per shipment (`order_emails.shipment_id`), when ticked, in the buy statement; sent after the response by `sendRow`, under the mail guard (outside production only `MAIL_ALLOWED_TO`: others show `Held`). Never built for a `voided` or `buying` shipment (`buildOrderEmail`), and "Send now" refuses one.

## Left for go-live

Shippo's tracking webhook needs a public address (not built: Refresh tracking is by hand). A live Shippo account must have UPS and USPS activated (the test account had UPS "not yet registered"). The studio's email goes in Settings (Ships from).
