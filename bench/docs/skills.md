# Benchmark a skill

[← bench home](../README.md) · [agents](agents.md) · [physical AI](physical-ai.md) ·
[how Konductor is benchmarked](konductor-bench.md) · [repeat it yourself](repeat-it-yourself.md)

**Quick start:** [generate scenarios](how-to/generate-scenarios.md) for a skill, path A, before step 2 below.

## The problem

A skill costs something every session: its name and description sit in the agent's context, and its body costs
tokens each time it loads. It earns that cost only if two things are true. The agent must load it when it would
help, and skip it when it would not. And once loaded, it must make the work better.

bench measures the two apart, because they fail apart. A good skill with a vague description never loads. A skill
that loads every time may change nothing. The keep-or-prune tool puts both readings in one record per skill, and a
person signs off the call.

```mermaid
flowchart LR
    A["audit<br/>free"] --> S["selection<br/>does it load at<br/>the right time?"]
    A --> E["effect<br/>does it help<br/>once loaded?"]
    S --> D["call<br/>keep · prune · trim<br/>or NO DATA"]
    E --> D
    D --> P(["a person signs off"])
    classDef a fill:#7C5CFF,color:#ffffff,stroke:#7C5CFF
    classDef b fill:#0B0A12,color:#ffffff,stroke:#3DDC97
    class S,E a
    class A,D b
```

A keep or prune call on the whole skill needs both sides. An "effect after load" alone, where the skill was made
to load, never stands as a whole-skill verdict. Nothing is deleted for you: every call is a suggestion until a
person who did not write the skill signs it off.

## Before you start

