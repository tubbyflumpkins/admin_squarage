---
name: settings
description: Use when changing Settings (who can sign in, roles, a reset password, the order lead time), the /account page or its change-password form, or anything that writes the users table or a password hash
---

# Settings and the account page

`/settings` is where an admin manages who can sign in and sets the order lead time. `/account` is where anyone changes their own password. This is the security-sensitive corner of the app: it creates accounts, changes roles and writes password hashes, on the `users` table labs shares. That table's shape never changes here.

## Files

```
src/settings/users.ts          roleChangeProblem, passwordProblem, MIN_PASSWORD_LENGTH, MAX_PASSWORD_BYTES (pure)
src/settings/queries.ts        listUsers (named columns, never the hash), getLeadTimeDays, LEAD_TIME_KEY
src/settings/roleStatement.ts  roleUpdate: the one SQL statement that changes a role (see below)
src/settings/passwordStatement.ts  passwordUpdate: the one statement that sets a hash and the cutoff row
src/auth/cutoff.ts             passwordProof, sessionStillValid: a session's proof of its password, and the rule
src/settings/actions.ts        addUser, setUserRole, resetUserPassword, saveLeadTime (section settings); changeOwnPassword (section account)
src/settings/UsersCard.tsx     the List (PersonChip, email, role Pill, row Menu), Add user and Reset password dialogs
src/settings/LeadTimeCard.tsx  NumberField "Due after … days", Save, one quiet line
src/settings/PasswordForm.tsx  current, new, new again (again checked here, never sent)
src/app/(office)/settings/page.tsx   requireSection('settings'): admins only; a creator lands on Home
src/app/(office)/account/page.tsx    requireSection('account'): everyone; their name, email and the form
src/shell/AccountMenu.tsx      "Change password" (to /account) for both roles
tests/e2e/settings.spec.ts
```

## Rules

