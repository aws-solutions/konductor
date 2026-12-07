# Spend reservations in core/spend.js: a proposal for Fable (D-369, pair 5)

Written 2026-12-07. Nothing is built. Fable rules on it; until then the two ledgers stay two modules.

## The problem

The bench has two spend ledgers.

- Cap's ledger (`bench/runner/lib/credit-ledger.js`, counted by `bench/core/spend.js`) writes one line after each
  run or judge call. It stops new work at 90 % of a budget and hard at 100 %.
- The skill benchmark's ledger (`scripts/bench/lib/ledger.js`) writes a line before a call (a reservation at the
  call's p90 cost) and a second line after it (the real cost). One locked file is shared by parallel jobs.

A spend rule changed in one does not reach the other. The cap guard only sees a call after it ends, so two jobs
that start together can both pass the check and then both overspend. The skill ledger does not have that gap.

## What the proposal changes

Add the reservation model to `core/spend.js`, the one spend count both already use, and let cap's guard use it.
The skill ledger keeps its file format; it only starts reading its totals through the shared code.

1. Two row types in one file: `reserve` (before the call: id, unit, amount at p90, expiry) and `settle` (after:
   same id, real cost). A settle row replaces the reserve row with the same id. A row with no `type` is a plain
   finished call, as today, so every old ledger still reads the same.
2. `totalsOf` skips reserve rows that have a settle row, and counts a reserve row with no settle row as spent
   once its expiry has passed (the call may have been paid for; this is the rule the skill ledger has now).
   A new `openReservations(entries, now)` returns the live ones.
3. The guard asks one question: spent plus live reservations plus this call's reservation, against the budget.
   Check and reserve happen in one step under a lock file, as in the skill ledger.
4. The unit rule stays: credits and USD never add together, and an unknown cost still counts at the floor.

## Cost and risk

- Every paid path that calls the cap guard gets a reservation step. That is the real size of the change:
  `run`, `judge`, `cap` paid calls and the bash chains that read the ledger. Each needs its call's p90, which
  today only the skill benchmark's cost profile holds.
- A crashed job leaves a reserve row open until its expiry. The budget is held that long. The skill ledger
  accepts the same cost.
- A lock that cannot be taken must refuse the call. Cap's ledger has no lock today, so its parallel jobs
  would start to wait on one.
- Old readers of a new file would count a reserve row as a finished call. So readers move first (they skip
  reserve rows), and writers start after.

## Order of work if Fable says yes

1. `core/spend.js` reads `reserve` and `settle` rows, with tests: settled replaces reserved, an expired open
   reserve counts as spent, a reserve with no expiry is refused. No writer changes.
2. The skill ledger reads its totals through it; its own test suite stays green.
3. Cap's guard takes a reservation (credits first), behind a flag, with a test where two jobs start together.
4. Flag on for one paid path, then the rest. Pair 7 (the Claude Code runners) follows this.

## Questions for Fable

- Does the guard get a p90 per call kind from a profile, or does each paid path pass its own worst case?
- Is a lock acceptable in cap's ledger, given that the owner's bash chains append to it?
- Is pair 5 worth the change, or is "kept two, with one shared count" the right end state?

My pick: yes to steps 1 and 2 now (they change no paid path), and rule on step 3 after seeing them.
