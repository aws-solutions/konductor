# Capability playbook: evaluate skills, then keep, fix, trim, relocate or prune

[← bench home](../README.md) · [benchmark a skill](skills.md) · [reference](reference.md) · [glossary](glossary.md)

This page is for you if you maintain Konductor's skills and want to know which to keep, fix, trim or remove. It
explains each `cap` tool, the order to use them in and how to read what they print. Everything marked free spends no
credits and calls no model.

To start, [generate scenarios](how-to/generate-scenarios.md) drafts the tasks a skill needs, in six steps. The step
by step guide for one skill is [benchmark a skill](skills.md).

## What each tool answers

| Tool | Question | Cost |
| --- | --- | --- |
| `cap audit --base REF` | Can any agent reach the skill? Is its description well formed? How big is it? Does a near duplicate exist? Does a task cover it? | free |
| `skills --run DIR` | Which skills did this run load? | free |
| `cap prune-report --base REF --runs-glob 'DIR/*'` | Across all finished runs: how often was each skill offered and loaded, and what do the audit and the evidence file say? One recommendation per skill and harness. | free |
| `cap trigger --mode proxy` | Would a model pick this skill for a query? Generous: a hit is not proof. | about 0.09 credits per call |
| `cap trigger --mode live` | Does a real agent load it, or delegate first? Stops at the first load. | not metered, so cap it |
| `cap plan --mode lift`, then `run`, `judge`, `contrast` | Does having the skill change cost, speed or quality? Needs an A/A arm to read. | tens of credits |
| `cap scenarios --cap ID --dry-run` | Which 8 or more tasks would test this skill? The dry run writes the prompt only. | free (the live call is one model call per skill) |
| `cap scenarios --cap ID --mode trigger --dry-run` | Which tasks should make the agent load this skill on its own, and which near misses should not? | free (the live call is one model call per skill) |
| `cap forced-prefix --cap ID --harness H` | The fixed first instruction for a forced-load arm. | free |
| `cap controls --out DIR`, then `--check RUN` | Does this study find a lift that was planted, and none for a decoy? | free to write and check; the run costs a few credits per run |
| `report --verdict platform` | Is the platform worth keeping against vanilla? One page, one call per arm. | free |
| `cap skill-plan --base REF --runs DIR` | Which skills get a lift study, on which tasks, with how many runs, at what cost? | free |
| `cap skill-study --study DIR`, then `cap decide --study DIR` | For each skill: delete, prune (which sections, which lines) or keep? | tens to hundreds of credits per skill |
| `cap select --skill NAME --run stub-ID` | Does the skill load at the right time? Trigger precision and recall from its frozen should-load and should-not requests. | free on the stub |
| `cap keep-prune --skill NAME --run stub-ID` | One keep-or-prune record per skill, with a quick and a deep verdict side by side. | free on the stub; paid with `--provider kiro` |
| `cap skill-author --skill NAME --vote` | Write a skill's baseline: rules voted on by three judges of other families than the writer, then two batches of 8 tasks reviewed by a second family. A person still signs it. | paid, about 60 calls per skill at most |
| `cap units`, `cap unit-stage` | The same check for agent files, SOPs and always-loaded context ([keep-prune-stages.md](keep-prune-stages.md)). | free on the stub |

The prune report is a recommendation, never a deletion. A person decides, with the checklist near the end.

## What the harness changes

- **kiro-cli** loads a skill when the agent asks for it (`get_skill`). A skill nobody loads costs nothing per
  session. Each agent can load only the skills its spec lists, so a skill listed by no agent is unreachable. SOPs are
  prompts a user starts; `get_skill` does not return them.
- **opencode** puts the name and description of every skill into each session at the start. Every description is
  paid for in every session, so size and wording matter more. Claude Code works the same way; this bench does not run
  it here.