- **Roles.** Stored exactly `admin` or `creator` (labs' `user` and anything else read as `creator` through `roleOf`). Nobody changes their own role; the last admin is never made a creator. There is no delete user.
- **The last admin, under concurrency.** The Neon HTTP driver has no interactive transactions, so `roleChangeProblem` (run on a fresh read) only gives the friendly answer. The guarantee is `roleUpdate`, one statement: a CTE selects the admins `for update`, and the `update users set role` runs only `where id = target and id <> actor and (role is admin or exists another admin in that CTE)`, returning `found` and `changed`. It also writes only while the actor is still in that locked set, so a demoted admin's change already in flight does not land. Two demotions at once queue on the admin rows and the second sees the first's change, so it changes nothing and answers "There has to be one admin." The e2e spec runs the statement on a temporary `users` table (rolled back) to prove it.
- **Emails.** Stored trimmed and lower case (`normalizeEmail`): labs matches the stored email exactly. `addUser` is one `insert … select … where not exists (… lower(email) = $email)`; two adds of one email at once both pass that, and the `users_email_unique` index refuses the second (Postgres `23505` on that constraint), which is the same `fields.email` answer. Any other unique violation is the general failure.
- **Passwords.** At least 10 characters (counted in Unicode code points, so an emoji is one) and at most 72 bytes of UTF-8, because bcrypt ignores everything after 72 bytes without a word. Hashed with bcryptjs at cost 10, as the stored rows are. `changeOwnPassword` takes the id from the session, never the form, checks the current password with `passwordMatches` (the compare sign-in uses), refuses a new one equal to it, and writes only `where id = me and password = the hash it checked`, so a change meanwhile is not written over.
- **Your own password goes through /account.** Your own row's menu offers only Change password (a link to `/account`); `resetUserPassword` refuses your own id. So changing your own always needs the current one.
- **Nothing secret leaves an action.** `listUsers` selects named columns only, so a hash never reaches a page. A form error says what is wrong, never what was typed. A database error (whose message can carry the query's parameters, a hash among them) goes to `failureOf`, which logs only its name, Postgres code and SQL text, never its message or parameters (`src/lib/action.ts`). Keep it that way for any new action here: no logger of its own.
- **A role change takes effect on the person's next request**: `getSessionUser` reads their row every time.
- **A password change ends sessions.** Sessions are JWTs (30 days), so the token carries a proof of the password it signed in with. `authorize` puts `passwordProof(hash, NEXTAUTH_SECRET)` on it, once (an HMAC-SHA256 of the stored hash the bcrypt compare just verified, base64url, 22 characters; it names the hash without revealing it). Only a sign-in sets it: the `jwt` callback never reads an update from the browser. It is never on the session object (the session callback also answers the browser), never logged. `getSessionUser` reads the token with `getToken` (as the middleware does, not `getServerSession`), reads the user's row, their current hash and whether they have a `session_cutoffs` row in one statement, and lets the session in only when the token's proof equals the proof of the hash stored now (`sessionStillValid`, compared with `timingSafeEqual`). The hash never leaves that function.
- **Why it is exact.** A session proves one stored hash; a change replaces the hash; whichever hash a sign-in racing the change read, its next request is compared with the hash stored then. No time is compared, so there is no window (an earlier design compared a sign-in time with the cutoff time, and a sign-in reading between the change's start and its commit got through). Two changes cannot end on the same stored hash (bcrypt salts each one), and `changeOwnPassword` refuses a new password equal to the current one.
- **The cutoff row** says only "this password has been changed since proofs began": a token with no proof (signed in before proofs shipped, or the old admin's session carried over at the swap, which shares the host, cookie and secret) is let in only while the user has no row. `changeOwnPassword` and `resetUserPassword` write the hash and upsert the row (`valid_after = now()`, kept for the record; nothing compares a time with it) in one statement (`passwordUpdate`, a CTE: the row is written only from the updated user, so both or neither; your own change is still held to the checked hash).
- **After a change.** The refused person reaches a page, gets no user and is sent to `/login?callbackUrl=…` (by `requireSection`, or the office layout's `redirectToLogin`); the login page reads the session the same way, so it shows the form and never loops. Your own change ends your own session too, so `PasswordForm` then calls `signOut` to `/login?password=changed`, where the page shows the fixed line "Password changed. Sign in with the new one." (only that exact flag, nothing from the address).
- **Labs** issues its own tokens (same secret, its own cookie on its own host) with no proof, does not compare proofs and does not read `session_cutoffs`: a labs session survives a password change made here (`docs/swap-checklist.md`). Labs is not changed. `tests/e2e/session.ts` mints tokens with the proof of the user's hash, read from the tests' database.
- **Every form with a password field is `method="post"`** (sign-in, change password, Add user, Reset password). The pages are server-rendered, so a submit before hydration is the browser's own; a form without a method would send a GET and put the passwords in the address, history and logs. A native post to a page just renders it again (200, nothing echoed): `settings.spec.ts` checks both forms with JavaScript off.
- **Lead time.** `saveLeadTime` takes a whole number 1 to 365 and upserts the `lead_time_days` row (`LEAD_TIME_KEY`) in one statement; `getLeadTimeDays` reads 30 when it is unset or unreadable. Stage 3's orders read it. The Stripe switches are stage 5 and are not drawn.

## Traps

- **The users on the development copy are the studio's real ones**, and they sign in with these rows. A spec never changes a real user's role, name, email or password: `settings.spec.ts` makes only `E2E Person`, on an address at the reserved example domain, deleted straight from the database after each test with `deleteE2EUserEmailed` (it refuses any address but an e2e one at that domain), and puts the lead time back as it found it (row removed if there was none, value restored if there was). Anything needing "the only admin" is an action test with a stand-in database, or the temporary-table test, never the real table.
- No e2e run changes a real password. The browser test of a password change ending sessions changes only the run's own E2E Creator's: it sets a known random password first, keeps the stored hash, and puts it back and deletes the cutoff row after, pass or fail, so later specs' minted sessions for that user are let in. The statement itself is also tested on temporary tables (rolled back), like `roleUpdate`.
- `PersonChip` shows the first name only, so two people can read alike in the list ("E2E"); the row menu's accessible name carries the full name (`More actions for …`).
