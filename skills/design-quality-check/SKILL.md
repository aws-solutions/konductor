---
name: design-quality-check
description: 'Scores a design doc for writing quality, structure and KISS/YAGNI, and says what a reviewer will still raise. Use when asked if a doc is ready for review. Triggers: "check doc quality", "slop detection", "is this doc ready". Not for writing or restructuring (use design-doc-guidelines).'
version: 1.0.5
tags: [skill, design, quality, slop-detection, completeness, clarity, checker]
---

# Design Quality Check

## When to Use

Use this skill when:

- Running the final quality gate before design review submission
- Invoked as the first quality gate step in design review workflows
- Engineer asks to check doc quality, detect filler language, or verify KISS/YAGNI compliance
- Engineer asks whether a doc is ready, good enough, or review-ready

Do NOT use when:

- Writing or restructuring the doc, or a full checklist review including diagram accuracy → use `design-doc-guidelines`
- Rewriting prose to remove AI writing patterns → use `humanize-writing`

## Steps

1. **Load document** - Accept a markdown file path or inline content. Report section count and approximate word count.

2. **Structural completeness check** - Verify the document contains all required outside-in sections:
   - Problem / Background
   - Requirements (if the doc has requirements)
   - Solution Overview
   - Decision Requested (if the doc asks reviewers to settle an open decision)
   - How It Works (with at least one diagram reference)
   - Implementation Details / Plan (one section can cover both)
   - Architecture Decision Records (if the doc has decisions; at least one ADR)

   The list follows `design-doc-guidelines` Structure (outside-in). Match a section by its content, not its exact heading. Flag each missing required section as an issue of type `missing_section`, and a conditional one only when its condition holds.

3. **Slop detection** - Scan every paragraph for the following issue types:

   | Type                    | Examples                                                                                                   | Severity   |
   | ----------------------- | ---------------------------------------------------------------------------------------------------------- | ---------- |
   | `filler_phrases`        | "it is worth noting", "needless to say", "as mentioned above", "in order to", "it should be noted that"    | SUGGESTION |
   | `hedge_words`           | "might", "could potentially", "may or may not", "somewhat", "fairly" (when used to avoid commitment)       | SUGGESTION |
   | `unsupported_claims`    | Performance/latency/cost assertions with no evidence URL or measurement                                    | IMPORTANT  |
   | `passive_voice_overuse` | >30% passive constructions in a section                                                                    | SUGGESTION |
   | `circular_reasoning`    | Justification restates the claim without adding evidence (e.g., "we chose X because X is the best choice") | IMPORTANT  |
   | `yagni_violation`       | Features, abstractions, or extensibility points not required by stated requirements                        | IMPORTANT  |
   | `missing_section`       | Required section absent                                                                                    | IMPORTANT  |

4. **Complexity scoring** - For each decision or design choice, check:
   - Is the simplest option chosen, or is complexity justified by a stated requirement?
   - Are there abstractions with no current use case?

   Flag unjustified complexity as `yagni_violation`.

   While you read, keep a short list of design gaps outside the step 3 types (used in step 6): a stated requirement the design does not show it meets, a failure, rollback, restart or staleness path that is missing, a loop or ordering hazard, a number with no sizing, a decision with no alternative weighed. These never change the score.

5. **Score** - Count the IMPORTANT issues (`missing_section` issues included), the SUGGESTION issues and the missing sections, then run the score script. It applies the Rubric table below:

   ```bash
   ROOT="$(git rev-parse --show-toplevel 2>/dev/null)"
   PROJECT="" CHECKOUT=""
   [ -n "$ROOT" ] && [ -f "$ROOT/.konductor/manifest" ] && PROJECT="$ROOT/.konductor/skills/design-quality-check"
   [ -n "$ROOT" ] && grep -qs '"name": *"konductor"' "$ROOT/.claude-plugin/marketplace.json" && CHECKOUT="$ROOT/skills/design-quality-check"
   SCRIPT=""
   for d in "${CLAUDE_SKILL_DIR}" "${SKILLS_HOME:-$HOME/.konductor/skills}/design-quality-check" "$PROJECT" "$CHECKOUT"; do
     [ -n "$d" ] && [ -f "$d/scripts/score.py" ] && { SCRIPT="$d/scripts/score.py"; break; }
   done
   [ -n "$SCRIPT" ] || { echo "ERROR: score.py not found; score by hand" >&2; exit 1; }
   python3 "$SCRIPT" --important <N> --suggestion <N> --missing-sections <N>
   ```

   Replace each `<N>` with its count. It prints, for example, `{"score": 3, "gate": "Advance with revision notes", "advance": true, ...}`. If the block prints `ERROR:` or `python3` is missing, read the Rubric table and score by hand. Say so in a few words after the score line (for example "scored by hand"); do not open the answer with it.