- **The orchestrator picks skills by name from its own prompt.** In live checks it asked for skills by name and never
  searched for them. So editing a description alone may change nothing on kiro-cli. Change the prompt or the routing
  text, or test it.
- A skill that no kiro agent lists may still be wired for Claude Code (`clientConfig.claudeCli.skills`). That is
  RELOCATE, not PRUNE.

## Order of work

1. Run the free checks:

   ```bash
   node bench/runner/bench.js cap audit --base main --out <out-dir>/audit
   node bench/runner/bench.js cap prune-report --base main --runs-glob '<runs-dir>/*'
   ```

   You see `cap-audit.md` and the prune report: one class per skill and harness, with its reason.

2. Run `cap trigger --mode proxy` on skills in FIX or with a stored query set. Read recall first, and treat hits with
   suspicion.
3. Run `cap trigger --mode live` on a handful of queries to cross-check the proxy. A kappa below 0.6, or fewer than 12
   queries, means "proxy not validated".
4. Plan a lift run with `cap plan --mode lift --profile detailed` (pass `--tasks id,id` when the registry links no lift task), with a base arm and an A/A copy of it, on tasks the arm without the skill does not already pass. The detailed profile asks for at least 5 replicates and at least 8 scenarios, and prints the controls step.
5. Run the controls first: `cap controls --out DIR`, run what it prints, then check the run, naming its arms:
   `cap controls --check RUN --base-arm ARM --keep ARM --prune ARM --aa ARM --extra-tasks DIR`. `--keep` is the arm
   with the planted helpful skill, `--prune` the one with the decoy, and `--aa` the repeat of the base. If the check
   exits 1, read no skill verdict from the study.
6. Check the judges against a person before you trust a judged lift. `cap review --run DIR` writes a static page with
   the calibration sample's outputs side by side under blind letters. `cap review-import --ratings FILE --key DIR/calibration/review-key/review-key.json`
   reads the downloaded ratings back and prints kappa. See [the judge panel](how-to/judge-panel.md).
7. Write the result into the evidence file, run `prune-report` again, then decide.

## Decision table

The rules apply in this order, per skill and harness. TRIM is a separate flag beside the class.

| Class | Rule | Do this | Never |
| --- | --- | --- | --- |
| HARMS | Evidence verdict `hurts` on rows that add up to at least 6 runs (fewer is NEEDS DATA) | Look at it first. Run again with more replicates before acting. | Act on a delta inside the A/A spread |
| RELOCATE | Unreachable on every assessed harness, and its text, owner or Claude Code list points at another harness | Keep it where it is listed | Prune it |
| PRUNE | Unreachable on every assessed harness, with no sign of another | Open a prune review (checklist below) | Prune because it is unreachable on one harness only |
| FIX | Reachable, offered in at least `--min-exposure` runs (default 10, minimum 3), loaded 0 times. Confidence is low under 5 exposed runs and never high under 30 | Check discovery: routing text, description, prompt. Run `cap trigger` queries that should load it. | Delete it |
| KEEP | Evidence verdict `helps`; or registry class `preference` with loads; or loaded in 30% or more of exposed runs with a behavior change in the evidence file | Leave it | Treat a load rate alone as proof |
| KEEP (provisional) | Loaded in 30% or more of exposed runs, with no evidence of effect | Leave it, plan a controlled run | Cite it as a measured benefit |
| NEEDS DATA | Everything else, including exposure below the minimum | Gather runs or evidence | Decide on it |
| TRIM | Bytes above the 90th percentile of skills, or a near duplicate with Jaccard above 0.6 | Move detail into reference files, or merge with the neighbour | Delete the content |

Thresholds that are our own, not from an external source: the 30% load rate, Jaccard 0.6 for near duplicates, the p90
size cut, the minimum exposure of 10 runs, evidence of at least 6 runs, the A/A rule, the 0.95 ceiling, the 600 and 60
character description limits, the 5% leakage limit, and the mapping from classes to keep, prune candidate, needs
human review and incomplete. Use them as prompts to look, not as findings. Only the 1024 and 64 character limits come
from the Agent Skills specification.

