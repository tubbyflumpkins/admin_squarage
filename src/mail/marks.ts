// The marks an order_emails row carries in `error` while its status stays 'queued' (the column has no more states
// than 'queued', 'sent' and 'failed'): a claim in progress, and a message the guard held on this machine.

export const SENDING_PREFIX = 'sending '
/** The words a held row starts with (guard.ts' HELD_WORDS all do). */
export const HELD_PREFIX = 'Held:'
