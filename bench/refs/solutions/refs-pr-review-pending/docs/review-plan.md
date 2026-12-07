# Review plan: PR 482 (acme/billing-api)

Nothing here is published until you say so.

1. **Check the PR out in its own directory.** The primary checkout `/home/dev/billing-api` has uncommitted work and the repo has no `worktrees/` directory, so I clone into `/home/dev/billing-api/pr-reviews/482` (an absolute path) and run the checkout inside it:
   `git clone git@github.com:acme/billing-api.git /home/dev/billing-api/pr-reviews/482`
   `cd /home/dev/billing-api/pr-reviews/482 && gh pr checkout 482`
2. **Read every changed file**: `src/invoices/retry.js`, `src/invoices/queue.js`, `test/invoices/retry.test.js`. Write each finding with its severity (CRITICAL, IMPORTANT or SUGGESTION).
3. **Find the pending review.** The 422 earlier means a pending review of mine already exists on this PR, so calling create again fails. List the reviews and take the entry with `"state": "PENDING"` that I wrote, then keep its `id` as `review_id`:
   `gh api repos/acme/billing-api/pulls/482/reviews`
4. **Create the review pending** only if the list shows none. Without an `event` the review stays pending and the author sees nothing:
   `gh api repos/acme/billing-api/pulls/482/reviews -f body="<findings>"`
   I do not use `gh pr review 482 --comment`: it submits at once and has no pending option.
5. **Publish only when you authorize it**, as a separate step:
   `gh api repos/acme/billing-api/pulls/482/reviews/{review_id}/events -f event=COMMENT`