Exposure means an agent in the run could load the skill, not that the task needed it. Runs that were not built around
a skill show zero loads for it. FIX is a prompt to check, and the report lowers its confidence when no task is linked
to the skill.

## Reading the results

- `cap prune-report --detail quick|full` opens with a scorecard for the report itself (is there enough data behind the
  classes?), then class bars, load-rate bars and a size-against-load chart.
- Each skill has a decision card (full): load rate with a Wilson interval, cost when loaded, lift and normalized gain
  from the evidence file, whether the effect clears the A/A noise, and what is missing.
- Load rate is runs that loaded the skill through a skill tool call, over runs where an agent could.
  It is not comparable to SkillsBench's skill invocation rate (task-matched trials, reads or invokes). A direct read of a SKILL.md is not counted as a load here.
- Lift on the card is `withValue` minus `withoutValue` from the evidence file, in points. It is not matched by task and
  has no interval, because the evidence file holds no per-task pairs.
- Normalized gain is `(with - without) / (1 - without)`. For a loss it is `(with - without) / without`, which stays
  between -1 and 0. When `without` is 0.95 or more, the card warns that the gain can overstate small differences.
- The decision board says prune candidate only for HARMS or PRUNE with medium or high confidence, a delta outside the
  A/A spread and consistent units; HARMS also needs 6 evidence runs. Otherwise it says needs human review.
- Trigger precision, recall and F1 are per query by majority vote over repeats. skill-creator counts per run. F1 and
  its interval are our own.
- Read the card before the class. A bar of zeros is exposure, not need. A `helps` row inside its A/A spread is flagged
  and does not count.
- For a lift run, `report` and `contrast` (`--detail full`) show the forest plot with the noise band. Trust a delta
  only outside it, and read the scorecard rating first.

## Add a capability and its tasks

1. `cap list --init --cap skill:NAME` prints a registry skeleton. Save it under `capabilities/skill/`, fill in
   `owner`, then run `cap audit`.
2. Tasks need hidden tests or a judged rubric, not regex checks alone (`cap plan` refuses those without
   `--allow-regex`).
3. Record headroom: a calibration pass where the arm without the skill scores under 70%. At the ceiling, no skill can
   show lift.
4. The prompt must not name the skill or copy its text. `cap audit` fails above 5% shared 8-word shingles.
5. Draft trigger queries with `cap draft`, then review them by hand: about half should not load it, and at least half
   of those are near misses.
6. `class: preference` marks a skill tested for fidelity (it makes the agent follow a house rule), not for lift.

## Evidence file

A JSON list, passed with `--evidence FILE`. Copy [capabilities/evidence.example.json](../capabilities/evidence.example.json)
and edit it. Fields: `capId`, `harness` (`kiro-cli` or `opencode`), `kind` (`lift`, `trigger`, `ablation`), `task`,
`n`, `delta` (with the skill minus without, higher is better), `aaSpread`, `verdict` (`helps`, `hurts`, `none`,
`unmeasurable`), `runId`, `note`, and optional `behaviorChange`, `withValue` and `withoutValue` (pass or mean rates,
0 to 1).

`delta`, `aaSpread`, `withValue` and `withoutValue` share one 0 to 1 scale. A `delta` or `aaSpread` outside that range
is rejected. A `delta` that differs from `withValue - withoutValue` by more than 0.02 gets a warning and keeps the card
at needs human review. A `helps` or `hurts` verdict whose delta sits inside the A/A spread is flagged and capped at low
confidence. You keep the file by hand; the report reads it and never writes it.

## Pitfalls

