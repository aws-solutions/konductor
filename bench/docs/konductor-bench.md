# How Konductor is benchmarked

[← bench home](../README.md) · [benchmark a skill](skills.md) · [keep or prune, stages 2 to 4](keep-prune-stages.md) ·
[run levels](run-levels.md) · [repeat it yourself](repeat-it-yourself.md)

This page is for you if you want to know how Konductor itself is tested, or run those tests. The bench asks two
questions:

1. **Is an agent better with Konductor than without it?** The whole package, on a pack of realistic tasks.
2. **Does each part earn its place?** Each skill, agent file, SOP and always-loaded context file, one at a time:
   keep it, fix it, trim it or prune it.

The same rules hold for both: code scores first, three judges from three model families score the rest, a gap
inside the noise is not a result, and a person signs off.

## Question 1: is Konductor better than the bare agent?

### The arms

All arms use the same model, the same effort, the same limits and a fresh home folder.

| Arm | What it is | What comparing it shows |
| --- | --- | --- |
| `vanilla` | the bare agent, nothing installed | the baseline |
| `konductor` | Konductor at one frozen commit | the whole package against the baseline |
| `konductor-noskills` | Konductor with every skill removed, prompts unchanged | against `konductor`: what the skills add; against `vanilla`: what the agents and rules add |

`konductor-noskills` is built with `cap variant --preset noskills`. Every Konductor run also records which skills,
SOPs and agents loaded, and when. A run where the target skill never loaded does not count toward that skill's
effect.

### The task pack

