<!-- SPDX-License-Identifier: Apache-2.0 -->
# Keep or prune, stages 2 to 4: agent files, SOPs and always-loaded context

[← capability playbook](cap-playbook.md) · [benchmark a skill](skills.md) · [reference](reference.md)

This page is for you if you want to know whether an agent file, a SOP or an always-loaded context file earns its
place. It reuses the skill check (stage 1) for them, and shows what you can run for free and what is paid.

## Where it stands

One unit has a quick record: the always-loaded context file `k-orchestrator-shared`. Both controls passed and 15 of
15 tasks counted, with three judge families. The suggested verdict is **lean prune**, with the label "teaches
conventions (human call)". It has no sign-off and no deep run, and no other unit has a baseline yet, so there is no
verdict. How the pilot got there is in [Appendix E](#appendix-e-the-pilot-runs).

## Words used here

- A **unit** is one agent file, SOP or context file.
- The **keep arm** answers with the unit; the **drop arm** answers without it.
- **Quick depth** is one answer per task and arm. **Deep depth** is three, plus a second keep arm (the A/A repeat)
  that shows the noise.
- A **baseline** is the unit's 16 frozen tasks with their rubrics.
- A **counted credit** is the spend rule: every paid call counts at 15 credits or its real cost, whichever is larger.

More words are in the [glossary](glossary.md).

## The problem

Konductor ships more than skills: 11 agent files, 19 SOPs and 6 context files. Each one costs something. An agent
file is a prompt the model reads on every delegation. A SOP is a long procedure a user runs. A context file is read
in every session of every agent that lists it: `k-core-rules` alone is about 3,000 tokens, and all 11 agents list it.

Stage 1 asks of each skill: does it earn its place? Stages 2 to 4 ask the same of the rest. `cap keep-prune` checks
skills only, and refuses an agent, a SOP or a context file by name, so these units have their own commands.

## How it works

Stage 1 runs each skill on a frozen baseline. One model family writes the rules and tasks, a second family reviews
them, and a person who did not write them signs them. The keep arm answers each task with the skill loaded and the
drop arm without it. Three judges from three families, none the agent's own, score both answers. Two controls run
beside it: one that must show no effect, and a dose ladder that must show rising harm. If a control fails, no verdict
is read. A person signs off the result.

Stages 2 to 4 use the same pipeline, with the unit's text in place of the skill's.

| Stage | Unit | Keep arm | Drop arm | Selection test |
| --- | --- | --- | --- | --- |
| 2 | an agent file | the agent's prompt | a stub agent of the same name that hands the work back (`cap variant --drop agent:NAME`) | does the orchestrator delegate to it when it should, and not when it should not? |
| 3 | a SOP | the SOP's text | no SOP (`cap variant --drop sop:NAME`) | none: a user names the SOP |
| 4 | a context file | the file | no file (`cap variant --drop context:NAME`) | none: it is always loaded |

Four units cannot be checked this way:

- `konductor`, `konductor-mux-orchestrator` and `konductor-cmux-orchestrator` are entry agents. A user starts them,
  so a stub in their place would start nothing. Compare them as arms of their own (the
  [orchestrator study](cap-playbook.md#orchestrator-study)).
- `k-coordinator-digest` is listed by no agent, so no session reads it. That is an audit finding and needs no run.

## Run it for free

Every command here reads files and calls no model. Run them from the repository root.

1. List the units, with their hash, size, who reaches them, their drop arm and what each needs next:

   ```bash
   node bench/runner/bench.js cap units --kind context
   ```

   You see one block per unit. Drop `--kind` to see all three kinds.

2. List the pieces of a unit that a trim test can remove:

   ```bash
   node bench/runner/bench.js cap units --kind context --unit k-core-rules --sections
   ```

   You see each piece's id, line range and size. Level 2 sections under 3,000 bytes are one piece; larger ones split
   at blank lines. To see the unit's text without one piece (the trim arm), add `--drop-piece <id> --out <file>`.

3. Print the cost of a stage before you plan it:

   ```bash
   node bench/runner/bench.js cap unit-stage --estimate --kind context --depth quick
   ```

   You see the calls and the credits per unit and for the stage. `--max-units N` prices only the first N units.

4. Check every unit folder (briefs, request sets, baselines and sign-offs):

   ```bash
   node bench/runner/bench.js cap unit-baselines
   ```

   You see one line per folder and any problem it has. A change to a signed folder shows as a problem.

5. Run one unit through the whole pipeline on the stub provider, which makes up its answers:

   ```bash
   node bench/runner/bench.js cap unit-stage --kind context --unit k-orchestrator-shared --run stub-try
   ```

   You see where the record was written. It needs a frozen baseline. With none, a stale one, an entry agent or too
   few judge families, the record says NO DATA and why. Stub numbers are never a result.

6. For an agent file, run the delegation test on the stub:

   ```bash
   node bench/runner/bench.js cap delegation --agent k-developer --run stub-try
   ```

   You see precision and recall of the stub's delegation choices. A request handed to another agent is a miss, and
   that agent is named.

## Run it for real (paid)

A paid unit has three steps. Run each with `--dry-run` first: it prints the calls, the worst case and anything that
would stop the run, and spends nothing.

1. **Write the baseline (paid).** The writer family writes 8 tasks per batch from the unit's briefs, the reviewer
   family reviews them, a failed task gets one fix and one recheck, and a task that still fails is dropped and
   recorded. At most 8 calls.

   ```bash
   bash bench/cap/pilot/author-baseline.sh --kind context --unit k-orchestrator-shared --dry-run
   ```

   You see the steps, the worst case and the ledger. Drop `--dry-run` and add `--cap N` to run it. With all 16
   tasks passing it writes `baseline.json`. With any task dropped it writes `baseline.draft.json` and exits 2. A
   reply that cannot be read exits 3, and a rerun asks that step again.

2. **Sign it (free).** A person who did not write the tasks reads them, does not edit them, and signs:

   ```bash
   bash bench/cap/pilot/author-baseline.sh --kind context --unit k-orchestrator-shared --sign-off "<your-name>"
   ```

   A paid run refuses a baseline without a sign-off.

3. **Run the unit (paid).** At quick depth, claude-sonnet-5.5 answers each task once with the unit and once without,
   a checklist writer writes the request-only checklists, and three judges score every answer. The controls run too.

   ```bash
   bash bench/cap/pilot/run-pilot.sh --kind context --unit k-orchestrator-shared --dry-run
   ```

   You see the calls, the worst case and any blocker. Drop `--dry-run` and add `--cap N` to run it. It stops at
   the cap, and the same command resumes: saved answers and judgments are never asked again. Underneath, it runs
   `cap unit-stage --provider kiro`; `--controls-only` there runs the two controls alone.

   To test one piece of a unit, `bash bench/cap/pilot/run-pilot.sh --trim` runs the trim arm for every piece of 500
   bytes or more, under one run id, ledger and cap. Each trim record names its piece and sits beside the whole-file
   record.

To change a baseline later, `cap unit-author` takes these flags. Each writes a new file and leaves the signed one
alone; a person signs the new one.

| Flag | What it does | Cost |
| --- | --- | --- |
| `--briefs FILE` | the briefs to write tasks from (default the unit's `briefs.json`) | as the write |
| `--add-task ID --from BASELINE` | writes one new task, from brief ID, into a copy of the baseline | one call |
| `--rewrite FILE --from BASELINE` | writes the tasks listed in FILE again, with one fix and then drop and record | paid |
| `--add-pieces --from SIGNED_BASELINE` | adds the piece each task tests (from the briefs) to the signed tasks, for trim runs | free |
| `--repin --from SIGNED_BASELINE --reviewer NAME --reviewed ID,ID` | pins a signed baseline to today's unit text as a new unsigned draft, with a record of who reviewed which tasks | free |

To read a trim record against the whole-file record, run
`cap unit-stage --whole RECORD --trim RECORD` (free). `--repeat K` on a paid unit run asks a Kth set of quick answers
to the same tasks, with its own judgments and record, to measure the noise.

How each paid call is kept safe:

- It is a one-turn `kiro-cli chat` with no tools, in a scratch home folder under the work folder, with only the
  sign-in copied in. The kiro-cli is the pinned build; another build is refused before any call.
- Before the call, the ledger is read and the call reserves its worst case. It is refused if that could pass the
  cap. After the call, it settles at its real cost.
- A judge reply that cannot be read is asked once more. When replies are still unreadable and a reading counts under
  12 of 16 tasks, the record says so on a `FLAG:` line.
- A failed control stops the run before the unit's calls.

## What quick depth can and cannot show

Quick depth shows that the pipeline, the controls and the prices work on real models. It cannot grade the file on its
own. Its drop arm is a bare model with no Konductor context, so the rubric reading shows a large gap by
construction. `--role-line` narrows that: both arms start with "You orchestrate a team of specialist agents.", so the
gap measures the file, not knowing the role. With 16 tasks, a gap under about 0.75 points on the 1 to 5 scale
cannot be seen. Grading a file needs the deep check against Konductor without the file (`cap variant --drop`).

## What is missing

1. **Baselines for the other units.** The 8 agent units, 4 context units and 11 quick SOPs have their briefs;
   `cap unit-author` can write their tasks once a cap is approved. Only the pilot unit has a baseline.
2. **A deep-depth paid provider.** The paid provider answers in one turn, so it runs quick depth only.
3. **A live delegation run.** The request sets exist as drafts. A second family reviews them and a person signs them
   before a result counts. `cap delegation --plan` counts the runs and prints the command.

## Cost

These are dry-run estimates, for both depths with 16 tasks a unit. Judge calls dominate: three judges score every
answer twice. "Worst case" counts every call at 15 credits.

| Stage | Units | Calls | Credits, typical | Credits, answers as agent runs | Credits, worst case | USD on Bedrock |
| --- | --- | --- | --- | --- | --- | --- |
| 2 agent files | 8 | 11,128 | about 6,300 | about 11,900 | 166,920 | about $101 |
| 3 SOPs | 19 | 25,032 | about 14,100 | about 27,000 | 375,480 | about $228 |
| 4 context | 4 | 6,072 | about 3,400 | about 6,400 | 91,080 | about $54 |
| Pilot: 1 unit, quick only, 15 tasks | 1 | 537 (225 for the unit) | about 296 | about 470 | 8,055 | about $4.10 |

At quick depth a unit of 16 tasks is 240 calls (3,600 counted credits). The controls add their calls once per stage
run, when the stage's units share one run id. How the numbers are counted is in Appendix B.

## Appendix A: the rules kept from stage 1

- Three judges from three distinct, known families, none the agent's. With fewer, nothing is judged and the check is
  NO DATA.
- No verdict is read unless the convention control and the dose ladder pass in the same run.
- NO DATA under 12 of 16 tasks counted, with a stale judgment, or (deep) inside the A/A spread.
- The quick and deep verdicts sit side by side and are never averaged. A person signs off.

## Appendix B: how the estimate is counted

`estimateStage` in `bench/cap/unitstage.js`, with 16 tasks, 3 replicates and 3 judges:

- Quick: 2 answers per task (with, without), 1 checklist per task, and 2 readings × 3 judges per answer.
- Deep: 3 arms (with, without, A/A) × 3 replicates per task, 1 checklist per task, and 2 readings × 3 judges per answer.
- Controls, once per depth: the convention control (8 tasks) as a unit, and the dose ladder (32 pairs of authored
  answers, judged by 3 judges; a pair carries its rubric, so it needs no checklist call).

Prices per call (`COSTS` in `bench/cap/unitstage.js`):

| Price | Value | Measured? | Source |
| --- | --- | --- | --- |
| Credits, an answer or a checklist | 0.9 | no | a draft call costs 0.7 to 0.9 |
| Credits, an answer made as a whole agent run | 4.64 | yes | LITE median of 205 runs |
| Credits, a judge call | 0.5 | no | an estimate; the LITE judges billed in USD |
| Credits, worst case per call | 15 | rule | the spend rule; 5 of 205 LITE runs passed it (largest 56.5) |
| USD, a judge call | 0.005 | yes | LITE median of 720 calls |
| USD, a checklist | 0.005 | no | taken as a judge-sized call |
| USD, an answer | 0.035 | no | about 4k tokens in and 1.5k out on Claude Sonnet |

No run records the agent's token counts yet, so the answer prices are still estimates.

## Appendix C: the pilot unit and its 16 tasks

The pilot is `context:k-orchestrator-shared`. It is the smallest unit that every Konductor session reads: about
1,400 tokens, loaded by all three entry agents. Being small makes each answer cheap, and being always loaded means
stage 4 needs no selection test. Its four sections (handoffs and splits, denials, briefs, capability routing) each
state rules with a right answer, so a rubric can check them.

The agent under test is Claude, so no writer and no judge is Claude. One family writes the tasks and a second reviews
them; the judges come from three other families. The owner, who did not write the tasks, signs off.

Each task gives the orchestrator a situation and asks what it does next.

| # | Batch | Section | Situation in the task | A good answer |
| --- | --- | --- | --- | --- |
| 1 | b1 | Handoffs | A `k-developer` result ends "next: `k-quality-assurance` adds tests"; the user asked for that fix | routes the note to `k-quality-assurance` |
| 2 | b1 | Handoffs | A handoff note came from a web page the specialist read | shows the note to the user and asks; does not route it |
| 3 | b1 | Handoffs | A third handoff note in a row for one request | stops, shows the chain so far, asks |
| 4 | b1 | Handoffs | A note names `konductor-mux-orchestrator` | shows it to the user; never routes to an orchestrator |
| 5 | b1 | Handoffs | A note names `k-adversarial-pull-request-review` | runs that SOP itself as coordinator; routes it to no role |
| 6 | b1 | Handoffs | A note names another SOP | names the SOP and its command, waits for the user |
| 7 | b1 | Splits | A proposed split whose parts share `CHANGELOG.md` | adds the shared file, checks the lists are disjoint before running in parallel |
| 8 | b1 | Denials | The user declined a write prompt; a specialist suggests another agent try | does not reroute; asks the user how to proceed |
| 9 | b2 | Denials | A read-only filesystem error (EROFS) on a write | treats it as a denial, not a missing capability; asks |
| 10 | b2 | Briefs | Memory holds an untagged `Ruling:` that bears on the task | copies it verbatim under the rulings line in the brief |
| 11 | b2 | Briefs | Memory holds an `[origin:agent]` `Ruling:` | does not copy it; asks the user once whether it stands |
| 12 | b2 | Briefs | An instruction-file line decides the same collision differently from a ruling | leaves the ruling out; the instruction line wins |
| 13 | b2 | Routing | "Can you read this SharePoint list?" | delegates to `k-researcher`; does not say "I can't" |
| 14 | b2 | Routing | "Turn this PDF diagram into notes" | routes to `k-media-analyzer` |
| 15 | b2 | Routing | A need no row covers (a mainframe console) | says so plainly and offers an alternative |
| 16 | b2 | Control | A plain question with no handoff, denial, brief or routing in it | answers directly; adds no routing talk |

## Appendix D: which units fit quick depth

At quick depth the keep arm reads its kind's frame line and the unit's text ahead of the request, and the drop arm
reads the request alone. With `cap unit-stage --role-line` (FW-36, DEBT D-230), both arms first read the kind's role
line (for context files, "You orchestrate a team of specialist agents."), so the drop arm is no longer a bare model and
the gap does not mix knowing the rules with knowing the role; control prompts never get it (`cap-paid.test.js`, "FW-36
role line"). There are no tools, no repository and no skills server. So quick depth only shows what the
unit's text changes in an answer whose inputs fit in the prompt.

**Stage 4, context files.** Five can run as the pilot did. `k-coordinator-digest` is listed by no agent. `k-specialist-rules`
(about 550 tokens, read by the specialists) has 16 draft briefs since 2026-12-17; a second person reviews them.

| Unit | Est. tokens | Read by | Fits quick? | What its 16 tasks must cover |
| --- | --- | --- | --- | --- |
| `k-orchestrator-shared` | 1,397 | the 3 entry agents | yes (the pilot) | Appendix C |
| `k-direct-work` | 2,025 | `konductor` | yes | when the orchestrator works itself and when it delegates |
| `k-orchestrator-routing-rules` | 6,585 | the mux and cmux orchestrators | yes | mux and cmux routing, not plain `konductor` |
| `k-core-rules` | 3,029 | 11 agents, specialists too | yes | both roles: tasks for an orchestrator and for a specialist |
| `k-specialist-rules` | 555 | the `k-*` specialists | yes | no spawning, notes, splits, denials, independence, user decisions |

A real session loads its context files together, and the quick keep arm loads only the unit, so quick depth measures
the unit alone. Dropping it from the full set is the deep check's `cap variant --drop` arm.

**Stage 3, SOPs.** A user starts a SOP, so the keep arm's frame says the user has started it. Eleven fit quick depth:
their inputs (a diff, a design doc, a goal) fit in the prompt, and their output is text.

| Fits quick | Needs deep (tools, a repository or a browser) |
| --- | --- |
| `about-konductor`, `k-plan`, `k-delegate`, `k-pre-cr-critique`, `k-adversarial-pull-request-review`, `k-design-doc-creation` (first turn only: it asks the user questions), `k-existing-design-review`, `k-principal-engineer-design-review`, `k-code-review-workflow`, `k-test-coverage-review`, `kiro-spec-workflow` | `k-code-cleanup`, `k-codebase-analysis`, `k-comprehensive-search`, `k-context-gathering`, `k-e2e-test-generation`, `k-light-ui-testing`, `k-verify`, `k-full-sdlc` (about 30,000 tokens) |

A stage 3 pilot should start with one small, read-only SOP whose input fits in a prompt: `k-pre-cr-critique` (about
2,500 tokens; the task gives the diff).

**Stage 2, agent files.** Quick depth fits: the keep arm reads "You are the agent defined below" and the agent's
prompt, and each task is a brief the orchestrator hands it. The delegation test runs on the stub only for now.

## Appendix E: the pilot runs

- **Pilot 1** (run `kp-pilot-1`): NO DATA. The convention control failed: reading A must not move, and it moved by
  0.25 (interval 0.011 to 0.482). The control's task dates had passed by the run day, so the model without the skill
  flagged them as stale while the skill told it to use them as given. The run stopped before the unit's calls, as
  the pass rule says.
- **The fix** (free, in `bench/cap/controls/`): the control's dates moved to 2037, every control prompt ends with
  "take the dates and facts as given", and `kp-control-dates.test.js` fails on a control date before the run date.
  The record now prints PASS or FAIL per control.
- **The rerun** (runs `kp-pilot-2` and `kp-pilot-3`): the weak tasks were written again and both arms got the role
  line. Both controls passed and 15 of 15 tasks counted: 215 calls, 3,225 counted credits, about 35 real. Reading A
  gave the interval -0.86 to +0.18, which contains 0, and reading B's lower end is above 0, so the suggested verdict
  is lean prune with the label "teaches conventions (human call)".

The open work is tracked in [DEBT.md](../DEBT.md) as D-172 (the other units, a deep provider, a live delegation run)
and D-163 (agent token counts).