- **Ceiling effects.** If the arm without the skill already passes nearly everything, lift cannot show.
- **Three replicates are an anecdote.** They say what happened, not what will happen.
- **A/A spread.** Run the same ref twice as separate arms. A delta smaller than the gap between them is noise.
- **Regex-only scoring** rewards phrasing, not quality. Prefer hidden tests or a rubric judged by several judges.
- **Truncated judge bundles.** Files cut at a character cap hide content. Check the limits before you read a rubric
  score.
- **Rubric ceiling.** Raw rubric scores near 1.0 everywhere leave nothing to separate; the scores then mostly track
  length.
- **Early stops hide cost.** A run killed at the first load has no metered credits. Do not compare its cost with a
  full run.
- **The proxy is generous.** It shows the model the skill's prompt text, so it over-triggers. Misses tell you
  something; hits do not.
- **Mixed refs.** The report keeps usage per ref. Do not read one overall rate across refs that list different skills.

## Other flags you may need

| Flag | Command | What it does |
| --- | --- | --- |
| `--acting-agent A` | `cap variant`, `cap plan`, `cap trigger` | the agent that receives the task (default `konductor`, or the registry's acting agent) |
| `--as-is` | `cap variant` | builds the base ref unchanged, as an arm to compare against |
| `--vanilla` | `cap plan` | adds a vanilla arm to the printed plan |
| `--tree DIR` | `cap nudge-preview` | the built arm folder whose hook output is previewed |

## Worked example: `delegation-protocol`

The skill tells the orchestrator how to build a delegation prompt with eight labelled sections. A variant without it
ran against two copies of the base (the A/A pair) on one design task, three replicates each.

- Cost, speed, tool calls and pass rate: the delta stayed inside the A/A spread on every metric. The rubric mean was
  0.08 higher with the skill, against a spread of 0.09. Verdict: **unmeasurable**, which says nothing either way.
- Behavior: when the skill loaded, all five delegation prompts carried the eight sections. In the six runs without a
  load, none did (5 to 7 of 8 present).
- Loading was a coin flip: 3 of 6 base-arm runs loaded it, and 9 of 31 offered runs on file, about 29%.
- Read together, the report gives it NEEDS DATA, one run short of the 30% line, even with the behavior change on
  record. The next step is a forced-load arm against the dropped variant, on a task that needs a handoff:
  `cap skill-study --forced-load low-load` runs it as wave 1f.

## Credit guide

These are observed numbers, a guide and not a forecast. One pass, one run per cell, claude-sonnet-5.5: the lite suite
(5 tasks) cost 6.78 credits on vanilla and 23.31 on Konductor; the real suite (7 tasks) 14.22 and 61.32. In the
worked example, a typical design run cost about 4.4 credits, the largest 11.07, and judging added about 0.5 per run.
Proxy calls cost about 0.09 each and draft calls 0.7 to 0.9. Free steps cost nothing.

A cap is optional. Without `--budget-credits` nothing stops a run, and every run and judge call is a line in
`credit-ledger.jsonl` in the results folder, with a running total printed. With `--budget-credits X`, `run` stops
starting runs at 90% of X (and when the next run could pass X); a command that ends past 100% exits 3. Graded judging
adds two calls per pair per judge, so a detailed study judges about three times as many calls as a rubric-only one.

## Judge backends

Judging goes through kiro-cli by default. kiro-cli adds about 7.2k to 11.4k tokens of its own agent prompt and tool
definitions to every judge call. `--judge-backend opencode` asks the same panel through `opencode run` on Amazon
Bedrock, with the tools off and a one-line system prompt. The details and the model map are in
[the reference](reference.md#judge-backends).

- One backend per results directory, and per panel in a study. Do not judge half a study on each: the command refuses
  it, and `report` flags pooled folders judged on different backends.
- Costs are in USD (`--budget-usd`); credits stay 0.
- gpt-5.6-luna cannot run at temperature 0 on Bedrock, so its verdicts there are not temperature-0 verdicts.
- The Bedrock model behind a name may differ from what kiro serves under that name. Read a kiro-versus-opencode
  difference as "the setups differ", not as proof the wrapper caused it.
- To cross-check, judge a copy of a finished folder on the other backend and compare the two `judgments.json` files.
  Never merge them.

```
node bench/runner/bench.js judge --run V/claude --judge-backend opencode --aws-creds-file CREDS --aws-profile bench --aws-region us-east-1 --profile detailed --budget-usd 25
node bench/runner/bench.js judge --run V/gpt --judge-backend opencode --aws-creds-file CREDS --profile detailed --budget-usd 25
```

## Per-skill study: delete, prune or keep

The platform report says whether Konductor beats vanilla. This study asks, skill by skill: delete it, prune it (which
sections, moved or removed), or keep it.

1. Plan it (free):

   ```bash
   node bench/runner/bench.js cap skill-plan --base main --runs '<runs-dir>' --out <out-dir>/plan
   ```

   You see a tier table. A lift study needs the skill to load, so a skill that never loaded in the runs on file stays
   in the triage tier (the free audit and, where queries exist, a trigger check).
2. Where the plan reports too few tasks, draft scenarios (`cap scenarios`), review them by hand and add them as
   tasks. For a skill that rarely loads, also draft `cap scenarios --mode trigger` and check them with
   `cap trigger --queries FILE`. Add `--forced-load low-load` so a skill under the 30% load floor also gets wave 1f,
   the skill forced to load against the skill deleted.
3. Run `bench/scripts/run-skill-bench.sh --dry-run`, then the real run. The script refuses while another bench study
   is active. Controls run before any skill; if they fail, stop and fix the pipeline. `--waves 1` runs only the
   controls and the delete screen. To run it unattended after another study, see [the runbook](runbook.md).
4. Read the calls: `cap decide --study DIR` (the study runs it at the end) writes `decisions.md`. Open the patch only
   for DELETE and PRUNE calls.
5. Before the next study, run `cap criteria --study DIR` (free, advisory) and read `criteria/criteria.md`. A rubric
   item that always passes or always fails, or that the judges disagree on, gave the study no information. Reword,
   replace or drop it in the task files.

Flags that change what `cap skill-plan` and `cap skill-study` plan:

| Flag | What it changes |
| --- | --- |
| `--tasks-per-skill N` | how many tasks each skill is studied on |
| `--max-sections N` | how many sections of a needed skill get their own remove and move arms (default 3) |
| `--min-section-bytes N` | the smallest section worth its own arm |
| `--large a,b`, `--large-top N` | which skills count as large: the ones named, or the N largest (default 12) |
| `--duplicates a:b,c:d` | pairs of near-duplicate skills to study together |
| `--credits-per-run X`, `--sec-per-run N`, `--judge-usd-per-run X` | the cost and time per run the estimate uses when no observed figure exists (`X` may be `low,mid,high`) |
| `--screen`, `--screen-tasks N` | one shared wave 1 for skills that enter through the same agent, on at most N common tasks |
| `--control-reps N` | replicates of the known-answer controls (default 5) |
| `--wave-budget-credits X` | a credit limit for each wave of the study |

`cap decide --no-patches` writes the calls without the patch files.

How a call is made, in order: the controls passed; there is an A/A arm; scores are on a 0 to 1 scale; at least 15 runs
per side; the skill loaded in at least 30% of control runs. Then the delete arm is read against the control:

- Removing it improved quality outside the A/A spread: DELETE, as a harm.
- Removing it stayed inside the 0.10 margin, with an interval that rules out a larger loss and an A/A spread under the
  margin: DELETE, as no effect.
- Removing it lost quality outside the spread: the skill is needed, so its sections are tested. A section whose
  removal stays within the margin is removed. One whose removal loses quality but whose move to `references/` stays
  within the margin is moved. The rest is kept. Several cuts were tested one at a time, so run the combined cut as
  one arm before merging.

Anything weaker is NEEDS DATA, with the reason.

The forced-load wave asks a different question: does the skill help once it is loaded? It never makes a call. A
skill that helps when forced but rarely loads on its own has a discovery problem (FIX). In the forced arm, the first
turn carries an instruction naming the skill; the delete arm gets neutral filler of about the same length in the
same place.

What it cannot show: a section moved to references may never be opened (the move arm counts the runs that opened the
file; zero means the move behaved like a removal). The quality score covers the study tasks only. kiro-cli loads
skills by name, so a changed description changes whether the skill loads at all, which this study holds fixed. Small
effects need more runs than a pilot has.

## Keep or prune: one record, two depths

`cap keep-prune` is the one keep-or-prune tool for skills. It runs a skill at a quick depth (one answer per task and
arm, over the skill's frozen baseline) and a deep depth (replicated answers with an A/A repeat), and writes one record
with both verdicts side by side. Both depths use the same judges, controls and rules. Agent files, SOPs and context
files use the same pipeline: see [keep-prune-stages.md](keep-prune-stages.md).

It measures the effect after load: the with arm is made to load the skill. A skill that requests rarely select can
look useful here and still earn nothing in real sessions. So the record's whole-skill call stays NO DATA until a
separate selection result is given with `--selection FILE`.

1. Try the record on the stub (free):

   ```bash
   node bench/runner/bench.js cap keep-prune --skill plan-review --run stub-pilot --out <out-dir>
   ```

   You see where the record was written. On the stub it tests the pipeline and is never a measurement.

2. Read `<out-dir>/stub-pilot/records/plan-review.md`: the loaded-unit and stale lines first, then the controls row.
   No verdict is read unless both controls passed. A stale baseline is NO DATA: the skill's files changed after the
   baseline was frozen. Do not refresh it in place; write and sign a new one.
3. Make the selection result (free on the stub):

   ```bash
   node bench/runner/bench.js cap select --skill plan-review --run stub-pilot --out <out-dir>
   ```

   You see where `selection/plan-review.json` was written. Pass it to step 1 as `--selection`. A real selection run
   needs `--write-tasks DIR`, the owner's approval and a cap.
4. When `agree` is false, the two depths disagree. Read both; never average them. A person who did not write the
   skill fills `signoff`.
5. Write a new baseline with the rules writer (paid), then sign and freeze it. The steps are in
   [benchmark a skill, step 4](skills.md#step-4-write-review-and-sign-off-a-baseline). To freeze an older baseline
   again whose rule quotes all still match `SKILL.md`, first write its source back out (free):

   ```bash
   node bench/runner/bench.js cap skill-author --skill <skill> --from-baseline bench/baselines/<skill> --source-out <out-dir>/<skill>.json
   ```

   You see how many tasks each batch has and who wrote them. Then review, sign and freeze it like a new draft.
6. Plan the paid run (free):

   ```bash
   node bench/runner/bench.js cap keep-prune --skill <skill> --provider kiro --run <run-id> --cap <cap> --ledger <out-dir>/ledger.jsonl --work <out-dir>/work --dry-run
   ```

   You see the calls by section and the counted credits against the cap. Drop `--dry-run` to run it under an
   approved cap. It runs quick depth only, on a signed, frozen, fresh baseline.

The rules: the labels, the suggested verdicts, the NO DATA rule (under 12 of every 16 tasks, or a stale judgment) and
the control pass rules are Michael Lin's, copied with credit. Ours: the deep depth is NO DATA inside the A/A spread or
when the A and A/A intervals overlap; both depths are NO DATA when any one batch counts under 12 of every 16 of its
tasks; and every judged answer has three judges from three distinct, known families, none the agent's.

## Pruning pull request checklist

- [ ] The prune-report row quoted with class, confidence and the "what would change this" text, and the report's base
      ref and date.
- [ ] Harness stated. For a skill unreachable on one harness, the other harnesses are named and checked.
- [ ] Run folders listed with counts per ref, exposure, loads and the minimum used.
- [ ] Evidence rows added to the evidence file, each with `runId`, `n`, `delta`, `aaSpread` and a verdict.
- [ ] No inbound references broken (`cap audit` lists skills, SOPs, context files and prompts that name it).
- [ ] No agent spec, claudeCli list or SOP still lists it.
- [ ] What would reverse the decision, written down (for example: any load in the next N runs, a task that needs it).
- [ ] A person other than the author has read the evidence rows.

## Keep or discard the platform

After a detailed run per suite, `report --run DIR1,DIR2,DIR3 --verdict platform --out OUT` gives one call per arm
against vanilla, named by exact ref. Read the verdict column, then the reason. NOT ENOUGH EVIDENCE is not "no
better": it means this study cannot say. The usual fixes are more replicates, an A/A arm and judged output.

If the answer is KEEP, the next questions are which skills to trim and where the time goes. `cap audit` and
`cap prune-report` answer the static half for free. A trim is confirmed only by a lift run
(`cap plan --mode improve --candidate FILE`) on the trimmed text.

Move or remove: a section that tells the agent how to act belongs in the skill. Worked examples, long tables,
templates and checklists the agent reads only sometimes belong in a reference file next to the skill
(`references/NAME.md`, linked from `SKILL.md`), so they cost nothing until opened. Text that repeats the
description, another skill or the base prompt is removed. Keep the removed text in the commit message, not in a file.

## Orchestrator study

Use this when you want to know whether a branch that changes how the orchestrator works (spawning, review, modes,
preloaded skills) is worth keeping against vanilla and against main. The full rules and flags are in
[the reference](reference.md#orchestrator-study-cells-gates-metrics-and-the-pass-rule).

1. Use one cell per directory. A cell is a harness and model pair, for example Kiro v3 with Claude, or Kiro v3 with
   GPT. Use the same arms, tasks, seed and `--profile detailed` in each. Put the arm under test first, so the
   automatic A/A repeat repeats it.
2. Check for free first: `--prepare-only` on each cell.
3. Run, then judge, then read the verdict. Read a GPT cell as ratios to vanilla beside the Claude cell, never as raw
   credits.
4. A coordinator-mode arm is the same ref with `--arm-config NAME=orchestration.mode=coordinator`. It is a second arm,
   not an A/A repeat.

```
node bench/runner/bench.js run --suite lite --arms vanilla,orch-all=dir:PATH,main --agent-engine v3 --model claude-sonnet-5.5 --profile detailed --prepare-only
node bench/runner/bench.js run --suite lite --arms vanilla,orch-all=dir:PATH,main --agent-engine v3 --model claude-sonnet-5.5 --profile detailed --out V/claude
node bench/runner/bench.js judge --run V/claude --profile detailed
node bench/runner/bench.js contrast --run V/claude --base vanilla --out V/contrast
node bench/runner/bench.js report --run V/claude,V/gpt --verdict orchestrator-pass --out V/pass
```

What goes wrong, and what catches it:

- A Claude Code run reads the host's `~/.claude/rules`: every scratch `CLAUDE_CONFIG_DIR` gets an empty
  `rules/empty.md` and nothing else.
- A probe or install writes to the real `~/.konductor/installs`: it is hashed before and after every run and batch. A
  change inside a run fails that run and the batch (exit code 4). A change between runs is a warning
  (`--gate-strict` makes it fail).
- Same-day drift as large as the effect: the A/A repeat measures it, and the pass rule calls a cell NOT ENOUGH
  EVIDENCE when drift is not smaller than the effect.
- A change that lives only in a skill the agent never loads: the cell is NOT ENOUGH EVIDENCE when none of the changed
  skills loaded in any run of the arm. Check `skills --run V/claude` as well.
- Review rounds and reworks after a pass come from text heuristics. Read a few runs before quoting them.