Tasks look like real work: a small repository or document set, and a request in a user's words. Each task has one
main phase of the software lifecycle (14, from ideation to incident) and one main role (9, from product manager to
reviewer). The tasks live in `bench/packs/konductor/scenarios/`, in batches by role (developer, review,
architecture, security, QA, product, program management, SRE, frontend, long work, Konductor's own plumbing).

Two kinds of control task sit among them. A **near-miss twin** uses the same project as a real task with a
different ask, where the target skill should not load. A **negative control** is a small, clear job where no skill
helps; it measures wasted loads, cost and time.

No step may tilt a task toward Konductor:

1. A short brief per phase and role, inspired by a public source whose licence is recorded. No internal data.
2. An author model from one of two families writes the prompt, the project, the hidden tests and a reference answer.
   Authors never see Konductor's skills.
3. A third family reads the finished task and only the skill descriptions, and tags which units would help. Tasks
   are never edited to fit a skill.
4. A reviewer from another family checks for leaks, ambiguity, a hidden answer, and tasks too easy or impossible.
5. Code refuses a prompt that names a skill, SOP, agent or method term (the leak lint, below).
6. A dry run: the reference answer must score 95 or more, an empty answer 20 or less, a lazy answer 40 or less, and a
   different correct answer 80 or more.
7. A small paid pilot checks that the task runs and tells arms apart. Then its hash is locked.

### Check the pack (free)

```bash
node bench/runner/bench.js scenarios lint bench/packs/konductor/scenarios --base main
```

You see each finding, then a line like `205 task(s) checked against origin/main@...: N finding(s), N known`. Known
findings are listed in `lint-baseline.json`; any other finding exits 1.

```bash
node bench/runner/bench.js scenarios coverage bench/packs/konductor/scenarios --base main --out /var/tmp/coverage
```

You see a line like `wrote .../coverage.json and coverage.md: N units, N covered, ...`. A unit counts as covered
with three targeted tasks, two of them held out, plus one twin or control.

### The run levels

The same pack, scorer and report run at three sizes. **LITE** is a quick check after a change, **STANDARD** a
broader look and the only level where tuning is allowed, and **FULL** the pre-registered verdict. Only FULL may give a
verdict. Pick a level with `run --level lite|standard|full`; FULL needs `--prereg FILE`. Tasks, arms, runs, costs,
caps and the commands for each are in [run levels](run-levels.md).

Every task is split by a fixed hash of its id, before any run: one in three is DEV, the rest HELD-OUT. Tuning happens
on DEV only. The verdict comes from HELD-OUT only, so nothing was tuned on the tasks that judge it.

### From numbers to one word

A made-up example: three HELD-OUT tasks, each run three times on two arms.

| Task | `vanilla` mean | `konductor` mean | Gap |
| --- | ---: | ---: | ---: |
| fix a flaky test | 61 | 70 | +9 |
| review a pull request | 55 | 58 | +3 |
| write a runbook | 72 | 71 | -1 |

The study takes the gap per task, then the mean of those gaps (+3.7 here). It resamples tasks, then runs, 10,000 times
to get a 95% interval for that mean. Say it is -1.0 to +8.4. That is **unsettled**: the interval reaches below 0 and
above the 5-point margin, so it fits no other word. More tasks narrow it. The words come from the code:

<!-- gen:verdict-words -->
Margin: 5 points. The first word that fits, in this order, wins.

| Word | Rule on the 95% interval [L, U] |
| --- | --- |
| **beats by the margin** | lower bound L over +5 |
| **beats** | L over 0 |
| **loses by the margin** | upper bound U under -5 |
| **loses** | U under 0 |
| **ties** | L over -5 and U under +5 |
| **unsettled** | none of the above |

Examples, computed by the same code:

| Interval (points) | Word |
| --- | --- |
| 6 to 9 | beats by the margin |
| 1 to 3 | beats |
| -2 to 4 | ties |
| -3 to -1 | loses |
| -8 to -6 | loses by the margin |
| -7 to 2 | unsettled |
<!-- /gen:verdict-words -->

The same comparison runs for `konductor` against `konductor-noskills`, and for `konductor-noskills` against
`vanilla`, and per phase and per role. Cost and time ratios sit beside every quality number.

## Question 2: does each part earn its place?

Each unit is checked on its own, in four stages:

| Stage | Unit | How it is checked |
| --- | --- | --- |
| 1 | a skill | its frozen baseline (rules and 16 tasks), answered with the skill loaded and without; a selection test asks whether the agent loads it at the right time |
| 2 | an agent file | the same, with a stub agent of the same name in the drop arm; the selection test asks whether the orchestrator delegates to it |
| 3 | a SOP | the same, with no SOP in the drop arm |
| 4 | an always-loaded context file | the same, with no file in the drop arm |

Each answer is read twice: reading A against a checklist written from the request alone (does the work get better?),
and reading B against the unit's own rules (does the answer follow the unit?). Two controls run beside every unit: a
convention control that must show no effect, and a dose ladder that must show rising harm. If either fails, no
verdict is read. The result is a label (helps quality, harm, teaches conventions, no change, or NO DATA) and a
suggested verdict (keep, lean keep, close call, lean prune, prune).

The commands, for one skill:

```bash
# free: check the skill, then try its record on the stub
node bench/runner/bench.js cap audit --base main --out /var/tmp/audit
node bench/runner/bench.js cap keep-prune --skill plan-review --run stub-pilot --out /var/tmp/kp

# paid: plan, then run the quick check under an approved cap
node bench/runner/bench.js cap keep-prune --skill <skill> --provider kiro --run <run-id> --cap <cap> --ledger /var/tmp/kp/ledger.jsonl --work /var/tmp/kp/work --dry-run
```

You see where each record was written and, for the plan, the calls and counted credits against the cap. The full
steps, including writing and signing a baseline with the rules writer, are in [benchmark a skill](skills.md). Stages
2 to 4 are in [keep or prune, stages 2 to 4](keep-prune-stages.md).

## The rules both questions share

- **Code first.** Hidden tests, checks and findings keys carry at least 70% of a task's score; judges at most 30%.
  No check rewards length, headings or a fixed format.
- **Three judge families.** Every judged answer has three judges from three model families, none the agent's own,
  and its score is their median. With fewer than three, nothing is judged and the result is NO DATA. Judges are
  checked against a person's ratings before their scores count ([the judge panel](how-to/judge-panel.md)).
- **Noise first.** A repeat of the same setup (the A/A pair) shows the noise. A gap inside it is not a result.
- **Locked in advance.** `scenarios prereg freeze` writes `PREREG.json`: every task's hash, the DEV and HELD-OUT
  lists, the margin, the verdict words and the stop rules. A run that does not match the lock is refused.
- **Paid runs are approved first,** each with a cap ([paid steps](paid-steps.md)).
- **One model.** Every claim names the model it was measured on, and holds only for it.
- **A person signs off.** A unit's row says "evidence: keep" or "evidence: prune candidate" until a person who did
  not write it signs it. Only then does it say keep or prune.

## What exists today

| Piece | State |
| --- | --- |
| The task pack | batches in `bench/packs/konductor/scenarios/`, listed by `suites/pack.json` |
| Leak lint, coverage, run levels, pre-registration lock, bootstrap and verdict words | built |
| `konductor-noskills` arm, the load check, dropping one unit (`cap variant --drop`) | built |
| LITE and STANDARD | both ran; each is a direction, not a verdict ([run levels](run-levels.md) has each level's state) |
| FULL, and any whole-package verdict | not yet; no verdict has been published |
| Stage 1, skills | the first batches of skills have readings; no verdict is signed off yet |
| Stages 2 to 4 | one context file has a quick record; the rest wait for baselines ([stages 2 to 4](keep-prune-stages.md)) |

> [!IMPORTANT]
> **Common mistakes.** Calling a LITE or STANDARD result a verdict: only FULL may. Taking `--suite lite` for the
> LITE level: they are different. Reading the made-up example above as a result. Comparing numbers from two
> different models or pack versions.

## Where to go next

- Run a level yourself: [repeat it yourself](repeat-it-yourself.md)
- One skill's keep-or-prune call, step by step: [benchmark a skill](skills.md)
- The earlier 2x2 study and its kit: [docs/repeat.md](repeat.md) and [docs/pilot-2x2.md](pilot-2x2.md)