- **Skills in this repository, or one from outside.** bench tests the Konductor skills under `skills/`, on Kiro CLI.
  `cap keep-prune --skill-from <path or url@commit>` takes a skill from elsewhere, pinned by its files' hash; its
  baseline is still written by hand ([Test your own agent](how-to/test-your-own-agent.md#a-skill-from-outside-this-repository)).
- A clone of the bench branch, Node 22 or newer, and a shell at the repository root. Every command below runs from
  there. Replace `<out-dir>` with a folder of your own outside your home folder, for example under `/var/tmp`: the
  `cap` commands refuse an output folder under the home.
- Free steps need nothing else. They read files and call no model.
- Paid steps are marked **(paid)**. They call models through Kiro CLI (a Kiro sign-in) and, for some judges, Amazon
  Bedrock (AWS credentials). Each paid step needs an approved credit cap before you start it. Run its `--dry-run` or
  `--plan` first: that is free and prints the calls and the worst-case spend.
- A skill can only be judged on a **baseline**: its rules and 16 tasks with checklists, written once, reviewed by a
  second model family, signed off by a person and frozen in `bench/baselines/`. See
  [the baselines README](../baselines/README.md).

## Steps

### Step 1: check it for free

```bash
# lint: size, the nearest similar skill, whether any agent can load it
node bench/runner/bench.js cap audit --base main --out <out-dir>/audit

# the same, on your working tree with your edits
node bench/runner/bench.js cap audit --base dir:. --out <out-dir>/audit-mine

# from runs you already have: which skills were offered and never loaded
node bench/runner/bench.js cap prune-report --base main --runs <runs-dir> --out <out-dir>/prune
```

After a skill is split into a core file and `references/`, check that every quote its frozen baseline rules take from
the skill is still in the loaded unit (free, reads files only). A quote that moved into a reference is reported as
moved; one that is gone fails:

```bash
node bench/scripts/split-check.js --skills-dir skills --skill policy-validation
```

`cap audit` writes `cap-audit.md` and exits 1 on an error finding, which is a finding, not a crash.
`cap prune-report` gives each skill a class (HARMS, RELOCATE, PRUNE, FIX, KEEP, NEEDS DATA) and a TRIM flag for a
skill that is very large or very close to a neighbour. FIX means offered but never loaded: look at the description.

### Step 2: try the keep-or-prune record on the stub (free)

`cap keep-prune` writes one record per skill with two depths side by side: a quick check (one answer per task, with
and without the skill) and a deep check (repeated answers, plus a second "with" arm to measure noise). On the
built-in stub provider the numbers are made up, so the record shows the format and tests the pipeline, never the
skill. The quick start shows [how to make a stub record](quickstart.md#4-konductors-keep-or-prune-record-optional).

```bash
node bench/runner/bench.js cap keep-prune --skill adversarial-design-review --run stub-pilot --out <out-dir>/kp
```

Read `<out-dir>/kp/stub-pilot/records/adversarial-design-review.md`. Its whole-skill call says NO DATA because no
selection result was given yet. Step 3 makes one.

### Step 3: does it load at the right time? (the selection test)

Each frozen baseline may hold `selection.json`: requests that should load the skill and near misses that should not,
none naming it. Five skills have one today: `adversarial-design-review`, `design-quality-check`,
`doc-accuracy-analyzer`, `threat-modeling` and `verification`. `cap select` scores trigger precision and recall from
the agent's stream. On the stub it is free:

```bash
node bench/runner/bench.js cap select --skill adversarial-design-review --run stub-pilot --out <out-dir>/kp
node bench/runner/bench.js cap keep-prune --skill adversarial-design-review --run stub-pilot --out <out-dir>/kp --selection <out-dir>/kp/stub-pilot/selection/adversarial-design-review.json
```

With the selection result passed in, the whole-skill line changes from NO DATA to "ready for a person to read". No
rule combines the two readings: a person reads them side by side.

For a skill with no `selection.json`, draft requests first. bench drafts them for a person to edit:

```bash
node bench/runner/bench.js cap scenarios --cap skill:code-review --mode trigger --dry-run --out <out-dir>/ops
```

With `--dry-run` it only writes the prompt it would send, and says so (real output):

```text
skill:code-review: wrote the prompt to /tmp/ops/scenarios/skill-code-review.trigger.prompt.txt
dry run: no model call was made and no credits were spent; 1 call(s) would be made for 10 should-trigger and 10 near-miss tasks per skill. Prompts are in /tmp/ops/scenarios
```

Every Konductor skill already has 20 hand-reviewed requests (half should load it, half are near misses) in
`bench/skill-evals/skills/<skill>/queries.json`. For the proxy test you need no draft call: `cap import --from
bench/skill-evals/skills/<skill>/queries.json --cap skill:<skill> --out <out-dir>` (free) writes the draft file `cap trigger
--queries` reads, and `cap trigger ... --mode proxy --dry-run` prints the number of model calls and the cost before you pay.
On Kiro CLI the proxy makes two calls per query and repeat (one writes the find_skills arguments, one picks), so 20 queries at
3 repeats is 120 calls, about 11 credits per skill at 0.09 a call.

Without `--dry-run` it makes one model call (under 1 credit, **paid**) and writes a draft marked unreviewed. Edit it,
then score it. `cap select --requests FILE` scores a draft set on the stub, and its result is labelled draft, so it
never opens the whole-skill call. Other ways to test loading:

| How | Command | Cost |
| --- | --- | --- |
| Ask a model which skill it would pick | `cap trigger --cap skill:NAME --mode proxy --queries FILE --base main` | about 0.09 credits per query (paid) |
| Run a real agent per query | `cap trigger --cap skill:NAME --mode live --queries FILE --base main --budget-credits N` | a real run per query (paid) |
| Read loads from runs you already have | `cap trigger --cap skill:NAME --mode runs --from-runs DIR` | free |
| Score a finished live run with the frozen requests | `cap select --skill NAME --from-run DIR` | free |

You get recall first (did it load when it should), then precision (did it stay out when it should), each with a
95% interval, and what loaded instead. A proxy miss tells you something; a proxy hit is not proof.

### Step 4: write, review and sign off a baseline

A skill with no fresh baseline gives NO DATA. You write a new baseline as a draft. A second model family checks it,
a person who did not write it signs it, and then you freeze it. There are two ways to write the draft.

**Way 1: from a source file you edit (free).** Edit `bench/cap/skill-sources/<skill>.json`, then run:

```bash
node bench/runner/bench.js cap skill-author --skill <skill> --from-source bench/cap/skill-sources/<skill>.json
```

You see the draft folder it wrote under `bench/cap/baseline-drafts/` and the verifier's problem count. Never edit the
draft files by hand. For a skill outside this repository, use `--skill-from PATH` and add a `queries` list
(`{query, should_trigger}`) to the source file. Then a second family reviews the tasks **(paid)**, two calls a
skill: add `--review-only --work <out-dir>/review --ledger <out-dir>/review/ledger.jsonl --cap <cap>`, with
`--dry-run` first.

**Way 2: the rules writer (paid).** One model (glm-5) reads the skill and writes its rules. With `--vote`, three
judges vote on each rule. They come from other model families than the writer, and they see only the request and
the rule, not the skill. A rule stays when at least 2 of the 3 call it useful. Then the writer writes two batches of
8 tasks, a second family (deepseek-3.2) reviews them, and a task that still fails after one fix is dropped. The work
folder must be outside your home folder. Plan it first:

```bash
node bench/runner/bench.js cap skill-author --skill <skill> --vote --work /var/tmp/<run>/author --ledger /var/tmp/<run>/author/ledger.jsonl --cap <cap> --dry-run
```

You see each step as `todo` or `done`, the worst-case spend and your cap. Drop `--dry-run` to run it. A rerun reads
the saved replies and asks only for what is missing. Then read `rule-list.md` in the work folder: every rule, kept
or dropped, with each judge's vote and reason. The vote approves nothing. Your sign-off does.

**Sign and freeze (both ways).** Read the draft, then sign its exact bytes. Without `--by` and `--yes` the first
command only prints the files and their digest:

```bash
node bench/runner/bench.js cap baseline-sign --from bench/cap/baseline-drafts --skill <skill>
node bench/runner/bench.js cap baseline-sign --from bench/cap/baseline-drafts --skill <skill> --by <your-name> --yes
node bench/runner/bench.js cap baseline-freeze --from bench/cap/baseline-drafts --skill <skill> --dry-run
```

You see `dry run: would freeze <skill>: N files ...; every check passed, nothing written`. Drop `--dry-run` to
freeze. For a draft from the rules writer, add
`--vote-file /var/tmp/<run>/author/vote.json`, so the sign-off record keeps the vote's hash. The sign-off goes into
`bench/cap/baseline-signoffs.json`, and the folder goes into `bench/baselines/` with its `MANIFEST.json` entries.
Freeze refuses a draft whose bytes changed after you signed it, so a rebuilt draft needs a new sign-off. What each
exit code means is in [troubleshooting](troubleshooting.md#a-paid-step-ended-with-an-exit-code).

### Step 5: the paid quick run (paid)

The paid run answers each baseline task once with the skill and once without, on Kiro CLI, and three judges from
three model families read every answer. Plan it first; the plan is free:

```bash
node bench/runner/bench.js cap keep-prune --skill <skill> --provider kiro --run <run-id> --cap <cap> --ledger <out-dir>/ledger.jsonl --work <out-dir>/work --dry-run
```

Drop `--dry-run` to run it under the approved cap. It runs quick depth only, and only on a signed, frozen, fresh
baseline. The plan prints the calls by section (`planSkillCalls` in `bench/cap/kppaid.js`); for a 16-task baseline
it shows 240 calls for the skill and 120 for each of the two controls (the convention control and the dose ladder),
which are paid once per run id. Quote your own plan's numbers. Every call counts at 15 credits or its
real cost, whichever is larger, and a call that could pass the cap is refused before it starts. Saved replies are
reused, so the same command resumes after a stop. By default it calls the pinned Kiro CLI named in
`bench/ops/lib.sh`; on another host pass `--kiro-bin PATH --kiro-sha SHA256` for your own build.

Maintainers run this step with `bench/ops/workspace/run-skill-keep-prune.sh` (`controls`, then `skill NAME`, each
with `--plan` first). It is a wrapper for the maintainers' host: it takes a host lock, waits for low load and writes
under `/var/tmp` by default (`KP_WORK`, `KP_RUN`). Outside that host, use the `cap keep-prune` command above.

### Step 6: sign off the record

Open `<out-dir>/<run-id>/records/<skill>.md` and its `.json`. A person who did not write the skill fills the
record's `signoff` block (`by`, `date`, `decision`, `note`) by hand. When the quick and deep verdicts disagree,
`agree` is false: read both and decide; never average them.

## Reading the result

The record is `<out>/<run>/records/<skill>.json`, with a readable `.md` beside it. Read it top down:

1. **Loaded unit and stale lines.** A baseline is stale, and the record says NO DATA, when the skill's files changed
   after the baseline was frozen.
2. **Controls.** Two known-answer controls run beside the skill: a convention control that must show no task
   effect, and a dose ladder that must show rising harm. If either fails, no verdict is read.
3. **Readings A and B.** Each answer is read twice. A is a checklist written from the request alone: does the work
   get better? B is the skill's own rules: does the answer follow the skill? Each gives a gap (with minus without, on
   a 1 to 5 scale) and a 95% interval.
4. **Label**, one per depth:

| Label | Meaning |
| --- | --- |
| helps quality | the lower end of A is above 0 |
| harm | the upper end of A is below 0 |
| teaches conventions (human call) | B rose and A did not move: the skill changes style, not results. A person decides |
| no change | neither reading rose |
| NO DATA | fewer than 12 of every 16 tasks counted, a stale judgment, a failed control, or fewer than three judge families |

5. **Suggested verdict**, one per depth: `keep`, `lean keep`, `close call`, `lean prune`, `prune` or `no data`,
   with one action for the reviewer (the cut points are in `bench/cap/labels.js`).
6. **Whole-skill call.** NO DATA until a frozen selection result is given (step 3). Then it is ready for a person.
7. **Agree and sign-off.** `agree` says whether the two depths gave the same verdict.

## Appendix A: the per-skill study (deep effect)

This is a larger controlled study: the same tasks with the skill, without it, and with the skill again under a
second name (the A/A pair that shows the noise). Known-answer control skills run first and must pass. It costs
hundreds of credits per skill.

```bash
node bench/runner/bench.js cap skill-plan --base main --only code-review --out <out-dir>/plan
```

Then `cap skill-study --study DIR --init` with the same flags, `--dry-run`, and the waves. The study runs agents
on Kiro CLI and judges on Amazon Bedrock, so it needs a Kiro sign-in and AWS credentials. Every step, with its flags,
is in [Evaluate one skill](reference.md#evaluate-one-skill-step-by-step).

| Wave | Arms | Question |
| --- | --- | --- |
| 1 | skill present, the same again (A/A), skill deleted | Is it needed? The A/A pair sets the noise |
| 1f | skill forced to load, the same again, skill deleted | Does it help once loaded? Never changes a call |
| 2 | one section removed per arm (only after a loss in wave 1) | Which sections can go? |
| 3 | the same sections moved into `references/` | Which can move instead? |

`cap decide --study DIR` gives one call per skill:

| Call | Meaning |
| --- | --- |
| DELETE | Removing it lost no more than the 0.10 margin, or improved quality beyond the A/A spread |
| PRUNE | It is needed, but some sections can go or move. Line ranges and a patch come with it |
| KEEP | Removing it lost quality, and no section could be cut |
| NEEDS DATA | The study cannot tell, and says why |

A DELETE or PRUNE needs passed controls, an A/A arm, at least 15 runs per side, a skill that loaded in at least 30%
of control runs, and medium or high confidence. Anything weaker is NEEDS DATA: "this study cannot say", not "no
effect". `cap criteria --study DIR` then flags rubric items that do not tell the arms apart. `cap decide` also writes
the keep-or-prune record format beside each call (`decisions/records/`).

## Appendix B: rules, limits and other tools

- **Judges.** Each judged answer has three judges from three model families, none the agent's own, and its score is
  their median. With fewer, nothing is judged and the record says NO DATA, "not enough judge families" first. How
  the panel is chosen and calibrated is in [the judge panel guide](how-to/judge-panel.md).
- **Coverage.** A reading must count at least 12 of every 16 tasks, in each batch as well as pooled.
- **Fixing a baseline.** For a source fixed after its review, `--review-only --redo <batch>` sets that batch's saved
  review aside and asks again; `--reviewer amazon-ergo` (or `gpt-5.6-luna`) picks a calibrated family that wrote
  none of the source. `--rewrite-gone <old-baseline-dir> --reviewer <family>` rewrites only the rules whose quote left
  `SKILL.md`, keeps every other rule and task, and reviews once a batch (3 calls at most).
- **Signing a copy.** `cap baseline-sign --from-label TEXT` records where the signed folder came from, for a draft
  that does not sit in `bench/cap/baseline-drafts`.
- **Neighbour skills in the selection test.** `cap select --neighbours FILE` maps request ids to skills close to the
  one under test. A should-load request where only a listed neighbour loaded counts as neither a hit nor a miss.
- **Drafts.** `--baselines bench/cap/baseline-drafts` runs the stub on a draft baseline. Its record is labelled draft,
  its whole-skill call stays NO DATA, and a paid run refuses that folder.
- **Renamed or folded skills** stay NO DATA until a person records an approved migration in
  `bench/baselines/MANIFEST.json` `identities`.
- **Harness.** Keep-or-prune and per-skill studies run on Kiro CLI only, on the skills in this repository (see
  [Before you start](#before-you-start)).
- **Agent files, SOPs and context files** go through the same pipeline: [keep-prune-stages.md](keep-prune-stages.md).
- **The other skill benchmark.** `scripts/bench/` at the repository root is a separate skill benchmark (with and
  without the skill, Claude Code and opencode, USD on Bedrock). Its guide is `scripts/bench/README.md`. It shares the
  baseline format and the folder `bench/baselines/` with this one.

> [!IMPORTANT]
> **Common mistakes.** Stub numbers are not results. A forced-load gain is not a reason to keep a whole skill.
> A draft selection set never opens the whole-skill call. Do not refresh a stale baseline in place: write and
> sign a new one.

## Where to go next

- The reasoning behind each step, with worked cases: [cap playbook](cap-playbook.md)
- How skills are judged inside the full Konductor study: [how Konductor is benchmarked](konductor-bench.md)
- Choosing and calibrating judges: [the judge panel](how-to/judge-panel.md)
