# Auth v2

## What is built

- Sessions live in `src/auth/session.ts` and expire after a fixed time.
- Refresh tokens rotate on every use, and a reused refresh token signs the user out everywhere.
- Every session is bound to the device that created it.
- Login is rate limited per account.

## Next

- Passkeys as a second factor.
- An admin page to list and end a user's sessions.
