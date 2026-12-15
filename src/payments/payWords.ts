// What the customer's pay page says (PayPage.tsx). Pure, so the browser specs read the same words.

export const PAY_CLOSED = 'This link is not active. Write to us and we will send a new one.'
export const PAY_PAID = 'This order is paid. Thank you.'
export const PAY_CLEARING = 'Your bank payment is on its way. It can take a few business days.'
export const PAY_REFUNDED = 'This order was refunded.'
export const PAY_CONFIRMING = 'Thank you. We are confirming your payment.'
export const PAY_RETRY = 'That did not work. Reload the page to try again.'
export const PAY_FAILED = 'Something went wrong on our side. Try again in a minute.'
export const TAX_AT_CHECKOUT = 'Tax is worked out at checkout.'
export const PAY_CHANGED = 'This order changed. Reload the page.'
export const PAY_LOADING = 'Loading the payment form.'
export const PAY_SHOW_FORM = 'Not paid yet? Show the payment form.'

/** What the page shows when the checkout has no form for it (checkout.ts's CheckoutProblem): nothing to pay here now, a payment being confirmed, or try again. */
export const PROBLEM_WORDS = { closed: PAY_CHANGED, confirming: PAY_CONFIRMING, retry: PAY_RETRY } as const