6. **Output** - Start with the score block:

   ```
   Quality Score: N/5
   Issues: {N} IMPORTANT, {N} SUGGESTION
   [For each issue: location (section + approximate line), type, suggestion]
   ```

   Then choose by who is asking:

   - **An SOP drives the check:** return only this block. The SOP's later steps review the design itself.
   - **Otherwise, the person asked if the doc is ready, good enough or review-ready:** the score covers writing and structure only, so also answer the question they asked.
     - Add `Gate (writing and structure only):` with `passes` (score 3 or more) or `blocks` (under 3). Do not copy the Rubric's gate name here: its "Review-ready" means the writing only. Never write "Review-ready" or "ready" for the doc as a whole in this line.
     - Add `Ready for review:` with `Yes`, or `No` and the count of blockers. A gap is a blocker when a stated requirement is not shown to be met, or a failure, rollback or hazard path is missing. Say `No` while any blocker is open, even at score 5.
     - Add `Design gaps a reviewer will raise:` with the step 4 list, blockers first, at most 8. Each line: the gap, why a reviewer will stop on it (name the requirement or failure it touches), and the fix that closes it. Lines without a fix do not count.
   - **Otherwise, the person asked only for a grade, a score or a writing check:** return the block. If you saw gaps that matter, add at most 3 lines under `Also noticed (not scored):`, each with its fix. Do not add a readiness verdict.

## Rubric

| Score | Meaning                                                      | Gate                        |
| ----- | ------------------------------------------------------------ | --------------------------- |
| 5     | No issues                                                    | Review-ready                |
| 4     | Only SUGGESTION issues (3 or fewer)                          | Review-ready with notes     |
| 3     | More than 3 SUGGESTION issues, or 1-2 IMPORTANT issues       | Advance with revision notes |
| 2     | 3 or more IMPORTANT issues, no missing required sections     | Significant revision needed |
| 1     | 3 or more IMPORTANT issues plus one or more missing sections | Rewrite required            |

**Quality gate:** Score ≥ 3 required to advance to adversarial review. Score < 3 blocks advancement and requires revision.

**Round cap:** when an SOP drives the loop, its own round limit and stop handling win. Otherwise score one doc at most twice: the first score and one re-score after one revision, as the review ceiling in the `constraints` skill's Review findings says. A caller that starts a fresh reviewer for the re-score passes the round number; with none given, treat the run as round 1. If the score is still below 3 after the re-score, stop. List the open IMPORTANT issues under `UNRESOLVED:` with what would close each one, and report that the doc is still below the gate.

## Pitfalls

- Do not flag technical hedging that is accurate (e.g., "Lambda cold starts typically add 100-500ms" is not a hedge, it is a range).
- Do not flag passive voice in formal definitions or standards references.
- Do not penalize brevity. A short, complete doc scores higher than a verbose, incomplete one.
- Only the issue types in step 3 count toward the score. Anything else, such as a missing failure path or a diagram you cannot find, goes in step 6's design gaps (or `Also noticed`), never in the score.
- Do not shrink a standalone answer to the score block when the person asked if the doc is ready; a one-line note with no fix does not answer them.
- `unsupported_claims` applies only to quantitative assertions (latency, cost, throughput). Qualitative design rationale does not require evidence URLs.

## Verification

After scoring, confirm:

- [ ] Every IMPORTANT issue has a concrete suggestion for resolution
- [ ] Score reflects the worst issue type present (one IMPORTANT issue cannot yield score 5)
- [ ] Missing required sections are flagged even if the document is otherwise well-written
- [ ] With no SOP driving the check and a readiness ask: the gate line says "writing and structure only", `Ready for review:` is answered, and every design gap has a fix
- [ ] With no SOP driving the check and a grade-only ask: no readiness verdict, and at most 3 `Also noticed` lines, each with a fix
