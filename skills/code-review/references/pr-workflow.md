# Code review: PR workflow

Read this before you create a PR, review a PR or diff from another developer, or address PR feedback. The rules in `SKILL.md` (Explicit Publish Authorization, the Review Checklist, Writing Findings) apply to every step here, and `SKILL.md` wins on any difference.

## Create PR

1. Run `git diff main...HEAD` to capture the full diff of changes
2. Verify all changes are intentional — no debug code, no unrelated files
3. Write a clear PR description: what changed, why, and how to test (see
   PR Description Concision in `SKILL.md`)
4. Submit as a draft by default: `gh pr create --draft --title "..." --body
"..."`. Only create it ready for review when authorized (see Explicit
   Publish Authorization in `SKILL.md`): omit `--draft`, or run `gh pr ready
<number>` afterward.

## Review Diff

1. Before checking out, determine whether a checkout already exists for
   this PR — check in this order, and stop at the first match. In every
   case, record the exact directory the code is (or will be) checked out
   in — a worktree's own location, or an explicit regular directory — as
   an absolute path, never a relative one, and never a tool's implicit
   default. (Agents have been observed resolving a relative path against
   the wrong working directory when a tool call's implicit working
   directory differed from what was assumed.)
   1. **Current checkout.** Run `git branch --show-current` (or
      `git status`) in the present working directory. If it matches this
      PR's branch name, use it directly — record the current working
      directory (via `pwd`) as its absolute-path location. No new
      checkout needed.
   2. **Existing worktree.** Run `git worktree list` and look for an
      entry whose branch name or recent commit content matches the PR.
      If found, reuse it at the absolute path listed exactly.
   3. **No existing checkout.** Create one at an absolute directory path
      you choose, not your primary checkout: if the project uses git
      worktrees (a `worktrees/` directory convention), add one with
      `git worktree add <path> <branch>`. Otherwise, clone into a
      dedicated `pr-reviews/<PR-number>` directory under the repo root —
      parallel to the `worktrees/<name>` convention above, not an
      improvised scratch path — then run `gh pr checkout <number>` from
      inside it; running it in place on your primary checkout can carry
      over uncommitted changes.
2. Read every changed file completely before commenting
3. Classify each finding by severity (CRITICAL / IMPORTANT / SUGGESTION)
   and write it up as described in Writing Findings in `SKILL.md`
4. Focus on: correctness, security, error handling, type safety, atomicity
5. Create the review as a pending draft first, and submit it as a separate,
   explicit step:
   - `gh api repos/{owner}/{repo}/pulls/{number}/reviews -f body="<findings>"`
     leaves the review in a PENDING state, since no `event` was given.
     Nothing is visible to the PR author yet. Capture the `id` field from
     this call's response as `review_id`: the submit step in the next
     bullet needs it. GitHub allows only one pending review per user per
     PR, so calling `create` again on the same PR fails instead of opening
     a fresh pending review — if `create` fails, or if `review_id` was
     lost or misremembered, recover the existing pending review with
     `gh api repos/{owner}/{repo}/pulls/{number}/reviews` and find the
     entry with `"state": "PENDING"` authored by you. That list-reviews
     lookup is the first thing to try after any failed `create` call, not
     only after losing the id.
   - Submit it only when authorized (see Explicit Publish Authorization
     in `SKILL.md`): `gh api
repos/{owner}/{repo}/pulls/{number}/reviews/{review_id}/events -f
event=COMMENT` (or `APPROVE` / `REQUEST_CHANGES`).
   - `gh pr review <number> --comment --body "..."` submits right away and
     has no pending option. Prefer the pending-review calls above so the
     findings can be checked before anyone else sees them.

## Address Feedback

1. Read all comments on the PR before making changes (`gh pr view <number> --comments`)
2. Fix all CRITICAL findings — these block merge
3. Fix IMPORTANT findings unless you document why not
4. Respond to every comment — even SUGGESTIONs get an acknowledgment. A
   reply to an individual PR comment goes out right away; GitHub has no
   draft option for a standalone comment reply. Confirm with the user
   before each individual reply (see Explicit Publish Authorization
   in `SKILL.md`): one confirmation per reply, not one confirmation covering a
   whole batch of comments.
5. Push updated commits and re-request review
