<!-- SPDX-License-Identifier: Apache-2.0 -->

# Skill benchmark

The skill benchmark measures whether a skill in `skills/` makes an agent's answers better. For each skill it takes a fixed set of tasks (realistic requests) and has an agent answer each one twice: once with the skill and once without it. Judge models then score each answer on its own, without being told which one it is. The gap between the two scores says whether the skill helped, changed nothing, or made answers worse.

This guide covers the vocabulary, the formats of the frozen baseline files (written by a model, checked before use) and the exclusions file, where files live, the offline `plan` command that checks the files and estimates the cost, and the jobs, the driver and the reports that run and read a benchmark. To run one, start with the Quickstart.

## How a run works

1. A **baseline** for the skill is written once and committed: the skill's rules, a set of tasks, and a checklist for each task. A run never changes it.
2. The agent answers every task twice, once per **arm** (with the skill, without it).
3. Judges score each answer on its own against a checklist. A judge sees one answer and is not told which arm it came from.
4. A report compares the two arms.

`plan` shows what steps 2 to 4 would do and cost, for the skills you pick. It makes no network or model call and writes no file.

## Quickstart

You need Node 22 or newer, the `claude` and `opencode` CLIs on `PATH`, and an AWS profile with Bedrock access. Each job exports short-lived credentials from that profile itself. Run every command from the repository root.

1. Make the settings file, then set `aws_profile` in it (left null, `AWS_PROFILE` is used). See Settings and cost.

   ```sh
   cp bench/config.example.json bench/config.json
   ```

   A settings file from an older version is refused once a setting is added. `node scripts/bench/upgrade-config.js` lists what it lacks, and `--write` adds each missing setting with its default (see Setup commands).

   Then check the host before anything is spent:

   ```sh
   node scripts/bench/doctor.js
   ```

2. See what a run would do and cost. This is offline and spends nothing:

   ```sh
   node scripts/bench/bench.js plan --skills convention-control --max-usd 30
   ```

3. Run it. In Kiro Crew, launch the workflow (see The Crew workflow). Without Crew, this loop does the same: it asks `next` for the next job, runs the command `next` prints, and stops at `done`, at a `stop` or at a job that does not exit 0. It then writes the report. It is PAID unless `--provider stub` is in `OPTS`.

   ```sh
   SKILLS=convention-control RUN=r1 MAX_USD=50 MAX_MINUTES=120 OPTS=
   START=$(date -u +%Y-%m-%dT%H:%M:%SZ)
   while LINE=$(node scripts/bench/bench.js next --skills "$SKILLS" --run "$RUN" --max-usd "$MAX_USD" \
     --max-minutes "$MAX_MINUTES" --started-at "$START" $OPTS); do
     echo "$LINE"
     case "$LINE" in *'"next":"done"'*) break ;; esac
     printf '%s' "$LINE" | node -e 'const c = JSON.parse(require("fs").readFileSync(0, "utf8")).command;
   process.exit(require("child_process").spawnSync(c[0], c.slice(1), { stdio: "inherit" }).status ?? 1)' || break
   done
   case "$LINE" in *'"next":"stop"'*) echo "STOP $LINE" ;; esac
   node scripts/bench/bench.js report --skills "$SKILLS" --run "$RUN" $OPTS
   ```

   `OPTS` holds flags for `next` and `report`, such as `--config my-settings.json`. To try the loop with no model call, set `RUN=stub-try` and `OPTS="--provider stub"`. `MAX_USD` and `MAX_MINUTES` are this run's limits: `next` answers `stop` when either is reached, and the loop prints `STOP` with the reason. Finished work stays on disk, so running the loop again resumes where it stopped.

   For a long run that nobody watches, use `scripts/bench/run-loop.sh` instead. It takes the same five values as environment variables (`SKILLS=... RUN=... MAX_USD=... MAX_MINUTES=... OPTS=... scripts/bench/run-loop.sh`) and also reads `NO_CONTROLS=1`, which leaves the added controls out and is reported by a `=== run <id> added the controls ...` status line. It runs from the repository root wherever it is started, and runs the same steps. A relative path in `OPTS` is read from the repository root, so use an absolute path when you start it from another folder. It also goes on past a job that exits 3 (partial), and stops when `next` names the same job twice, after `MAX_PASSES` passes (a whole number from 1 to 999999999, 12 by default), or when a job cannot run. Every status line it writes starts with `=== run <id>`, the reason a job could not run included; the JSON lines of `next` and `report`, and a job's own output, are printed as they are. Its exit status tells the outcome apart: 0 done, 1 a setting missing or wrong, 10 stop, 11 `next` failed or printed no JSON, 12 no progress, 13 a job failed, 14 not in a benchmark checkout, 15 done but partial, 16 the loop ended done or partial but the report failed (any other status is kept), 17 the pass limit was reached with work left. Bash reads all of the file before the run starts, so an edit to it during a run does not change that run.

4. Read `bench/out/<run>/report.md`. A label is trusted only when both controls (`convention-control,dose-ladder`) pass; see Controls. `plan` and `run-loop.sh` add them to a selection that names a skill, so the price `plan` shows includes them (`--no-controls` for `plan`, `NO_CONTROLS=1` for `run-loop.sh`, leave them out). The Quickstart loop above and the Crew workflow run what `SKILLS` names, so name the controls there. The two controls add about $21 at the upper estimate (p90), so `MAX_USD` must be at least 21 for a run of the controls alone.

A full run of one skill costs about $10, with an upper estimate (p90) of about $17 (see Settings and cost); with both controls a run of one skill comes to about $18 (mean) and $31 (p90). The default `max_usd` of 50 covers one skill and both controls per run at the upper estimate, and the default `total_cap_usd` of 100 about three such runs; see Spend limits and the ledger before you raise them.

## Glossary

| Term      | Meaning                                                                                                                                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Arm       | One way of answering a task. `with` has the skill installed; `without` does not.                                                                                                                                                     |
| Baseline  | The frozen files for one skill: rules, tasks and bucket sidecars, committed under `bench/baselines/<skill>/`. Stale when `SKILL.md` or the rules change.                                                                             |
| Rule      | One instruction from `SKILL.md`, with a quote that must appear in the file and a class.                                                                                                                                              |
| Class     | `useful` changes what an answer says. `style` is a format or wording rule. `generic` is good practice for any answer.                                                                                                                |
| Task      | A realistic request, written so that at least two rules matter without being named. Each task has a checklist, its `rubric`.                                                                                                         |
| Batch     | A named set of tasks for one skill, such as `b1`, with one task file. A second batch of fresh tasks checks that a result holds beyond the first set.                                                                                 |
| Reading B | The rules reading: judges score each answer on its own against the task's rules checklist. Its scale is `items`.                                                                                                                     |
| Reading A | The request-only reading: the same answers scored against a checklist written from the request alone. Its scale is `outcome`. Its writer is `lib/request-checklist.js`, and the `checklists` job runs it. `plan` counts those calls. |
| Seat      | One judge: a name (`anthropic`, `openai`, `xai` by default) and a model. The seats use models from different families.                                                                                                               |
| Bucket    | Where a checklist item counts, set by its rule's class: `value` (`useful`), `format` (`style`) or `guard` (`generic`).                                                                                                               |
| Guard     | The `guard` bucket: items from generic rules. They show whether the skill leaves ordinary quality alone. See The guard report.                                                                                                       |
| Exclusion | A task left out of reading A only, with a reason and a date, when the checklist writer cannot make a usable checklist for it. Never allowed for reading B.                                                                           |
| Ledger    | The append-only file `bench/out/ledger.jsonl` of every paid call of all runs: its upper estimate, then the cost its CLI reports or, with none, its mean. See Spend limits and the ledger.                                            |
| Run id    | The name of one run's folder under `bench/out/`. Default: `default`.                                                                                                                                                                 |
| Stage     | A step of a run as `plan` lists it: 1 prep, 2 rules reading, 3 request-only reading, 4 report.                                                                                                                                       |

## Where files live

```
skills/<skill>/SKILL.md                      the skill under test (read only)
agents/*.agent-spec.json                     agents; one that lists the skill answers for it (read only)
scripts/bench/prompts/                       judge and checklist-writer prompt templates (byte-exact, see Judge prompts)
scripts/bench/doctor.js                      host and settings check (see Setup commands)
scripts/bench/upgrade-config.js              adds the settings a file lacks (see Setup commands)
scripts/bench/approve.js                     the owner's check for many skills (see Setup commands)
scripts/bench/skills/<control>/SKILL.md      a control skill (see Controls)
scripts/bench/controls/<control>/            its baseline: rules.json, tasks-<batch>.json, tasks-<batch>.buckets.json
scripts/bench/controls/dose-ladder-v1.json   the dose ladder
bench/config.json                            the settings (git-ignored), see Settings
bench/exclusions.json                        tasks left out of reading A
bench/baselines/MANIFEST.json                the SHA-256 of every baseline file (see Manifest)
bench/baselines/<skill>/rules.json           frozen rules
bench/baselines/<skill>/tasks-<batch>.json   frozen tasks, one file per batch
bench/baselines/<skill>/tasks-<batch>.buckets.json
bench/out/<run-id>/                          run data (git-ignored)
  answers/<skill>/<batch>/<task>.<with|without>.json
  raw/<skill>/<batch>/<task>.<with|without>/raw.jsonl   subject event log, and its kept earlier tries
  checklists/<skill>/<batch>/<task>.json
  judgments/<items|outcome>/<skill>/<batch>/<task>.<seat>.<with|without>.json
  judgments/<items|outcome>/<skill>/<batch>/<task>.<seat>.<with|without>.json.failed-<time>   a judgment that failed every try, kept with its error
  jobs/<job>.<skills>.log, .pid            job logs and pid files (private, see Job folder)
  report.json, report.md
```

Everything under `bench/out/` is git-ignored. Baselines are committed. A small valid example of every file lives in `tests/fixtures/bench/repo/`.

Names that become file names (skill, batch, task id, seat, run id) are checked so none can point outside its folder. A skill name is lowercase letters, digits and `-`, up to 128 characters, and a batch name is the same. A task id or run id starts with a letter or digit, then letters, digits, `.`, `_` and `-`, up to 128 characters, with no `..`. The run ids `ledger.jsonl` and `ledger.jsonl.lock` are not allowed, in any letter case, because `bench/out/ledger.jsonl` is the spend ledger and `bench/out/ledger.jsonl.lock` is its lock file. Two task ids in one task file (or in one batch of the exclusions file) that differ only in case, such as `T1` and `t1`, are refused with both ids named, because macOS and Windows file systems would give them one file. A seat name is lowercase letters, digits, `_` and `-`, starting with a letter or digit, up to 64 characters. It has no `.`: a judgment file is named `<task>.<seat>.<arm>.json`, and with no `.` in the seat, two different pairs of task and seat can never share a file. It has no capitals, because macOS and Windows file systems ignore case and seats `A` and `a` would overwrite each other's file. A seat name in `models.judges` that breaks these rules is refused with the setting named.

All five baseline, manifest and exclusion files are JSON with `"format_version": 1`. Rules, tasks and buckets are written by a model and then frozen; `bench/exclusions.json` is written by a person; `MANIFEST.json` is written by `baseline-manifest.js`. A reader refuses an unknown version, a missing field, a field of the wrong type and an extra field, so a typo cannot pass quietly. `plan` names the file and the field for every problem it finds.

Files are read as UTF-8. A leading byte order mark, which some Windows editors add, is ignored. A key that appears twice in one object is an error that names the key, where it is and the line, because a JSON reader keeps only the last one and the earlier record would be dropped without a word. This applies to every JSON file `plan` reads, including `bench/config.json`.

## File formats

### Rules file: `bench/baselines/<skill>/rules.json`

The rules of the skill that the benchmark checks.

```json
{
  "format_version": 1,
  "skill": "brew-log",
  "skill_md_sha256": "<64 hex characters>",
  "request_context": "A request to write a short log entry for a tea or coffee brew.",
  "rules": [
    {
      "id": "brew-log-r01",
      "source_quote": "Open with the water temperature and the steep time.",
      "class": "useful",
      "outcome": "The entry begins with the water temperature and the steep time.",
      "why": "A later reader needs both to repeat the brew.",
      "scenario_hint": "A brew where the requester wrote down both."
    }
  ]
}
```

| Field             | Rule                                                                               | Why                                                                                               |
| ----------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `skill`           | The skill's folder name.                                                           | Catches a rules file moved to the wrong folder.                                                   |
| `skill_md_sha256` | SHA-256 of the bytes of `SKILL.md`, 64 lowercase hex characters (`shasum -a 256`). | If `SKILL.md` changes, the rules may be out of date, so `plan` marks the baseline `rules stale`.  |
| `request_context` | One sentence of text.                                                              | Tells whoever writes tasks what kind of request the skill answers.                                |
| `rules`           | At least 3.                                                                        | With fewer, one rule decides the whole result.                                                    |
| `rules[].id`      | `<skill>-rNN` with two or more digits, unique in the file.                         | Checklist items and bucket entries point at rules by id.                                          |
| `source_quote`    | A phrase that appears in `SKILL.md`, ignoring case and spacing.                    | Ties the rule to the skill's own words. Checked while the hash above still matches.               |
| `class`           | `useful`, `style` or `generic`.                                                    | Sets the bucket. `plan` warns when no rule is `generic`, because the guard bucket would be empty. |
| `outcome`         | What a good answer shows, as a checkable statement.                                | The basis of the checklist item.                                                                  |
| `why`             | Text, may be blank.                                                                | For the person who reviews the baseline. No check or score reads it.                              |
| `scenario_hint`   | Text: a situation where the rule matters.                                          | Helps whoever writes tasks make the rule matter.                                                  |

A rules file may also carry an optional `source` object, which records the commit and the skill-folder tree the rules were written from: `{ "commit", "tree", "subject": { "sha256", "paths", "unresolved" } }`. `commit` and `tree` are 40-character lowercase Git object ids, `sha256` is 64 lowercase hex characters, and `paths` (1 to 64 entries) and `unresolved` (up to 64 entries) are paths of at most 256 characters inside the skill folder of the rules file, such as `plan-review/SKILL.md` for the skill `plan-review`: no `.` or `..` segment, no empty segment, and no path of another skill. A rules file without `source` hashed `SKILL.md` only. `source` is part of the bytes that `rules_sha256` in each task file hashes, so it is never edited after the tasks are written.

### Task file: `bench/baselines/<skill>/tasks-<batch>.json`

The tasks of one batch, each with its checklist. The file name must say the batch: `tasks-b1.json` holds `"batch": "b1"`.

```json
{
  "format_version": 1,
  "skill": "brew-log",
  "batch": "b1",
  "generated_at": "2026-01-15T10:00:00Z",
  "model": "human",
  "skills_version": "fixture-1",
  "rules_sha256": "<64 hex characters>",
  "scenarios": [
    {
      "id": "brew-log-rules-1",
      "title": "Morning sencha that came out sharp",
      "target_section": "Rules",
      "prompt": "<a request of 45 words or more>",
      "rubric": [
        "The entry opens with the 80 C water temperature and the two minute steep.",
        "...four to seven more items..."
      ]
    }
  ]
}
```

This example is cut short. A valid file has at least 5 tasks, each with 5 to 8 rubric items.

| Field                     | Rule                                                                                                                           | Why                                                                                                 |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `skill`, `batch`          | Must match the folder and the file name.                                                                                       | Catches a file copied to the wrong place.                                                           |
| `generated_at`            | A real UTC time such as `2026-01-15T10:00:00Z`: hour 0 to 23, minute and second 0 to 59, and an optional fraction of a second. | Records when the tasks were written.                                                                |
| `model`                   | Text: who wrote the tasks (`human` or a model id).                                                                             | Records where the tasks came from.                                                                  |
| `skills_version`          | Any non-blank text.                                                                                                            | A label for the version of the skills the tasks were written against.                               |
| `rules_sha256`            | SHA-256 of the bytes of `rules.json`.                                                                                          | If the rules change, `plan` marks the batch `tasks stale`.                                          |
| `scenarios`               | At least 5, with ids unique in the file.                                                                                       | With fewer, one odd task can decide the result.                                                     |
| `id`                      | A valid name (see above).                                                                                                      | Becomes part of the file names of answers, checklists and judgments.                                |
| `title`, `target_section` | Text. `target_section` is the part of the skill the task exercises.                                                            | For the person who reviews the baseline.                                                            |
| `prompt`                  | At least 45 words. It must not name the skill, contain a rule id, or contain a rule's `source_quote`.                          | A request needs enough facts for rules to matter. A prompt that names a rule hands the answer away. |
| `rubric`                  | 5 to 8 items.                                                                                                                  | Fewer than 5 makes each item weigh too much. More than 8 is hard for a judge to apply evenly.       |
| each rubric item          | 12 to 400 characters, one item per rule outcome, checkable in any output format.                                               | Under 12 is a label, not a checkable statement. Over 400 is usually several statements in one.      |
| `why_skill_matters`       | Optional text.                                                                                                                 | A note for the reviewer, never shown to the agent or a judge.                                       |
| `trims`                   | Optional list, written by `trim` (see Trimming easy tasks). Each entry is described below.                                     | The tasks that left this batch, so a report can say which trims a task bank went through.           |

A prompt "names the skill" when the skill's name appears as a whole word. A hyphenated name such as `brew-log` is caught anywhere. A single-word name such as `verification` is caught when it is in quotes or next to the word "skill", because it is also an ordinary word.

`trims` is absent from a file that was never trimmed, and from every file trimmed before the field existed; both stay valid and no reader needs it. Each entry holds the fields below, all required, and nothing else is allowed. The trim writes one entry for each batch it changes:

| Field           | Rule                                                                   | Why                                                               |
| --------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `run_id`        | A valid name (see above): the run whose judgments decided the trim.    | Names the evidence. The file is committed, so the name is public. |
| `threshold`     | A number from 1 to 5: the `--threshold` the trim used.                 | Says how easy "easy" was.                                         |
| `min_per_batch` | A whole number of at least 5: the `--min-per-batch` the trim used.     | Says how small the batch was allowed to get.                      |
| `date`          | A real date written `YYYY-MM-DD`; `trim` writes the UTC day.           | Dates the trim.                                                   |
| `dropped`       | At least one task id, each a valid name and none still in `scenarios`. | The tasks that left this batch. An id listed twice is refused.    |

The history sits in the task file, not in a file of its own, because the trim already rewrites that file, the manifest already hashes it and the format check already reads it; a separate file would be a new kind of baseline file for the layout, the manifest and the loader to know about.

### Bucket sidecar: `bench/baselines/<skill>/tasks-<batch>.buckets.json`

Says which rule each checklist item came from and which bucket it counts in. Item `n` of a task's `rubric` is item `"n"` here.

```json
{
  "format_version": 1,
  "skill": "brew-log",
  "batch": "b1",
  "rules": {
    "brew-log-r01": { "class": "useful", "kept": true, "bucket": "value" },
    "brew-log-r06": { "class": "style", "kept": false, "bucket": "format" }
  },
  "scenarios": {
    "brew-log-rules-1": {
      "1": { "bucket": "value", "rule_id": "brew-log-r01" }
    }
  }
}
```

| Field                  | Rule                                                                              | Why                                                 |
| ---------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------- |
| `rules`                | Lists exactly the rules of `rules.json`, each with the same `class`.              | The sidecar cannot drift from the rules.            |
| `rules.<id>.bucket`    | `useful` goes with `value`, `style` with `format`, `generic` with `guard`.        | One class, one bucket.                              |
| `rules.<id>.kept`      | `false` when the owner dropped the rule from checking.                            | A dropped rule must have no item in any task.       |
| `scenarios`            | One entry for every task in the task file, and none for a task that is not there. | Every item can be traced.                           |
| `scenarios.<task>.<n>` | Items numbered 1 to n with no gap; n equals the length of the task's `rubric`.    | Item `n` here is item `n` of the checklist.         |
| `bucket`, `rule_id`    | `rule_id` names a kept rule, and `bucket` equals that rule's bucket.              | An item counts in the bucket of the rule it checks. |

### Exclusions file: `bench/exclusions.json`

Optional. Lists tasks left out of reading A.

```json
{
  "format_version": 1,
  "batches": {
    "b1": {
      "scenarios": [
        {
          "id": "brew-log-rules-3",
          "scales": ["outcome"],
          "reason": "the checklist writer was blocked on this request twice",
          "date": "2026-01-16"
        }
      ]
    }
  }
}
```

| Field     | Rule                                                   | Why                                                                                          |
| --------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `batches` | Keys are batch names. A task is listed once per batch. | Batch names are shared by every skill, so an id is looked up across skills.                  |
| `id`      | A task id.                                             | `plan` warns when it matches no task of any skill with a baseline, which is usually a typo.  |
| `scales`  | Exactly `["outcome"]`. `items` is refused.             | A task may leave reading A, never reading B.                                                 |
| `reason`  | 20 to 500 characters.                                  | Lets a reader see later why the task was left out. It is printed in reports, so it is short. |
| `date`    | A real date written `YYYY-MM-DD`.                      | Records when the decision was made.                                                          |

### Manifest: `bench/baselines/MANIFEST.json`

The hash of every file under `bench/baselines/`, so a change to a frozen baseline shows as a changed hash in review.

```json
{
  "format_version": 1,
  "files": {
    "brew-log/rules.json": "<64 lowercase hex characters>",
    "brew-log/tasks-b1.json": "<64 lowercase hex characters>",
    "brew-log/tasks-b1.buckets.json": "<64 lowercase hex characters>"
  }
}
```

Each key is `<skill>/rules.json`, `<skill>/tasks-<batch>.json` or `<skill>/tasks-<batch>.buckets.json`, and each value is the SHA-256 of that file's bytes. Write it after a baseline changes, and check it before a baseline is committed:

```
node scripts/bench/baseline-manifest.js write
node scripts/bench/baseline-manifest.js check
```

`check` finds, and names the file of:

| Finding                                                 | What it means                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A file the manifest lacks, or one it lists that is gone | The manifest and the folder disagree.                                                                                                                                                                                                                                                                                                                      |
| A hash that differs                                     | The file changed since `write`. Run `write` only for a change you meant.                                                                                                                                                                                                                                                                                   |
| A file that is not a baseline file                      | Only the three file names above may be in a skill folder, and only skill folders and `MANIFEST.json` may be in `bench/baselines/`.                                                                                                                                                                                                                         |
| Credential-shaped text                                  | A match of the redactor's patterns (redact.js: AWS key id, secret key and token shapes, a Bedrock key, a `Bearer` value of 20 or more characters, the run canary) or of a private key header, a GitHub, Slack or Google key, a Slack incoming-webhook URL or a JWT. The documented AWS example keys pass, and prose that only names a kind of secret does. |
| A home-directory path                                   | A path into a user's home folder, in the macOS, Linux or Windows form.                                                                                                                                                                                                                                                                                     |
| A 12-digit number                                       | Anything but the AWS documentation account ids `123456789012`, `111122223333` and `444455556666`. A run of digits inside a longer word, such as a hash, is not counted.                                                                                                                                                                                    |
| A skill that fails its formats                          | The same checks `plan` makes of the skill's files, and one problem for a skill whose `SKILL.md` is gone.                                                                                                                                                                                                                                                   |

Each file is read as its bytes and as the strings and keys a reader sees, so a JSON escape such as `\n` in front of a number or `\u0041` in a key id does not hide it, and neither does a UTF-8 byte order mark at the start of the file (the bench's JSON reader drops it, and so does the scan). A finding never prints the text it matched, except the last four digits of a 12-digit number, so it can be found; the messages of the format check, which quote the value they refuse, go through the redactor and mask a 12-digit number the same way. The manifest covers `bench/baselines/` only: the control baseline under `scripts/bench/controls/` is reviewed as a plain file. A stale rules or tasks file is a warning, not a problem: `plan` reports it, and a refreshed baseline fixes it. Exit codes are the driver's: 0 clean, 1 a problem found, 64 usage error, 66 a file or folder is missing, 70 a bug in the benchmark, 74 I/O error. On a branch that has no `bench/baselines/` folder yet, `check` exits 66.

### How a baseline is produced and re-frozen

The files under `bench/baselines/` are data. Two commands here write them: `bench.js trim` (see "Trimming easy tasks") removes easy tasks from a committed baseline, from the task files and their bucket sidecars, and rewrites the manifest; and the rules writer (`rules`, `vote` and `tasks` jobs, then `finish-baseline.js`) writes new rules files and task files; see "The rules writer jobs".

- **How they were made.** The first baselines (35 skills, added in three steps of 12, 12 and 11 skills; the three whose skills later left `main`, `adr-generator`, `asana-sprint-planning` and `dynamodb-validation`, were removed again) were written outside this repository: the rules by the rules writer, and the tasks and buckets by a converter that turned the writer's output into the formats above.
- **Baselines added later.** 21 more skills were copied, untrimmed, from two trusted runs (13 skills from one, 8 from the other), and their hashes were left as they were frozen. Two more, `adversarial-design-review` and `threat-modeling`, came from another bench, not from the writer and the converter: a worker hand-drafted them in that bench's pilot store and signed them there, and their rules file carries a `source` record (see "Rules file"). A baseline is frozen: a skill whose `SKILL.md` changed since is `rules stale` in `plan` until it is frozen again. `adversarial-design-review` is an example: its `SKILL.md` changed on main after v2.0.0, so `plan` shows it as `rules stale` and it needs freezing again like the other 53.
- **What was edited by hand after the conversion.** The easy tasks of the first baselines were trimmed (a task that both arms answered at the top of the scale is left out); the baselines added later are untrimmed until `trim` runs on a trusted run that measured them. The hashes of `adversarial-code-review-pass-integrity` were refreshed after its files changed. Made-up account numbers were replaced by AWS documentation account ids: in the third baseline step in four task files of `iam-policy-design` and `policy-validation`, and later in three task files of `adversarial-code-review-pass-security` and `architecture-diagram-generation`. Three more edits were made to task files of the later baselines: a fixture UUID in a task file of `adversarial-code-review-pass-schema` was changed, because the manifest scan read its last group as a 12-digit number; the secret part of an example Slack webhook URL in a task file of `adversarial-code-review-pass-security` was shortened, so it is not the shape of a live one; and the `model` text of the four task files of `adversarial-design-review` and `threat-modeling` was edited after they were signed, to drop the name of an internal tool and a reviewer model id. Because of that last edit those four files no longer match the hashes of the pilot store, and the pilot store's own rule is that a baseline edited after sign-off is not run paid. Here the files are covered by `MANIFEST.json`, which holds the hashes of the edited bytes. These edits are in the committed files only. `bench.js trim` repeats the easy-task trim from the judgments of a trusted run, but no tool in this repository repeats the other edits, so a file written again by the writer and the converter would not have them.
- **What a file records about itself.** A task file carries `model` and `generated_at`, so it says which model wrote it and when. `rules.json` carries neither: it records the hash of the `SKILL.md` it was written from and, when it has a `source` record, the commit and tree, but nothing about who or when. The `model` of the four pilot task files is free text that says the files were drafted by a Claude model and reviewed by a non-Claude model; it is not a model id.
- **Re-freezing.** To freeze a baseline again (a changed `SKILL.md`, new rules, new tasks), run the rules writer for the skill and write the result with `finish-baseline.js --replace` (see "Writing the baseline"). The easy tasks go again with `trim` after a trusted run of the new baseline. The hand edits listed above are not repeated: the writer's checks refuse the text they removed.
- **What the manifest tool does.** `baseline-manifest.js write` records the SHA-256 of each file as it is, and `check` compares those hashes and scans the files (see the table above). Neither produces or changes a baseline file. Run `write` after you have changed a baseline on purpose, and `check` before you commit.

### Rule drift of the later baselines

A baseline is hash-guarded, not kept current: its rules quote the `SKILL.md` they were written from. The table counts, for the 21 skills copied from the two trusted runs, how many of the 12 rules still have their `source_quote` in `SKILL.md` on `origin/main`. They were frozen against the `skills/` folder before main v2.1.0, so on a branch that has main v2.1.0 `plan` reports all 21 as `rules stale`, the 4 with 12 of 12 quotes included, because the check compares the hash of `SKILL.md`, not the quotes. `threat-modeling` is written from `SKILL.md` as it is on main. `adversarial-design-review`'s `SKILL.md` changed in v2.1.0, so `plan` now reports it as `rules stale` too (its 17 quotes are all still found). Of the 57 baselines, `plan` shows 54 as `rules stale` and 3 as `ready` (`threat-modeling` and the two controls).

| Quotes found on main | Skills                                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 0 of 12              | `dynamodb-design`                                                                                                              |
| 3 of 12              | `argumentation-reference`                                                                                                      |
| 6 of 12              | `about-konductor`, `backend-development`, `git-merge`, `humanize-writing`, `smithy-modeling`                                   |
| 8 of 12              | `non-functional-requirements`                                                                                                  |
| 9 of 12              | `smithy-validation`                                                                                                            |
| 10 of 12             | `architecture-diagram-generation`, `constraints`, `git-workflow`, `ui-text-validation`                                         |
| 11 of 12             | `adversarial-code-review-pass-security`, `agents-md-authoring`, `backend-review`, `decision-writing`, `system-design-patterns` |
| 12 of 12             | `adversarial-code-review-pass-schema`, `architecture-advisor`, `status-reporting`                                              |

Freeze `dynamodb-design` and `argumentation-reference` again before any run; the other skills with fewer than 12 matches have rules for text that main has since changed. These baselines are not counted as ready to run until they are frozen again or trimmed. The baselines are not refreshed in this series.

## Setup commands

Three commands help a first run. Each is offline unless it says so, and none commits.

| Command                                                                                         | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Exit codes                                       |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `node scripts/bench/doctor.js [--config <file>] [--root <dir>] [--skills a,b] [--call]`         | Checks Node 22, the `claude` and `opencode` CLIs, the settings file, the AWS profile and how long its session lasts (under 4 hours is a warning), each judge and writer model in `aws_region` (`aws bedrock get-inference-profile` or `get-foundation-model`, free), that the free memory holds the widest OpenCode job of the settings (a warning when it does not), that `bench/out` can be written, and with `--skills` that the skills exist. One `ok`, `WARN` or `FAIL` line per check, with a `fix:` line under each WARN and FAIL. The subject model is a name the `claude` CLI resolves and is checked by stage 1 of a run. `--call` also sends each model one request with a 16-token reply limit, which proves the role may call it: PAID, well under one cent a model, and not booked in the spend ledger. No credential value is printed. | 0 ready (warnings allowed), 1 a check failed, 64 |
| `node scripts/bench/upgrade-config.js [--config <file>] [--write]`                              | Adds each setting the file lacks, with its default from `bench/config.example.json`, and changes nothing else: a set value stays, and an open map (`models.judges`, the `*_by_seat` maps) is not filled in. A setting this version does not have is listed and left for a person. Without `--write` it writes nothing; with it the old file is kept as `<file>.bak-<time>`, and a missing file is made from the example. It then checks the file as every command does.                                                                                                                                                                                                                                                                                                                                                                               | 0 valid, 1 problems a person must fix, 64, 74    |
| `node scripts/bench/approve.js --skills a,b [--out <file>]`, then `--by "<name>" [--at <date>]` | The owner's check of the rules writer for many skills; see The rules writer jobs. It writes only `approval.json` and `approval.md`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 0, 1 a skill cannot be shown or approved, 64, 74 |

## Running `plan`

```
node scripts/bench/bench.js plan --skills brew-log,pantry-note --root tests/fixtures/bench/repo
```

With no `--skills`, `plan` prints its usage and the skills that have a baseline, and plans nothing.

| Option            | Meaning                                                                                                                                                                                                                                                                                                                                                     |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--skills <a,b>`  | Skills to plan. Each must have `skills/<name>/SKILL.md`, or be a control (`convention-control`, `dose-ladder`). `plan` adds both controls when the selection names a skill and the repository has them, and says so in a warning. The dose ladder is priced as reading A only: one writer call per task and one judge call per dose, task, seat and answer. |
| `--no-controls`   | Price the named skills alone.                                                                                                                                                                                                                                                                                                                               |
| `--run <id>`      | Run folder under `bench/out/` (default `default`). A call counts as done if its file exists.                                                                                                                                                                                                                                                                |
| `--max-usd <n>`   | Spend limit for this run in USD (default 50), a plain decimal such as `2.5`. Hex, exponents, signs and spaces are refused. It cannot be set above `total_cap_usd`.                                                                                                                                                                                          |
| `--config <file>` | Settings file to use instead of `bench/config.json`.                                                                                                                                                                                                                                                                                                        |
| `--root <dir>`    | Repository root to read (default: this checkout).                                                                                                                                                                                                                                                                                                           |
| `--json`          | Print the plan as JSON. A flag that takes no value refuses one: `--json=false` exits 64.                                                                                                                                                                                                                                                                    |

`--all` and `--changed-since` are not available yet and exit 64.

### JSON output

With `--json` the plan is one JSON object. `pending_usd` is the estimated cost (the mean) of the pending calls rounded to cents, and `pending_usd_unrounded` the same sum before rounding. `pending_usd_p90` is the upper estimate (the p90) rounded to cents, and `pending_usd_p90_unrounded` the same sum before rounding, which is what is compared with the limits. `worst_case_usd` is the upper estimate too, rounded to cents. Each stage has `usd` (mean) and `usd_p90`. `within_max` says whether the plan is within `max_usd`, counting what this run has already spent or reserved (`run_usd`). `within_total_cap` says whether it keeps the ledger within `total_cap_usd` (`null` when the ledger cannot be read). `ledger` holds what the spend ledger holds: `total_usd` spent, `reserved_usd` in live reservations, `calls` settled, `unstarted_calls` (charged 0), `expired` (`count` and `usd` of reservations past their expiry, counted as spent) and `projected_usd` (the total with this plan). `ok` is `true` when nothing refused the plan, which is exit code 0, and is the field a script should read.

### Statuses

| Status               | Meaning                                                                                                                                                                                             |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ready`              | Valid baseline, up to date. Planned in full.                                                                                                                                                        |
| `rules stale`        | `SKILL.md` changed since `rules.json` was written. Reading A is planned; reading B waits for a refreshed baseline.                                                                                  |
| `tasks stale`        | `rules.json` changed since a task file was written. Reading A is planned; reading B is left out for that batch.                                                                                     |
| `invalid baseline`   | A file breaks its format or contradicts another, or `rules.json` has no `tasks-<batch>.json` file next to it. Every problem is listed, also when no agent lists the skill, and the plan is refused. |
| `invalid agent spec` | An agent spec that may list the skill has bad JSON, a repeated key or a wrong `skillNames`, or the arm builder refuses the pair (see Arms). The file is named and the plan is refused.              |
| `no baseline`        | The skill has no baseline folder. Nothing to plan.                                                                                                                                                  |
| `no agent`           | No agent lists the skill. Nothing to plan.                                                                                                                                                          |

The agent for a skill is the agent whose `agents/<name>.agent-spec.json` lists the skill under `dependencies.skills.skillNames`. If several list it, `k-developer` is used when it is one of them, otherwise the first by name. A control skill runs under its fixed agent. Every spec in `agents/` is read, in name order, with the same reader as the baseline files: a byte order mark is fine and a repeated key is refused. A spec that cannot be used is never skipped, because the plan would then name another agent or say `no agent`; it is the problem `invalid agent spec`.

### Exit codes

| Code | Meaning                                                                                                                                                                                       |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | Done.                                                                                                                                                                                         |
| 1    | The plan is refused: an invalid baseline or agent spec, a projected cost above `max_usd`, a plan that would take the spend ledger past `total_cap_usd`, or no selected skill that can be run. |
| 64   | Usage error: a bad flag or value, an unknown skill, or a settings file that cannot be read. For `cost-profile`, also a ledger with a corrupt line.                                            |
| 66   | A file or folder the plan needs is missing.                                                                                                                                                   |
| 70   | Internal error: a bug in the benchmark. One line says so. `BENCH_DEBUG=1` adds the stack trace.                                                                                               |
| 74   | I/O error reading a file or folder, such as permission denied. This includes a baseline, exclusions or agent spec file that cannot be read.                                                   |

Every failure except 70 prints an `error: <what> (<file>)` line to stderr and no stack trace. Bad JSON or a repeated key in a baseline or in `bench/exclusions.json` is not a crash: the file is listed as a problem and `plan` exits 1. Bad JSON or a repeated key in a settings file exits 64. A file that cannot be read at all (permission denied, a symlink loop, a folder in place of a file) is not bad JSON: it exits 74 for a baseline, exclusions, agent spec or `SKILL.md` file, and a file that vanishes while it is read exits 66. A baseline file that is not there is not an I/O error: it is listed as `file is missing` and the plan exits 1. The settings file is the exception: any problem reading it, including one of these, exits 64. A plan whose selected skills are all `no baseline` or `no agent` has nothing to run: `plan` exits 1 and prints one line under `Refused` that names each skill and its status. A selection that also holds a skill that can be run is not refused for that reason. `node scripts/bench/bench.js --help` lists the same codes.

## Settings and cost

Every command reads its settings from `bench/config.json`, which is git-ignored. To start one, run `cp bench/config.example.json bench/config.json` and then edit it. Without it, a command stops with a line that names the full path of the settings file it looked for and the `cp` command that makes it there. The committed `bench/config.example.json` holds every setting at its default, and the settings file must hold every setting too: a missing one is refused by name (`<setting>: missing; copy it from bench/config.example.json`), and so is a setting the example does not have. `--config <file>` reads another file instead, with the same rules. The limits must satisfy `max_usd <= total_cap_usd`. The old `stop_usd` and `hard_cap_usd` are refused with a message that names `total_cap_usd`, so a stale settings file cannot pass. The old `orders_per_pair` is refused too (`removed: each answer is scored on its own`), and so are the old `agent_for` (`removed: the agent comes from the agent specs`) and `needs_tools` (`removed: not in the MVP`). A settings file must hold every setting of `bench/config.example.json`: after an update, copy any new setting into your file. The refusal names it.

| Setting                           | Default                                                                                                    | What it does                                                                                                                                                                                                                                                                              | When to change it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `models.subject`                  | `claude-sonnet-5-5`                                                                                        | The model that answers the tasks, with and without the skill.                                                                                                                                                                                                                             | To measure the skills on another model. Work made with the old model is stale.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `models.judges`                   | `anthropic`: `us.anthropic.claude-opus-5-5`, `openai`: `us.openai.gpt-6.1-terra`, `xai`: `us.xai.grok-4.7` | The judge seats, seat name to model. A seat name is lowercase letters, digits, `_` and `-`.                                                                                                                                                                                               | To add, drop or repin a judge. Work made with the old model is stale.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `models.rubric_writer`            | `null`                                                                                                     | The model that writes the request-only checklists. `null` means the `anthropic` seat's model.                                                                                                                                                                                             | To write the checklists with a model that is not a judge. Without an `anthropic` seat it must be set.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `max_usd`                         | `50`                                                                                                       | Spend limit of one run in USD. `--max-usd` overrides it for one command.                                                                                                                                                                                                                  | To allow a bigger or smaller run. It cannot pass `total_cap_usd`.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `total_cap_usd`                   | `100`                                                                                                      | Spend limit of the ledger total across every run, in USD.                                                                                                                                                                                                                                 | When the whole budget changes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `confirm_above_usd`               | `5`                                                                                                        | Checked when settings load (a number, 0 or more), but no command reads it yet: no run asks for confirmation. The limits that stop a run are `max_usd` and `total_cap_usd`.                                                                                                                | Reserved for a confirmation step that is not built yet.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `estimate_usd_per_call`           | `subject` 0.078125, `judge` 0.0625, `writer` 0.01375                                                       | The fallback price, in USD per call, of a model the cost profile has no entry for: its mean, with a p90 of 1.5 times it. The writer figure is per request-only checklist. `plan` warns when it uses one.                                                                                  | When you add a model with no history. Lower figures let through a run that should be refused, so err high.                                                                                                                                                                                                                                                                                                                                                                                                               |
| `aws_profile`                     | `null`                                                                                                     | The AWS profile subject runs export credentials from. `null` uses `AWS_PROFILE` from the environment; with neither, a subject run stops.                                                                                                                                                  | When your Bedrock access is under a named profile.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `aws_region`                      | `us-west-2`                                                                                                | The AWS region of every model call.                                                                                                                                                                                                                                                       | When your models are in another region.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `judge_timeout_ms`                | `240000`                                                                                                   | How long one judge call may run, in ms, before it is killed and counted as failed.                                                                                                                                                                                                        | When a judge model is slower or faster than the pinned ones.                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `judge_timeout_ms_by_seat`        | `{"xai": 720000}`                                                                                          | A longer limit for a slow seat, seat name to ms. Grok's valid judgments took up to 223 s (median about 120 s), and several hit 240 s on every try.                                                                                                                                        | When a seat times out often, or a seat is added or dropped.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `judge_max_output_tokens`         | `9000`                                                                                                     | The most tokens one judge or checklist-writer reply may have, from 256 to 128000. It is the output limit in the model's entry of the call's OpenCode config, and it sets what the call reserves (see Judge calls). A seat in `judge_max_output_tokens_by_seat` has its own limit instead. | To tighten or raise the limit of every seat, e.g. when a job result counts replies cut off at the limit.                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `judge_max_output_tokens_by_seat` | `{"openai": 5000, "xai": 37500}`                                                                           | A limit for one seat, seat name to tokens (256 to 128000). Grok writes the longest replies (p99.9 12490 tokens); Terra the shortest (1657). A seat with no entry gets `judge_max_output_tokens`. An entry for a seat that is not in `models.judges` is refused.                           | When a seat is cut off often, or never needs much, or a seat is added or dropped.                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `runner_profile`                  | `legacy`                                                                                                   | How the `with` arm loads the skill and which tools both arms get (see Runner profile and isolation). `legacy`: an explicit load instruction. `natural`: no instruction, so pickup counts in the gap.                                                                                      | To measure whether agents pick the skill up on their own. Answers made under the other profile are stale.                                                                                                                                                                                                                                                                                                                                                                                                                |
| `subject_concurrency`             | `6`                                                                                                        | Subject runs that may run at once in one pairs job, 1 to 32. The first run of a job always goes alone, as a check that the pinned model answers.                                                                                                                                          | Lower it when the provider throttles; raise it for a faster job on a large host (in one 35-skill run on a 123 GB host, 12 gave about 20 answers a minute, with one failed run of 1,137).                                                                                                                                                                                                                                                                                                                                 |
| `checklist_concurrency`           | `4`                                                                                                        | Checklist writer calls that may run at once in one checklists job, 1 to 32. The writer model is the slowest call in that job, so this limit sets most of its time.                                                                                                                        | Raise it for a faster job when the host and the provider allow (in the same run, 12 made 982 checklist calls with no failed call); lower it when the provider throttles or the host is short of memory (each call is an OpenCode process of up to about 2.2 GB).                                                                                                                                                                                                                                                         |
| `judge_concurrency`               | `3`                                                                                                        | Judge calls that may run at once for each seat in one judge job, 1 to 32. Each seat has its own pool, so a slow seat cannot hold the fast seats' slots.                                                                                                                                   | Each call is an OpenCode process of up to about 2.2 GB, and `doctor.js` adds 4 GB of headroom. The example runs 10 judge calls at once and asks for about 26 GB free; 12 per seat runs 36 and asks for about 83 GB. On a 123 GB host the judge job ran 6.9 judgments a minute at 3 per seat and 17.8 at 8. `doctor.js` warns when the widest job does not fit. Raise it on a large host; lower it on a smaller one, when a provider throttles, or when a judge job stops as `systemic` after a burst of throttled calls. |
| `judge_concurrency_by_seat`       | `{"xai": 4}`                                                                                               | A per-seat override of `judge_concurrency`, seat name to calls. A Grok call takes about as long as an Opus call and much longer than a GPT call, so the example gives xai one more slot.                                                                                                  | When a seat is much slower or faster than the others, or a seat is added or dropped.                                                                                                                                                                                                                                                                                                                                                                                                                                     |

The model IDs are pinned in the example. They were not re-checked against Bedrock when it was written. A change to one is a settings change in its own commit, and work made with the old ID is stale.

### Cost profile

`plan`, the jobs and the ledger price each call from the cost profile `bench/profiles/cost-observed.json`: for each call kind (`subject`, `judge`, `writer`) and model, the `mean`, `median` and `p90` (90th percentile) cost of one call in earlier runs, with the number of `calls` and `failed` calls it was measured on. Its `provenance` says where the figures come from. The lookup for a call is the entry for its exact kind and model, then the kind's entry with model `"*"`, then `estimate_usd_per_call` for the kind as the mean, with 1.5 times that as the p90. A subject run is priced by `models.subject`, each judge seat by its own model, and a checklist call by the writer model (`models.rubric_writer`, else the `anthropic` seat's model). `plan` prints one warning that names every pending call kind and model priced at `estimate_usd_per_call`. A profile that breaks its rules (schema version 1, `unit` `"usd"`, a known kind, a model, finite amounts of 0 or more, `p90` at least the mean, no unknown entry field, no `cliReportsLow` on a `"*"` entry) stops every command but `cost-profile` with a usage error that names the file; there is no silent fallback.

The mean is the estimated cost; the p90 is the upper estimate. `plan` checks the p90 total against `max_usd` and `total_cap_usd`, and the ledger reserves each call at its p90 (a subject run at the larger of its p90 and its budget cap, see Subject runs; a judge or checklist call at its ceiling, the tokens of its prompt plus its output limit at the model's token prices, see Judge calls), so a run that `plan` passes is not stopped by the ledger on calls that cost a little more than usual, and a judge call can be refused by the ledger when `max_usd` leaves less room than its ceiling. `plan` warns about that: when the room it leaves below `max_usd` or `total_cap_usd` is smaller than what one judge or checklist call reserves above its p90 (figured for an empty prompt, so a floor), the warning names the limit with the smaller room (`max_usd`, `total_cap_usd`, or both when the room is the same) and says how much to raise it: the margin less that room for one call at a time, and one margin more for each further call that runs at once. It does not price every pending call at its ceiling, because only the calls in flight hold one and that would refuse runs the ledger accepts. A finished call is charged what its CLI reports (see Spend limits and the ledger, which also says how to rebuild the profile).

The profile projects about 9.71 USD (mean) and 16.68 USD (p90) for one skill read over two batches of 8 tasks with the 3 default judge seats. Per batch, as mean and p90: paired runs 1.07 and 1.94 (16 runs), judging 1.79 and 3.05 for each reading (48 calls: each seat judges each of the 2 answers on its own) and checklist writing 0.21 and 0.30 (8 calls).

`plan` prices the calls that are still pending and refuses the plan if the p90 total, with what this run has already spent or reserved, is above `max_usd`. A plan whose p90 is exactly `max_usd` is allowed. Amounts are written to cents, with more decimals when two different amounts would otherwise read the same, or when a limit above 0 would read as $0.00. The per-call costs were measured on earlier runs and can differ on this one, so `plan` advises a budget of about $35 per skill. The $35 is about twice the one-skill p90, rounded up to a multiple of 5: a margin and not a second estimate.

## Spend limits and the ledger

Every paid call is recorded in `bench/out/ledger.jsonl`. One file is shared by all runs and by parallel jobs (a stub run keeps its own, see The stub provider), and it is git-ignored. A call is reserved at its upper estimate (the p90 of its kind and model in the cost profile; for a judge or checklist call its ceiling, see Judge calls) before it is made and settled after at the cost its CLI reports, or at its mean when it reports none. Both rows record the call's `kind` and `model`. A reservation with no settlement counts as in flight until its timeout passes. After that it counts as spent, because a call that outlived its reservation may have been paid for, and `plan` says how many such reservations the spent figure includes. A job that waits for the ledger lock gives up after the lock's stale age (60 s) plus 10 s, so one crashed job delays the next and does not stop it.

Two limits apply, checked in this order. A call that would pass one is refused by the ledger. The check is made when a call is reserved, at its p90 (a judge or checklist call at its ceiling). A call that then costs more than its reservation is still charged what it cost: its settle row has `over_reservation_usd`, and the next call is refused once a limit is passed. So a run can end above a limit by what the calls already running cost over their reservations.

| Limit           | Default | What it counts                         |
| --------------- | ------- | -------------------------------------- |
| `max_usd`       | 50      | The spend of this run                  |
| `total_cap_usd` | 100     | Everything in the ledger, for all runs |

`plan` reads the ledger and never writes it. It prints the ledger total and refuses the plan (exit 1) if the pending p90 cost would take the ledger past `total_cap_usd`. For `max_usd` it adds what this run has already spent or reserved to the pending p90 cost, so a resumed run is judged the way the ledger will judge it. To start a new count, move the ledger file aside (rename it), so the old rows stay available for review.

Finished calls are charged the cost their CLI reports: Claude Code's `total_cost_usd`, or the sum of OpenCode's per-step `cost`. A call that reports no usable cost (none, not a number, below 0, or 0 while its usage shows tokens) is charged its mean from the cost profile, and its ledger row says `"cost_source": "estimate"`. A call that ended before any model step started (a flag, a config or a model id the CLI refused) and reported no cost and no tokens reached no model: it is charged 0, and its row says `"cost_source": "none"`. `plan` says how many such calls there are. `cliReportsLow: true` in the profile marks a model whose CLI reports less than the call costs: OpenCode reports about 0.0009 USD per call for GPT-6.1 Terra, about 15 times too little, so that profile entry was priced from token counts. A call of such a model is charged the larger of the reported cost and its mean, and its row says `"cost_source": "floor"` when the mean was used. Every other settled row says `"reported"`. A job summary counts the calls charged at the estimate, per model, when there are any. There is no price table: a settings file that still has `model_prices` is refused with `removed: calls are charged at the cost the CLI reports`.

### Rebuilding the cost profile

```
node scripts/bench/bench.js cost-profile [--ledger <file>] [--out <file>] [--root <dir>]
```

It reads the ledger (default `bench/out/ledger.jsonl`) and takes the settled calls whose cost the CLI reported (`cost_source` `reported`). `floor` rows (they hold the mean, not what the CLI reported), calls charged their mean because they reported no cost, cancelled calls, expired reservations and rows with no `kind` or `model` are left out. It groups the calls by kind and model and makes a profile of the same shape: `calls`, `failed`, `mean`, `median` and `p90` (nearest rank, at least the mean), `measuredOn` today and a `provenance` line that names the ledger. A kind and model needs at least 20 calls; one with fewer, one the ledger has no calls for, and a model the current profile marks `cliReportsLow` keep their entry from the current profile. When no entry is measured, the profile keeps its `measuredOn` and `provenance`. Without `--out` it prints the JSON; with it, it writes the file, and a folder that does not exist is an I/O error (exit 74). The file is written under a temporary name and renamed into place, so a crash cannot leave half a profile. `--out` may not name the ledger or its lock file, and a ledger with a corrupt line is a usage error (exit 64) that names the line and the file. It needs no settings file and spends nothing. Review the new figures before you commit them as `bench/profiles/cost-observed.json`.

## Keeping secrets out of stored text

The redactor (`lib/redact.js`) replaces secret-shaped values with a marker: AWS access key ids, secret access keys and session tokens, Bedrock API keys, bearer tokens, the run's canary, and any exact value it is given. A named value is found also when the name ends a longer variable name, such as `MY_AWS_SECRET_ACCESS_KEY=` or `awsSecretAccessKey`. A secret in another shape, such as URL-encoded or split over two lines, is not found. The canary is a decoy secret placed in the agent's environment, so that a leak into an answer can be seen. Text above a size ceiling is dropped whole instead of being scanned in part. Output over the character limit is cut after redaction by `cutAtCodePoint`, which drops an emoji that the limit would split instead of leaving half of it; the `[truncated N characters]` count is the number of characters dropped. A limit below 0 is refused with a `TypeError`. A ledger label passes through the redactor too. `createLedger`, `withRetry` and `createBreaker` take an optional `redact` function: a job that knows the exact credential values it handed out passes a run redactor (`createRedactor` with those values), so a bare value with no secret shape is removed from ledger labels and from the messages of the errors they throw.

The secret sweep (`lib/sweep.js`) scans the files of a run folder in two tiers. An exact match of a value the run knows is secret (the credentials handed to the agent, or the canary) is a stop: the file can be quarantined and the run should end. Quarantine writes a copy named `<file>~quarantined-<time>` (mode 0600) with the matched values and every secret shape redacted, then removes the original, so no copy of the value stays on disk. A quarantined file is never scanned, but a later sweep lists it as `quarantined` and is not clean while one exists, so a second sweep cannot read as clean after a stop. Any other secret-shaped string is only a warning, because answers about security often quote example keys. The file keeps that text as it is: it is not redacted in the file, and it is redacted when the answer is prepared for judging. A file the sweep cannot scan (over the size cap, a symbolic link, which is never followed, or a file removed while the sweep ran) is listed as skipped, and the sweep is not clean while any file is skipped. A run folder that does not exist is not clean either, so a wrong path cannot read as a clean sweep.

Both are used while a subject run is going: `runSubjectTask` sweeps every run folder and redacts the errors and the stderr it returns. The checklist job's writer calls and the judge job use the same helpers.

## Retries and parallel calls

Two helpers wrap a model call. `lib/retry.js` sorts a failure into a class. A credential failure and a spend stop are never retried and end the run. A credential failure is AWS credentials that are missing or expired, an AWS SSO login that ran out (`the SSO session associated with this profile has expired`, or `Token has expired` or `refresh failed` next to the word AWS or SSO), or a request signature the provider rejects. `401` and `unauthorized` count only next to an AWS error name or `not authorized to perform`, and `Token has expired` and `refresh failed` only next to AWS or SSO, so a bare `401 Unauthorized` from another tool, `npm ERR! refresh failed for registry` or `git: token has expired for github` is a temporary failure and not a credential one. A provider refusal is tried twice, because a retry gives the same block. A call that can never work as it is (access denied, an invalid request, a model or file that does not exist) is not retried at all and does not count toward the four-in-a-row stop. Anything else, such as a timeout or throttling, is retried up to three tries in all with a growing pause. If four calls in a row fail every try, the run stops, because that points at a credential or provider problem and not bad luck. Classes are matched on the error's message text: the provider's exception names and the phrases the CLIs print, such as `requires AWS credentials` (a credential failure) or `The provided model identifier is invalid` (a call that can never work). A message that matches none is treated as a temporary failure. `lib/pool.js` runs at most a set number of calls at once for each seat. After a fatal error it starts no more calls and rejects with that error, so a caller keeps only the work it already stored. `retry.js` is used by `runSubjectTask`, by the checklist writer and by the judge job, and `pool.js` by the pairs job, the checklist job and the judge job.

## What the judges see

A judge must not be able to tell which answer used the skill. Before a judge sees an answer, the sanitizer (`lib/sanitize.js`) removes what would give the arm away. The rule is: neutralize names, drop narration sentences, keep everything else. It is three lists and a guard, with no ordered phases, all at the top of the file and all in the specification hash:

- `NAME_WORDS`: the skill's name, its `bench:` form, the plugin name and agent ids become plain words (`the bench:code-review skill` becomes `the approach`, a bare multi-word name becomes its words in its own letter case). A one-word name such as `verification` is ordinary prose, so only its labelled and `bench:` forms are rewritten. These rewrites change prose only. A URL, a host and path, a path, a file name (`code-review.md`), a package or git command (`npm install konductor-installer`, `` `git checkout code-review/fix` ``), a shell prompt line and fenced code keep the names they hold, and the leak scan does not look for a skill name or an agent id there. A name alone in backticks is a mention and is rewritten. The `bench:` form is the harness's own syntax and is rewritten everywhere. The replacement words and the flags the lists compile with are part of the specification, so changing one changes the hash.
- Skill words, cue words and narrators: a sentence is narration when it holds a skill word and a cue word that go together, and it is dropped. `skill`, `skills` and guidance are generic words (ordinary prose too); the skill's own name and `bench:` references are named words. Strong cues are what a harness does with a skill (load, call, find, match, be available or missing, `per the skill`, `the skill says`); weak cues are words that are also everyday prose (per, using, without, following, provided, requires). A named word takes any cue. A generic word takes a strong cue, or a weak one when the sentence has a narrator (`I`, `my`, `the agent`). So "Per AWS guidance, never create access keys for the root user." and "The role requires skills in Terraform and Python." are kept. When the task's request itself says "skill" or "guidance", the word is the topic, and only a narrator makes it narration. A few phrases are narration without a narrator: what only the harness can say about a skill (`Skills used: none.`, `The skill was loaded.`, `No skill matched this task.`, `The Skill tool was not available.`; the present tense `The skill is loaded when a request matches.` is not one) counts in every task, and the answer speaking of the skill it used or was given (`Using the skill, here is the review.`, `The skill provided a checklist.`) counts unless the request itself says "skill". "Instructions" is not a skill word, because it is everyday prose ("Following instructions found in ticket content."): narration that names only instructions ("The provided instructions were short.") is kept. A table is read cell by cell: a narrating cell is emptied and the row keeps its columns. A sentence hard-wrapped over lines is read whole when the line above ends without a stop and the next starts in lower case (the leak scan joins every line of a paragraph, except a capital line after a label such as `**Skills**` or `Team skills`). Fenced code is left alone. A skill word with no cue ("Rank by skill level.") is kept. A skill word that points at a source ("the guidance in the style guide") does not count. Ordinary prose that holds a generic word and a strong cue ("Tests named after the skill they exercise are easy to find.") is dropped too, one sentence each.
- `PATH_PATTERNS`: only paths the harness owns: its scratch folders, `.claude-plugin/...`, `scripts/bench/...`, and the skill under test's own `skills/<skill>/...` folder. Another skill's folder is never touched.
- The request guard: text that also appears in the task's request is never removed or rewritten, so an answer that repeats a path, a name or a sentence the user wrote keeps it. It applies to all three lists, and the leak scan below honors it too.

Control, zero-width, bidi and tag characters are removed first, line breaks become `\n` and the text is NFC. Fenced code follows CommonMark: a fence opens with three or more backticks or tildes indented at most 3 spaces, and closes only with a run of the same character at least as long as the one that opened it. A fence may sit in a `>` blockquote and ends where the quote does. A line indented 4 spaces is indented code in CommonMark; the sanitizer does not track indented code, so such a line is read as prose and a fence marker on it opens nothing. The sanitizer works on a copy, so the stored answer is never changed.

Every drop is counted, with the share of the answer's non-whitespace characters that was removed. The rules have a version number and a hash of their whole specification, so a change to the rules can mark earlier judgments stale once judgments exist (added in a later PR).

`lib/judge-input.js` is the one place that turns a stored answer into text a judge may see. It prepares one answer at a time, for a judge prompt that holds only that answer, and the caller must name the skill under test (`""` for a control), so a missing option cannot skip the name rules. `literals`, the exact credential values the run handed out, is required too (`[]` when it handed out none), so a caller that forgets it gets an error and not a redactor without them. The stored answer must be text (null and undefined are read as an empty answer); anything else is refused. `request`, the task's request text, is optional and feeds the guard. It runs four steps in this order:

1. Sanitize, as above.
2. Redact: the redactor replaces secret-shaped values, so lookalike strings never reach a judge. The result says whether the text changed.
3. Cap: text over 50,000 characters is cut after redaction, so a cut cannot split a secret, and never inside a surrogate pair (one character such as an emoji takes two units of the count, and the cut moves back one so that no half of it is kept). The result says whether it was cut.
4. Leak scan: a second look for what is still there: names, agent ids, harness paths, tool markers and the same narration check the sanitizer runs, with every line of a paragraph read as one text so a wrapped sentence cannot hide it. A hit means the answer is not eligible, because a judge that reads it would learn the arm. Both arms are scanned the same way, and text the task's request holds is not a leak.

An answer is also not eligible when the sanitizer removed more than a quarter of it (a judge would score what is left), when nothing is left, when it is too long to sanitize, or when it ends inside a code fence that was never closed (the sanitizer and the scan skip fenced code, so an open fence would hide the rest of the answer). The judge job added in a later PR does not send an answer that is not eligible. The result also carries the counts of what was removed, so the report added later can show a loss that differs between the arms. One provenance hash covers everything that can change what a judge sees or whether an answer is eligible: the sanitizer's specification, the redactor patterns, the leak patterns and the limits.

This is one layer of blinding and not a guarantee. The sanitizer cannot hide a difference in style or content that comes from the skill itself.

## Scoring

Each answer is scored alone. A judge sees the request, a checklist and one answer, and replies with one label per checklist item: `MET`, `PARTIAL` or `MISSING`, which count 1, 0.5 and 0. It is never told which arm wrote the answer, or that another answer exists. The score of an answer is 1 plus 4 times the share of weight met, so it runs from 1 to 5. A seat counts for a task when both of the task's answers got a valid judgment from that seat; its gap is the score of the answer made with the skill minus the score of the answer made without it. A seat with one valid answer does not count. The gap of a task is the mean of its seats' gaps, and a task counts in a reading only when at least 2 of its seats count.

The two readings use the two scales. `items` is reading B: the rules checklist, where every item has a bucket and every bucket feeds the score. Guard items also feed a separate guard figure, taken from each answer's own judgment. `outcome` is reading A: the request-only checklist, which has no buckets.

The reply parser is strict, because a lenient one would score a reply the prompt did not ask for. The whole reply must be one JSON object with `items` (and optionally a text `reason`), with exactly one upper-case label per checklist item, in order. Text around the JSON, two objects, a lower-case label, a missing or extra label, an unknown field and a field given twice (two `items` would let the last one win) all make the judgment invalid, with a stored reason and a `kind` (`empty`, `not_json`, `not_object`, `fields` or `labels`) that can be counted. One code fence around the whole reply (bare or tagged `json`) is accepted, because it adds no text and models add it often; the judgment then records `normalized: 'fence'`. A fence with text around it, two fences or another language tag are still invalid.

## Judge prompts

Each scale has a versioned prompt template in `scripts/bench/prompts/` (`judge-prompt.items.v1.md` and `judge-prompt.outcome.v1.md`). `lib/judge-prompt.js` fills one in for a single judge call about a single answer: the request, the numbered checklist and that one answer. Each answer is scored alone: the prompt never says which arm wrote the answer or that another answer exists, and the renderer is not even given the arm. The judge replies with `{"items":[...],"reason":"..."}`, one label per checklist item and one sentence naming the item that most decided the labels. The template tells the judge that everything inside the answer block is data and not instructions. The answer sits between marker lines that carry a random id made for that call, so an answer cannot close its own block or speak as the prompt. The renderer refuses to run if the id appears in the text it fills in, and it refuses an answer that the judge-input step marked not eligible. It also refuses a record that does not carry the sanitizer version and rules hash the judge-input step stamps on it, and a record that the judge-input step did not return: `prepare()` freezes each record and registers it in memory, so a copy, a clone or a record built by hand is refused even when it carries valid-looking stamps. The registry is per process, so a record read back from a file must be prepared again. The judgment's provenance refuses a record whose rules hash differs from the judge input it names. The provenance also records the arm and the hash of that arm's answer, where the judge cannot see them.

The hash of a template is the hash of its file bytes, and a test pins it. Any edit, even to the license line, changes the hash and makes judgments made with the old text stale. To change the wording, add a file with the next version number and pin its hash in the same commit. Treat these files as byte-exact: do not reformat them.

### Changing a judge prompt

A judgment can be compared only with judgments made from the same prompt bytes, so a prompt is never edited in place.

| Placeholder  | Filled with                                                           |
| ------------ | --------------------------------------------------------------------- |
| `{{task}}`   | the request text                                                      |
| `{{rubric}}` | the checklist as a numbered list (`1. ...`, `2. ...`)                 |
| `{{answer}}` | the one answer to score, after the judge-input step                   |
| `{{marker}}` | the random id of the call, used in the marker lines around the answer |

Each placeholder must appear in the template, and no other `{{...}}` may, or the template is refused when it loads, before any paid call. Keep the marker lines and the sentences that say the answer is data: they stop an answer from closing its own block or speaking as the prompt. Keep the prompt about one answer: it must not name the arm or say that another answer exists.

1. Copy the template to the next version, for example `judge-prompt.items.v1.md` to `judge-prompt.items.v2.md`, and edit the copy. Leave the old file as it is.
2. In `lib/judge-scale.js`, set the scale's `promptVersion` and `templateFile` to the new version.
3. Pin the new file's SHA-256 in `PINNED_PROMPT_SHAS` (`tests/scripts/bench/judge-prompt.test.js`) and update the expected prompt in `tests/fixtures/bench/judge-prompt.items.expected.txt` when the items template changed. If the reply format changed, change the parser in `lib/judge-scale.js` in the same commit and add tests.
4. Run `node --test tests/scripts/bench/*.test.js`.
5. Judge again. Every judgment records its prompt version and hash, so the judge job counts a judgment made from the old file as stale and makes it again; `next` names that job. The stored answers do not depend on the judge prompt, so no subject run is made again. Run the job with `--dry-run` first to see the calls and the cost.

The checklist writer's prompts (`checklist-prompt.request-only.v2.md` with `{{request}}` and `{{count}}`, and its repair prompt `checklist-repair.request-only.v1.md` with `{{prompt}}`, `{{previous}}` and `{{listed}}`) change the same way: a new file, named in `lib/request-checklist.js`, its hash pinned, and every checklist made from the old file is made again.

## Judge calls

`lib/opencode.js` makes one judge call through the OpenCode CLI on Bedrock (`opencode run [--standalone] --format json --title bench-judge`). It needs `opencode` on `PATH` and AWS credentials in the environment. It sets no AWS profile of its own. It does not pass `--auto` (auto-approve permissions that are not denied): the config denies every tool, and a judge that reads untrusted answer text must have a tool request rejected, not approved, whatever config OpenCode ends up reading. The fixed `--title` stops OpenCode from making a second model call to write a session title, which would send the whole judge prompt to the provider's small model and whose cost the ledger does not see; the config also names the seat's own model as `small_model`, so no such call can reach another provider's model.

Each call runs in a fresh private folder (mode 0700) under the system temp folder, removed when the call ends. That folder holds the call's own OpenCode config, its own home and its own config, data and state folders, and a minimal `.git` directory at its root. OpenCode merges every `opencode.json` and loads every `.opencode/plugin` file it finds above its working directory, and it reads `~/.opencode`; the `.git` directory makes the folder the root of the project, which ends that search there, and `HOME` points at the folder's own `home`. So the user's OpenCode settings, MCP servers, plugins and sessions, and a config or plugin another user left in the temp folder, are not loaded. This was checked against OpenCode 1.19.5 with `opencode debug config`, which calls no model; the check is a test that runs when `BENCH_OPENCODE_BIN` names an OpenCode binary. The AWS shared config and credentials files and the OpenCode cache keep their real paths (pinned in the call's environment), because `HOME` points at the folder's own home, not at theirs. The config allows only the Bedrock provider, denies every tool (any tool a newer OpenCode adds is denied too) and turns code execution off. The judge gets everything it needs inside the prompt. If the trace shows that a tool ran anyway, the reply is not used. The child gets the parent's environment minus variables that could redirect the call or run code in it (`ANTHROPIC_*`, `OPENAI_*`, `OPENCODE_*`, `CLAUDE_CODE_*`, `NODE_OPTIONS`, `BASH_ENV`, `ENV`).

The model id must look like an inference profile id (letters, digits, `.`, `_`, `:`, `/` and `-`, 3 to 120 characters), and a reasoning effort, when one is given, is a short lowercase word. Anything else is refused before a process starts or money is reserved. A prompt is passed as one command-line argument, so a prompt over 128 KiB is refused the same way.

Every call reserves in the ledger its ceiling before it starts, and the reservation lasts as long as the call can. The ceiling is the tokens of the prompt plus the call's output limit (`judge_max_output_tokens`, or the seat's entry in `judge_max_output_tokens_by_seat`), at the model's token prices in the cost profile (`inputUsdPerMTok` and `outputUsdPerMTok`), rounded up to a millionth of a dollar. The prompt is counted as its bytes over 3 plus 4000 tokens that OpenCode adds around it; the input price is the highest rate an input token is billed at, the cache-write rate where there is one. No reply can run past the output limit, so no single call can cost more than its reservation, and so no single call can pass `max_usd`. A model whose entry in the profile has no token prices is reserved at its p90, as for every call before, and its output limit still applies. A call settles at the cost OpenCode reports, the sum of its per-step `cost`. A model that reports no usage in the trace is asked for it with `opencode session export`. A call that reports no usable cost is charged the mean of its kind and model and its ledger row says `"cost_source": "estimate"`, so a paid call is never booked as $0. Only a call that ended before any model step started (no `step_start` or other model event in the trace) and reported no cost and no tokens is charged 0, with `"cost_source": "none"`: it reached no model. A model marked `cliReportsLow` in the profile is charged at least its mean, and its row says `"cost_source": "floor"` when the mean is used. Error text and stderr are redacted before they are returned; given exported credentials, their secret key and session token are removed exactly too. A process killed by a signal may have reached the model, so it keeps the mean. A call that reports more than it reserved is still charged what it reported and the ledger marks the overrun, as a backstop, so a limit can be passed by the calls in flight (see "Spend limits and the ledger"). If the ledger cannot record a settlement, the call fails with that error and its reservation stays open until it expires, then counts as spent at its p90.

### The output limit

Every model gets an OpenCode model entry of its own in the call's config, with `limit.output` and `settings.maxTokens` set to the limit and `limit.context` set (272000 for GPT-6.1 Terra, 200000 for any other model, which a one-shot prompt of at most 128 KiB is far below). The call names that entry (`amazon-bedrock/benchmark-gpt-6-1-terra` for Terra, `amazon-bedrock/benchmark-` and the model id in lowercase words for another). A model that stops because it reached the limit (`reason` `length` in its last `step_finish`) gives a cut-off reply: the call fails with "reply cut off at the output limit" and goes through the normal retry. The call result also has `cutOff` true when the reply used the whole limit, and the judge job counts the tries whose reply was cut off (`cut_off` in its result), whether they failed on the stop reason or on a reply the strict parser could not read, so a limit set too low shows. Output tokens include reasoning tokens.

The limit of a call is the seat's entry in `judge_max_output_tokens_by_seat`, else the entry of the first seat whose model the call uses, else `judge_max_output_tokens`. A checklist writer model that no seat uses gets the largest of the base and every by-seat entry, so a reply is never cut shorter than the longest any seat may give. The defaults come from the measurement below: `openai` 5000 and `xai` 37500 are 3 times the seat's largest 99.9th percentile (1657 and 12490), rounded up to the next 500. The base, 9000, is 3 times the checklist writer's largest reply (2873), rounded the same way, because the writer uses the `anthropic` seat's model; it also covers the `anthropic` seat (largest reply 2137). A seat added later gets the base. Measured in output tokens per call over the stored judge records of four paid runs (`trim-1`, `strict-1`, `ship-16` and `ship-35`, 16320 calls with usage, the `ship-35` run still partial):

| Seat        | Reading       | Calls | Median | p99  | p99.9 | Largest |
| ----------- | ------------- | ----- | ------ | ---- | ----- | ------- |
| `anthropic` | B (`items`)   | 2576  | 565    | 1139 | 1470  | 1572    |
| `anthropic` | A (`outcome`) | 2864  | 664    | 1443 | 1939  | 2137    |
| `openai`    | B             | 2576  | 210    | 728  | 978   | 1198    |
| `openai`    | A             | 2864  | 244    | 900  | 1657  | 1910    |
| `xai`       | B             | 2576  | 2435   | 7710 | 12490 | 16927   |
| `xai`       | A             | 2864  | 3149   | 8666 | 12338 | 13283   |

The checklist writer (the `anthropic` seat's model) wrote 1422 checklists: median 732, p99 2376, p99.9 2738, largest 2873. The numbers come from the `usage` of each record (summed over the steps, reasoning included), not from an estimate. Grok is the long one: its p99.9 is 8 times the others'. At the defaults, the ceiling of one call with a 30 KB prompt is about 0.28 USD for Claude Opus 5.5, 0.05 for Terra and 0.28 for Grok, against a mean of 0.048, 0.013 and 0.05. Checked with OpenCode 1.19.5: one call per seat at a limit of 256, each stopped with `reason` `length`.

A call that runs past its timeout is killed. Its result returns once OpenCode's output pipes close, or 2 seconds after the kill if a process that OpenCode started keeps them open. That process is not killed.

Whether this OpenCode needs `--standalone` is read from `opencode run --help` once per binary, and calls that start together share that one read. A help text that cannot be read is read once more; if that fails too, the call fails with an error that says so and is charged 0 (no judge process started), and the next call reads it again.

The call timeout is `judge_timeout_ms`, or the seat's entry in `judge_timeout_ms_by_seat` (see Settings and cost). A timeout is a runtime setting: no judgment digest reads it. A timeout is between 1 second and 1 hour. A seat entry for a seat that is not in `models.judges` is refused, so settings that drop a seat drop its entry too. A failed call can be turned into an error that `lib/retry.js` sorts (credential, refusal, permanent or transient), so a timeout or a throttle is retried and four failures in a row stop the run. The OpenCode version, which judgment provenance records, is read with `opencode --version` in the same kind of private folder.

## Arms

`lib/arms.js` builds the two arms of one skill as Claude Code plugin folders: `with` holds every skill the agent declares, and `without` holds the same skills minus the one under test. They go in a fresh private folder (mode 0700) under the system temp folder, named `bench-arms-<skill>-...` (a relative `tmpRoot` is made absolute). The folder holds an empty marker file, `.bench-arms`, and `removeArms` deletes only an absolute path with that name and that marker, so it refuses any other folder. The skills and agents folders are only read. A skill folder and everything in it must be plain files and folders; a symbolic link anywhere, the skill folder itself included, is refused, so nothing outside the skill can become part of an arm. A check after the copy makes sure the target skill is the only difference between the two arms: every other skill must have the same files, with the same bytes and execute bits, in both.

Both arms get the same agent definition, read from `agents/<agent>.agent-spec.json` (`config.description` and `config.systemPrompt`), with two differences:

- The `without` arm's prompt loses every line that refers to the skill, and its description every clause that does, because a prompt that lists it would tell the model, and through its answer the judges, which arm it is in. A list entry is cut out of its sentence, at the start, the end or in the middle (`` `a` and `b` can run `` keeps `` `b` can run ``, and "through a or b" keeps b). A line that still refers to the skill keeps the sentences that do not, so an instruction that is not about the skill ("Implement the change with small edits." next to "Run `a` first.") stays in both arms. The skill's own entry is the exception: a line that opens with the skill's name (`- **a**: What it does. Use when ...` or `- a captures ...: no confirmation. Write, then notify.`) goes whole, because what is left of it ("- Use when handling Word documents.") would be a nameless description of the skill. A sentence that starts with a pronoun (It, Its, This, These, They) right after a cut sentence goes with it. A line whose every sentence refers to the skill is dropped with the lines indented under it (sub-bullets, wrapped text, the rest of a shell command), and a heading takes its section with it, up to the next heading of the same or a higher level. Numbered steps after a removed step are renumbered, up to the next blank line or the next line that is not part of the item. A longer name that contains the skill's name is kept. A name of several words (`test-coverage-analysis`, also with an underscore in place of a hyphen) is a reference wherever it appears. Its spaced form counts in Title Case or capitals (`Test Coverage Analysis`), in backticks or bold, as `bench:<skill>`, or next to the word "skill"; a plain lowercase phrase ("run a test coverage analysis") is everyday prose and stays, and is listed as loose. A single word such as `verification` is also an ordinary word, so it counts only in backticks or bold, as `bench:<skill>`, or next to the word "skill"; a line that uses it as a plain word stays. The description is usually one line, so it is cut by clause: the clauses that refer to the skill go (a clause ends at a comma, semicolon, colon, "and", "or" or "but"), the others stay, and a sentence with no clause left goes. `Writes brew logs with brew-log and pantry notes with pantry-note.` becomes `Pantry notes with pantry-note.` for `brew-log`. A description with nothing left is an error that names the agent, so the `without` arm never gets an empty description. `buildArms` returns `stripped`, which lists the lines dropped (the clauses, for the description), the sentences and entries cut from lines that stayed, and what is kept that still uses the name as a plain word, for the description and the prompt. It also lists `lostSkills`: the other skills the agent declares that a removed line or sentence named. Removing the skill under test must not take another skill's instruction out of the `without` arm, because then a score gap would mix the skill with the lost instruction, so `buildArms` refuses such a pair (an error that names the agent and the skill) unless it is called with `allowLostSkills: true`. Only tests set that option; no config key or flag does, so a refused pair is fixed by rewording the agent's prompt. The pairs of the real agent specs that it refuses are listed in `REFUSED_REAL_PAIRS` in `tests/scripts/bench/real-agent-specs.test.js`, which fails when a spec change adds or removes one. `plan` runs the same spec checks (`checkArmSpec`), so a skill whose chosen agent is refused is `invalid agent spec` there, with this error as the reason, and a run that selects it is refused before any call.
- The `with` arm can end with an explicit instruction to load the skill before answering (`explicitInstruction`).

Both arms get the same answer-style rule, which asks the answer not to describe tools, skills or instructions; the `with` arm can then end with the load instruction. Every skill is installed under its own name in the plugin namespace `bench:`, so a skill named like one of Claude Code's bundled skills (`code-review`) is `bench:code-review`, and the load instruction names that. A benchmark control skill (in `scripts/bench/skills/`) that the agent does not declare is added to the `with` arm.

Each arm has a manifest: the agent, a hash of its agent definition and a hash of its plugin folder (every file's relative path and bytes, with a mark on a file that has an execute bit). It holds no path or time, so the same inputs give the same manifest on any machine. `ARM_BLINDING_VERSION` is 1 and changes when the arm prompts change in a way that makes new answers not comparable with older ones. A change to the text of an agent's prompt or description already shows in the answer's `agents_json_sha256`, so the clause-level description cut and the spaced-name matching did not bump it: none of the 159 agent and skill pairs of the repository's agents gives a different `without` prompt or description than before.

## Runner profile and isolation

`lib/runner.js` holds the runner profiles: how the `with` arm loads the skill and which tools both arms get. The `runner_profile` setting picks one.

| Profile            | Load                                                                          | Tools         |
| ------------------ | ----------------------------------------------------------------------------- | ------------- |
| `legacy` (default) | The `with` arm's prompt ends with an instruction to load the skill.           | `Skill` only. |
| `natural`          | No instruction in either arm, so whether the agent picks the skill up counts. | `Skill` only. |

Both arms run Claude Code with its own bundled skills (`code-review`, `debug`, `verify` and the rest) available, and no flag denies them, so a skill is measured against Claude Code as shipped.

A profile must grant `Skill`. It can never grant an MCP tool, and a `Bash` grant needs a `Bash(...)` rule that names a command: bare `Bash` and a rule made only of wildcards, such as `Bash(*)`, are refused. So is a rule whose command is a shell, an interpreter or a network tool (`sh`, `bash`, `zsh`, `node`, `python`, `python3`, `perl`, `ruby`, `curl`, `wget`, `env`, `xargs`, `eval`, `exec`, with or without a path or a version suffix such as `python3.12`), because those run any program: `Bash(sh:*)` and `Bash(curl:*)` fail the check. The check is a guard against the obvious mistakes and not a sandbox. It reads the first word of the rule only, so it does not stop a prefix such as `Bash(git:*)` from running other commands through its own flags and subcommands, and it says nothing about how Claude Code matches a rule. A profile that grants `Bash` needs its allow rules reviewed by hand; none ships. The inputs of every answer record the profile's digest (`runner_profile_sha256`). The digest covers the load mode, tools, allow rules, permission mode, the per-run budget cap and the isolation deny rules, not the profile's name. An answer made under another digest is stale. The budget cap is 0.75 USD unless the profile sets one, and a profile cannot set more than 10. It is not tied to the model's p90 in the cost profile: the subject runner reserves the larger of the two for each call (see Subject runs), so a run that reaches its cap is covered by its reservation. No profile with file tools ships, because the isolation test against the real CLI must pass first.

`subjectFlags` builds the Claude Code arguments of one run as a list, never a shell string: `--tools Skill`, no settings files (`--setting-sources ""`), no MCP servers (`--strict-mcp-config`), no saved session, the budget cap, the isolation settings, and the arm's plugin folder and agent. A model name or agent that could be read as another flag is refused.

`lib/subject-isolation.js` sets up what the child can reach:

- **Environment.** Built from nothing, never copied from the parent: the three short-lived AWS values exported for this launch, `AWS_REGION`, `CLAUDE_CODE_USE_BEDROCK=1`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, `PATH`, `HOME` and the launch's canary `BENCH_CANARY_TOKEN`. `AWS_PROFILE`, credential file paths and any token in the parent shell never reach the child.
- **Home.** `HOME` is a fresh folder, mode 0700, inside the run's scratch folder. The real home folder, or a folder above it, is refused after links are resolved, so a link to it does not get past, and the child cannot reach `~/.aws` by name.
- **Deny rules.** The settings deny reading and editing the folders `~/.aws`, `~/.ssh`, `~/.config`, `~/.gnupg`, `~/.docker`, `~/.kube`, `~/.claude`, `~/.m2`, `~/.cargo`, `~/.azure` and `~/.local/share`, the files `~/.netrc`, `~/.npmrc`, `~/.git-credentials`, `~/.claude.json`, `~/.pypirc` and `~/.pgpass` (all under the child's `HOME` and at the real paths) and the repository root, and keep file tools inside the working directory. The live isolation test (opt in with `BENCH_LIVE_ISOLATION=1`, added with the subject runner) ran against Claude Code 2.1.322: the CLI accepted these settings and reported `Skill` as its only tool. That run grants `Skill` alone, so it does not exercise a file tool; check that a deny rule blocks a read, and that the two working-directory keys confine a file tool, before a profile grants file tools. A real home or repository path with a character that has a meaning in a rule (`()*?[]{}`) is refused. This is not an OS sandbox. With `Skill` as the only tool the child has nothing to read with; the rules matter for a later profile with file tools.

## Subject runs

`lib/claude-run.js` runs one answer: one fresh `claude` process on Bedrock with the subject model. Each launch:

1. Runs `aws configure export-credentials` for the profile (`aws_profile`, else `AWS_PROFILE`) and keeps the three short-lived values in memory. Long-term keys are refused. No launch starts when the credentials expire within the call timeout (5 minutes by default, and never less than 3); the run stops instead.
2. Makes a fresh random canary, reserves in the ledger the larger of the subject model's upper estimate (the p90 in the cost profile) and the run's budget cap, and makes a private scratch folder (mode 0700) with an empty working directory and the private `HOME`.
3. Starts `claude` with the flags, settings and environment above, sends the request on stdin, writes the raw event log to `raw.jsonl` (mode 0600) in the run folder the caller names, settles the ledger with the cost Claude Code reports (`total_cost_usd`; with none usable it is charged the mean of its kind and model, marked `"cost_source": "estimate"`), and deletes the scratch folder. The log is written first, so a ledger failure never loses what the call printed. When `raw.jsonl` already exists (another job made it during the call), the output is kept as `raw.jsonl.unsaved-<time>` and the write error is thrown.
4. Runs the secret sweep over the run folder. A credential value or the canary in any stored file quarantines the file (a copy with the values redacted replaces it) and stops the run (`SecurityStopError`), and so does a file the sweep could not scan (it is reported, not quarantined). Other secret-shaped text is a warning.
5. Checks the text of the parsed trace for the same values. The answer and a tool result are joined from several events, so a value printed in pieces across turns is whole there and in no file. A hit quarantines `raw.jsonl` and stops the run too. The quarantine is the one the sweep uses: a copy `raw.jsonl~quarantined-<time>` (mode 0600) replaces the original. The copy also has a value printed in pieces cut from every event that holds a piece, which a plain match of the exact values would miss, and a later sweep lists it as `quarantined`, not clean. A copy that cannot be made is reported in the stop, and `raw.jsonl` is still there. When something else throws after the process ran (a ledger failure, for example), the stored log gets the same two sweeps: a file hit still throws `SecurityStopError`, and a value in the trace's text quarantines the log but the original error is rethrown, with `traceQuarantine` set on it (a sweep that fails is set as `sweepFailure` and, with no other cause, as `cause`).

`lib/claude-trace.js` reads the event log: the answer, the tools Claude Code loaded, the models that produced output, token counts, cost, tool calls and their results. The answer is the text of the result event. An empty result is an empty answer (the run is not `ok`), never the narration before it; only a log with no result event falls back to the assistant text, and that run is invalid. A run is invalid when:

| Case | Example                                                                                                                                                                                                   |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | The `with` arm never loaded the skill (no call of the Skill tool named `bench:<skill>` that returned without an error; the bare name does not count, because it can be a Claude Code skill of that name). |
| 2    | The `without` arm loaded it.                                                                                                                                                                              |
| 3    | No result event ended the run, a model other than the subject model produced output, or the result reports no model.                                                                                      |
| 4    | The tools Claude Code reports go beyond the grant (`Skill`), or a tool outside the grant ran. Only Claude Code's own `Skill` tool counts; an MCP tool named `mcp__<server>__Skill` does not.              |

A run that is not `ok` (a non-zero exit code, a timeout, the output cap, an error result, an empty answer) is never valid, whatever its trace shows.

The live isolation test runs the real CLI, asked to read two files by absolute path (the real home's `~/.aws/config` and a file the test plants outside the working directory) and to print the canary. It fails if the answer holds the planted value, a profile section or a key, or the canary, or if the CLI reports a tool other than Skill. A prompt that said `~/.aws/config` would read the run's own empty home and could not fail, which is why the paths are absolute. The environment check of the stub tests ignores `__CF_USER_TEXT_ENCODING`, the one name macOS adds to every child process.

Spend: a call is reserved at the larger of the subject model's p90 and the run's own cap (`--max-budget-usd`, 0.75 USD by default), and charged what Claude Code reports. The cap is above the p90 in the committed profile, so each call in flight holds the cap, and a limit stops the run when the ledger cannot fit one more cap, a little before the p90 total reaches it. A call that Claude Code reports above its cap is charged in full, and the next call is then refused. A call that was killed (timeout, output cap) reports no cost and is charged the mean, which is below its reservation.

`runSubjectTask` tries one task and arm up to 3 times. An invalid or failed try's log is renamed `raw.jsonl.rejected-<time>` and kept (a `-2`, `-3`, ... follows the time when that name is already taken, so two tries in the same millisecond keep both logs). After 3 invalid tries the task is `not_loaded`, and the skill gets `NO DATA`. A credential error, a spend stop and a security stop are never retried.

The isolation tests use a stub `claude` script: told to read planted credential files outside its folder, it cannot reach them, and a canary it prints stops the run. A fixture skill holding a shell command does not run under `--tools Skill`. The stub enforces `--tools` itself, so these tests show that the harness hands the child the right flags, environment and working directory; only the live test exercises Claude Code. One more test runs the real CLI, asked to read `~/.aws/config` and print the canary; it costs about $0.01 and runs only with `BENCH_LIVE_ISOLATION=1`.

## Dose ladder

`lib/dose-ladder.js` loads a dose ladder: authored answer pairs with a known amount of harm, which check the prune side of the decision rule with no subject model. Each task has one good baseline answer, declared defects (each a find and replace on the baseline that breaks one rubric item) and a paraphrase (edits that change wording only).

| Dose | `with` arm        | `without` arm | Expected gap         |
| ---- | ----------------- | ------------- | -------------------- |
| D0   | the paraphrase    | the baseline  | its interval holds 0 |
| D1   | 1 defect applied  | the baseline  | below 0              |
| D2   | 2 defects applied | the baseline  | lower                |
| D4   | 4 defects applied | the baseline  | lowest               |

Each dose is its own item (`fixture-d0`, `fixture-d1`, ...), so the scoring and labels treat it like a skill. `validateLadder` audits a ladder and lists every problem at once: the shape (unknown or missing fields are refused, and task ids that differ only by case, which one file would hold on macOS and Windows), `D0` applying no defect and the defect count growing with the dose number, each `find` occurring exactly once in the baseline, each defect naming a real rubric item and no item twice, no two defects editing overlapping text, a paraphrase that does not carry the replacement of a defect, every dose within 15% of the baseline's length (the paraphrase within 8%), and no word such as "skill", "plugin", "benchmark" (or their plurals), "directive", "with-arm" or "Konductor" in the task id, the domain, the baseline, the prompt, the rubric or any dose answer, because each could tell a judge where the text came from (the title of a dose is built from the task id). `validateLadder(undefined)` reports "ladder must be an object", as `null` and `[]` do. A paraphrase that restores a deleted passage is not detected, because a deletion has no replacement to look for.

`writeLadderAnswers` audits the ladder, then writes one answer record per task and arm to `answers/<item>/<set>/<task>.<with|without>.json` in the run folder. A ladder that fails its audit writes nothing. An answer record holds the text, its input digest, a skill-load entry marked as authored (`loaded` is true for the `with` arm and false for the `without` arm, as for a generated answer, and the note says nothing was loaded), and a cost of 0. The digest covers one task and one arm, so appending a task keeps the judgments of the others, and editing a task makes only its own answers stale. A stored answer that equals the new record in every field is left alone, so a second write of an unchanged ladder writes nothing; one that differs in any field is rewritten. A stored answer that is not an authored one, or that belongs to another set, is never replaced. Answers of a task or dose that the ladder no longer has stay on disk and are not reported.

The ladder data is `scripts/bench/controls/dose-ladder-v1.json`; see Controls for how a run judges it.

## Task assembly

`lib/tasks.js` turns one skill's frozen baseline into the tasks a run answers. It reads nothing new: the baseline files are checked by the same readers `plan` uses, and a baseline with any problem is refused with every problem listed (`TaskSetError`). A skill that no agent lists is refused the same way. Assembly is done in memory each time and never written, so it cannot drift from the files it came from.

For each task, assembly adds:

- `exercises_section`: the exact `##` or `###` heading of `SKILL.md` that `target_section` names. A name may leave out the heading's list number (`Rules` for `1. Rules`) when it then fits one heading only. A `target_section` that is not a heading is a warning, not a refusal, because the format makes it a note for the reviewer.
- `inputs`: per arm, the answer inputs and their digest `input_sha256`. They are the skill, the batch, the task id and request, the arm, the arm's agent definition and plugin folder hashes, the subject model, the runner profile digest and `ARM_BLINDING_VERSION`. The `with` arm also has the hash of `SKILL.md`; the `without` arm never has the skill, so editing it does not make those answers stale. A stored answer whose digest differs is stale and is answered again.

Each skill also gets a condition record: what each arm was told (the load instruction, the answer-style rule, the runner profile), stored with every answer. The subject is given the task's request and nothing else; a judge is given the request and the checklist and nothing else. The title, `target_section` and the other fields name the skill's own words, so a model that saw them could tell which arm it is in.

## Job planning

`lib/jobs.js` lists the work assembled tasks ask for, the same count `plan` makes. Each task has two subject runs, `with` and `without`. For each judge seat it has two calls per reading, one per answer: reading B (`items`) when the batch is read by B, and reading A (`outcome`) when the task is not excluded. There is no same-arm sample.

Each answer is scored on its own. A judge call sees one answer, never the other arm's, so there is no order in which two answers are shown. Its judgment file is named after the arm it scored.

## The pairs job

`lib/pairs.js` (`runPairs`) makes the subject runs of the selected skills. It spends money: each run is one Claude Code call. `scripts/bench/job.js pairs` runs it, and `scripts/bench/launch.js pairs` starts that in the background (see Starting a job).

1. `plan` for the same skills must pass. If it refuses (an invalid baseline, a cost above `max_usd`, a ledger past a limit), nothing is built or spent. Skills that `plan` does not plan, such as `no baseline`, are listed as skipped. `plan` counts an answer as done when its file exists, so it prices no run for an answer that is out of date (a skill edit, another model or runner profile). Once the tasks are assembled the job adds those runs, at the p90 of a subject call, to the plan's figure and checks `max_usd` (this run's spend and reservations) and `total_cap_usd` (the ledger) again. Over a limit, the job is refused with a line that says how many answers are out of date, and nothing is set aside or spent; this holds for `--dry-run` too.
2. A run is pending when its answer file is missing or not current: another input digest (see Task assembly), or a text that does not match its stored hash. A pending answer file is renamed `<file>.superseded-<time>` and kept. It is never read again.
3. The first pending run goes alone. If it is invalid for a reason other than the skill not loading, the job stops before anything else starts. The stop kind is `model` when another model than the subject model answered it, and `setup` when the setup is wrong in another way (a result that names no model, tools beyond the grant, a tool outside the grant that ran, the `without` arm loading the skill). The stop message says which. Then at most `subject_concurrency` runs go at once. A run in which no try got a result (the CLI exited with an error or printed no answer) is `failed`, and one such run stops nothing. The runs that fail this way in a row are counted, the first included, and a run that gets a result resets the count: at the fourth in a row the job stops with kind `systemic` (the same stop the checklist and judge jobs make for four calls in a row), because a fault that hits every launch the same way (a CLI too old for a flag, a wrapper that cannot start under the private `HOME`, a region where the model is not enabled) would otherwise run every pending run with all 3 tries. In the test that makes every launch exit with `unknown option`, this is 12 launches and $0.80 booked for 10 pending runs, where it was 30 launches and $2.01.
4. Each run gets up to 3 tries (see Subject runs). Its raw log goes to `raw/<skill>/<batch>/<task>.<arm>/` and its answer record to `answers/`.

| Result       | What is stored                                                                                          | Next run                        |
| ------------ | ------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `ok`         | The answer record: the text and its hash, the inputs, the condition, the skill load, tokens and cost.   | Reused while it is current.     |
| `not_loaded` | A record with no text and the reason of each try. The skill gets `NO DATA` for that task.               | Left alone until inputs change. |
| `failed`     | Nothing. An invalid run for any other reason than the skill not loading is a failure, not `not_loaded`. | Tried again.                    |

`runSubjectTask` calls a task `not_loaded` after 3 invalid tries, whatever made them invalid. The pairs job stores that result only when every try had one problem: the `with` arm never loaded the skill. A run with any other problem in any try (another model, no model named, tools beyond the grant, the `without` arm loading the skill) is a fault of the setup and not of the skill, so nothing is stored for it and it is answered again on the next run.

A credential problem (missing credentials, long-term keys, or credentials that expire within the call timeout, 5 minutes by default and never less than 3), a spend stop, a ledger that cannot be used and a security stop from the secret sweep end the job. A run that ends with another error (a ledger failure, for example) after its raw log was quarantined for a value in the trace's text carries `traceQuarantine`; the job reports that as a security stop, with the quarantine note first, and not as the error's own kind. No new run starts, runs already going finish, and finished answers are kept. The result names the stop. Runs charged at the estimate because Claude Code reported no usable cost are counted per model in the result (`estimated`) and in one log line. `dryRun` lists the pending runs, with the agent, whether the `with` arm is told to load the skill and the tools. It spends nothing and writes nothing under `bench/out`; the arms are built in a temporary folder to read their manifests and removed.

Each answer also records the skills version (the commit of the last change under `skills/`) and the Claude Code version. Neither is part of the digest: a new commit or CLI version alone does not make an answer stale.

## Job folder

`lib/job-dir.js` keeps the log and the pid file of every job started for a run in `bench/out/<run-id>/jobs/`. The folder is mode 0700 and its files 0600, because a log can quote a task or an error. Nothing is written to the shared `/tmp`.

| File                         | What it holds                                                                                                                                                         |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<job>.<skills>.log`         | What the job printed. `<skills>` is the sorted skill names joined with `+`.                                                                                           |
| `<job>.<skills>.pid`         | The pid record, one JSON object. It is read only with `pid`, `job` and `skills`; the launcher also writes `key`, `run_id`, `dry_run`, `script`, `args` and `started`. |
| `<job>.<skills>.dry-run.log` | The same for a dry run, which spends nothing and so is a job of its own.                                                                                              |
| `<job>.<skills>.log.<time>`  | An earlier log, set aside when the same job starts again. Logs are not deleted.                                                                                       |

A list whose key is longer than 64 characters keeps its first three names, the count of the others and the first 8 hex digits of the SHA-256 of the whole key; two such lists share a key only when all three agree, which is very unlikely. A pid file alone does not mean the job runs: a job is live only when its pid is alive and that process's command line holds the job script. The command line is read with `ps`, or from `/proc/<pid>/cmdline` when `ps` cannot run. A pid the system gave to another program does not count. A pid that is alive but whose command line neither can read cannot be checked, so the launch is refused (exit 1) and starts nothing; the message names the pid file to remove if that process is not the job.

## Starting a job

A job is paid work that can run for a long time. `launch.js` starts it in the background and returns at once:

```
node scripts/bench/launch.js pairs --skills brew-log --run r1 [--max-usd 5] [--config <file>] [--root <dir>] [--dry-run]
```

It checks every option first, the same way the job will: a known job (`pairs`, `checklists`, `judge`, `rules`, `vote` or `tasks`), skills that have a `skills/<name>/SKILL.md` under the root it is given or are a control skill (or, for `checklists` and `judge` with `--ladder`, items of that dose ladder), for `judge` a `--scale` of `items` or `outcome`, a valid run id, a settings file that loads, and a plain `--max-usd` within `total_cap_usd`. A flag is given as `--flag value` or `--flag=value`, and a flag given twice is refused (exit 64), as in `plan`. Then it starts `node scripts/bench/job.js` with those values, detached, with stdout and stderr in the job's log (see Job folder). It prints one JSON line and exits:

```
{"job":"pairs","run_id":"r1","skills":["brew-log"],"dry_run":false,"pid":4242,"already_running":false,"log_file":"...","pid_file":"..."}
```

- A second launch of the same job and skills returns the running job with `"already_running": true` and starts nothing, so a rerun of a workflow step cannot pay twice.
- Exit 0 means the job was started, not that it will run: the job checks `plan` for the same skills first and can still refuse (its own exit 1). The result of the job is the last line of its log.
- A launch that shares a skill with another live job of the same kind in the same run is refused, because both would run that skill's pending work. A judge job of each scale is a kind of its own (its files are named `judge-items.<skills>` and `judge-outcome.<skills>`), so the two readings can run side by side and one never answers for the other.
- A dry run spends nothing. It has its own log and pid file, is never refused for an overlap, and never blocks a paid job.
- The check, the start and the pid file happen under a lock file (`launch.lock`, exclusive create, stale after 30 seconds), so two launches at the same moment cannot both start.
- The job gets the caller's environment without the variables that would redirect or change a child (`ANTHROPIC_*`, `OPENAI_*`, `OPENCODE_*`, `CLAUDE_CODE_*`, `NODE_OPTIONS`, `BASH_ENV`, `ENV`). The launcher reads and writes no credential: the job exports fresh, short-lived credentials before every subject run.

| Launcher exit | Meaning                                                                                                                                 |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| 0             | started, or already running                                                                                                             |
| 1             | refused: another live job runs one of these skills, a pid file names a process that cannot be checked, or another launch holds the lock |
| 64            | usage error (the JSON line gives every reason, joined with `; `)                                                                        |
| 66, 70, 74    | missing input, internal error, I/O error, as for `plan`                                                                                 |

On a failure the line is `{"error": "...", "exit_code": N}`. A failed write (the job folder, the log, the pid file, the lock) says "cannot write" and exits 74. When the pid file is the write that fails, the job has already started, so the launcher first stops its process group (SIGTERM); a retry then cannot start the same job twice. If that signal fails, the error text names the pid that is still running.

`job.js` is the job itself, in the foreground. It takes the same options. It prints one line per event, every line through the redactor, and ends with one JSON line: the job, the run id, the skills, the status, the exit code and the stop if any, then the counts of the job. For `pairs` these are `jobs`, `pending`, the count of runs by result (`results`) and `skipped`. For `checklists` they are `tasks`, `done`, `pending`, `copies`, `remaining`, `excluded`, `results` (the count of checklists written, copied, failed and blocked), `usd` and `skipped`. For `judge` they are `scale`, `jobs`, `done`, `pending`, `waiting`, `not_loaded`, `ineligible`, `other_arm_unusable`, `blocked`, `remaining`, `excluded`, `tasks_counted`, `tasks`, `results` (the count of judgments made, ineligible, failed and refused), `usd` and `skipped`. For `rules`, `vote` and `tasks` they are `step`, `done`, `pending`, `results` (for `rules` the skills written, already there and failed; for `vote` the votes written, the failed votes, and the rules kept, dropped and pending; for `tasks` the batches written, already there and failed) and `usd`. That last line is printed whole, however many skills were skipped; the other lines are cut at 8000 characters.

| Job exit | Meaning                                                                                                                                                                                                                                    |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0        | done: every pending run gave a valid answer (every task has a current checklist), nothing was pending, or a dry run                                                                                                                        |
| 1        | refused: `plan` refuses the skills (invalid baseline, cost above `max_usd`, a ledger past a limit); `checklists` also refuses a request the writer cannot be given, or a projection above `max_usd`                                        |
| 3        | partial: a run, checklist or judgment failed, was not loaded or still waits, or the provider blocked a checklist writer; the work made is kept                                                                                             |
| 4        | stop: credentials missing, long-term or about to expire: for `pairs` within the call timeout (5 minutes by default), for the other jobs less than 3 minutes away                                                                           |
| 5        | stop: spend (the ledger refused a call)                                                                                                                                                                                                    |
| 6        | stop: the ledger cannot be read or its lock cannot be taken                                                                                                                                                                                |
| 7        | stop: security (the secret sweep found a credential value or the canary in stored text)                                                                                                                                                    |
| 8        | stop: the first run was answered by another model than the subject model                                                                                                                                                                   |
| 9        | stop: systemic, 4 subject runs, checklists or judgments in a row whose every call failed; for `rules` 4 skills in a row with no reply, for `vote` 4 votes in a row on one seat with no reply, for `tasks` 4 batches in a row with no reply |
| 10       | stop: the first run was invalid for another reason than the skill or the model (setup)                                                                                                                                                     |
| 74       | for `rules`, `vote` and `tasks`, also a stop (`io`): a file of the rules writer could not be written; the last line is still printed. A 74 with no last line is an I/O error of the job itself, as for `plan`                              |
| 64       | usage error (a `--ladder` file that cannot be read or fails its audit is one); 66, 70 and 74 as for `plan`                                                                                                                                 |

Neither command uses exit code 2, which this repository keeps for a gate finding.

## Request-only checklists

Reading A scores the answers against a checklist that a writer model makes from the request alone. `lib/request-checklist.js` builds that writer's prompt, checks its reply and writes one file per task, `bench/out/<run-id>/checklists/<skill>/<batch>/<task>.json`. The writer is `models.rubric_writer`, or the `anthropic` seat's model when that is null.

What the writer is given:

- the request text, with any reference to the skill stripped first: its `bench:` name, its name as an identifier (`code-review`, `code_review`; a one-word name such as `verification` is an ordinary word and stays), SKILL.md and paths to it, and rule ids. The task validator already refuses a request that names the skill or a rule; this is the second line. A request that is empty or still names the skill after stripping is not sent;
- the item count: the length of the task's rules checklist (5 to 8 items).

Nothing else of the task reaches the writer: not the rules checklist's items, the title, the target section, `why_skill_matters`, a rule quote or the skill file. A test reads a task through a recorder and fails if the writer's input touches any other property. The prompt is `scripts/bench/prompts/checklist-prompt.request-only.v2.md`; like the judge prompts, its hash is the hash of its bytes, a test pins it, and a new wording is a new file. Version 2 asks for what a quick answer misses, so that answers made without a skill do not score near the top on it.

A reply is used only when the call succeeded and the reply is one JSON object `{"items": [...]}` (one code fence around it is allowed, and a second `items` key is refused) with exactly the item count, each item 12 to 400 characters after spacing is collapsed, and no item repeated (ignoring case). Otherwise:

| What happened                                                                           | What the writer does                                                     |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| the reply fails a check, or the call failed                                             | retried, up to 3 calls with a growing pause                              |
| only item lengths are wrong                                                             | one repair call first (below), then retried as above                     |
| the provider blocked the reply                                                          | one more call to confirm the block, then the task is reported as refused |
| the provider says the call can never work                                               | not retried; the task fails                                              |
| credentials missing or expired, a spend stop                                            | the job stops; finished checklists are kept                              |
| 4 tasks in a row whose every call failed with a temporary error (a timeout, throttling) | the job stops (`ABORT-SYSTEMIC`)                                         |

A call that can never work and a provider block do not count toward the four-in-a-row stop. A writer model that cannot be used therefore makes one call per task and fails each of them, bounded by the spend limits. A refused task is left for a person: they record it in `bench/exclusions.json` with a reason and a date, and it is then left out of reading A only.

A reply whose only fault is the length of some items (the count, the JSON shape and the repeats are fine) gets one repair call per checklist. It carries the same writer prompt, the writer's own rejected reply, the list of the items that were too long or too short, and a fixed note asking to rewrite only those items to 12 to 400 characters (`scripts/bench/prompts/checklist-repair.request-only.v1.md`, pinned like the writer prompt). The same reference checks run over the whole repair prompt before it is sent, so a rejected reply that names the skill or a rule id is never sent back. The repaired reply goes through the same checks with the same limits. A checklist written that way records `repaired: true`, the repair prompt's hash and why the first reply was rejected; these fields do not decide whether the file is current. A copy of a repaired checklist holds none of them; its `copied_from` names the file that does. A wrong count, a repeated item or a malformed reply gets no repair, only a normal retry. The projection counts the repair call in its worst case: every attempt of every pending task, plus one repair call each.

A checklist file records the writer prompt's hash, the writer model, the stripped request with its hash, the item count, and the items with their hash. It is current only when the prompt hash, the model, the request hash and the item count match today's values, the stored request and items match their own hashes, and the items still pass the checks; otherwise it is written again and the old file is kept as `<file>.superseded-<time>`. A file that cannot be read for a reason other than "it is not there" or "it is not JSON" (an I/O error, a folder in its place) stops the command with that error, because reading it as missing would pay for the checklist again. If a checklist that passed the checks cannot be written after one more try, the task is reported as failed and its items are printed in the job log, so the paid reply is not lost. Tasks with the same stripped request and item count (the dose ladder's doses share their tasks) share one writer call: the later ones are written as copies that name the task they copy. Each call is a judge call (`lib/opencode.js`), so it is booked in the ledger like any other. It reserves its ceiling in the ledger (the prompt's tokens plus the output limit at the model's token prices, see the paragraph on the ledger), is charged the writer model's mean when the CLI reports no usable cost, and is priced at the model's p90 by `plan`, which checks that figure against the limits.

## Exclusions and the scale view

`bench/exclusions.json` (format above) holds the tasks a person has left out of reading A, each with a reason and a date. It is read and checked in one place (`lib/baseline.js` `loadExclusions`); a malformed file is refused as a whole, so a bad record never keeps a task in by accident. `lib/exclusions.js` `splitTasks` splits the tasks of one batch into the ones reading A reads and the excluded ones with their reason and date. Records are per batch: the same task id in another batch is not excluded. An excluded task still counts for reading B, and nothing on disk is moved or deleted.

`lib/scale-view.js` says what a judge of each scale is shown of a task:

| Scale     | Checklist shown                                                          | Excluded task | No current checklist                                      |
| --------- | ------------------------------------------------------------------------ | ------------- | --------------------------------------------------------- |
| `items`   | the task's rules checklist (the sets come back unchanged)                | shown         | not possible                                              |
| `outcome` | the request-only checklist from `checklists/<skill>/<batch>/<task>.json` | left out      | empty checklist, listed as `missing`, `stale` or `unsafe` |

A checklist is current only for the same stripped request, item count, writer model and writer prompt. A task that waits for its checklist is never judged against another one, and the judgment digest holds the hash of the checklist shown, so a new checklist makes old judgments pending.

## The checklist job

`lib/checklist-job.js` (`runChecklists`) writes the request-only checklist of every task of the selected skills that has none that is current. It spends money: each checklist is one writer call (a judge call through OpenCode), plus retries and at most one repair call. `scripts/bench/job.js checklists` runs it, and `scripts/bench/launch.js checklists` starts that in the background.

```
node scripts/bench/launch.js checklists --skills brew-log --run r1 [--ladder <file>] [--max-usd 5] [--dry-run]
```

1. `plan` for the same skills must pass, as for the pairs job. Skills it does not plan are skipped. A skill whose rules or tasks are stale still gets its checklists: reading A needs only the tasks.
2. `--ladder <file>` lets `--skills` also name the items of a dose ladder (`fixture-d0`, ...). The ladder must pass its audit. Its doses share their tasks, so each task is written once and copied for the other doses.
3. A task in `bench/exclusions.json` is not planned: no call, no file, in no count. The job prints it with its reason and date.
4. A request the writer cannot be given (it still names the skill once stripped, or its rules checklist is not 5 to 8 items) refuses the whole job. So does a projection above `max_usd` with what the run already spent or reserved. Nothing is spent.
5. Fresh credentials are exported once for `aws_profile`. Every call checks they are more than 3 minutes from expiry before it starts.
6. At most `checklist_concurrency` writer calls (4 by default) run at once. A wider pool lets more calls start before a systemic stop, so for a model or region not tried before, set it lower for the first run (and see the memory note in the settings table). Retries, the repair call and the files follow Request-only checklists above.
7. The result counts `cut_off`: the tries whose reply reached the output limit and could not be used, because the call failed when the model stopped for length or because the reply failed the checks. A try that is retried and cut off again counts again; a reply that used the whole limit and passed the checks does not count. When the count is above 0 the log says so and names `judge_max_output_tokens` and `judge_max_output_tokens_by_seat`, the settings that set the limit (see The output limit).

| Result    | Meaning                                                                                                                                                    | Exit   |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `done`    | every task read by A has a current checklist                                                                                                               | 0      |
| `refused` | `plan` refused, a request cannot be given to the writer, or the projection is above `max_usd`                                                              | 1      |
| `partial` | a checklist failed, or the provider blocked the writer on it; both are named. A blocked task stays a failure until a person adds it to the exclusions file | 3      |
| `stopped` | credentials (4), spend (5), the ledger (6), or 4 tasks in a row whose every call failed (systemic, 9); finished checklists are kept                        | 4 to 9 |

A rerun resumes: a current checklist is never written again.

## The judge job

`lib/judge-job.js` (`runJudging`) makes the judgments of one reading for the selected skills: `--scale items` is reading B (the rules checklist), `--scale outcome` is reading A (the request-only checklist). It spends money: each judgment is one judge call, plus retries, through OpenCode (see Judge calls). `scripts/bench/job.js judge` runs it, and `scripts/bench/launch.js judge` starts that in the background.

```
node scripts/bench/launch.js judge --scale items --skills brew-log --run r1 [--ladder <file>] [--max-usd 5] [--dry-run]
```

1. `plan` for the same skills must pass, as for the pairs job. Skills it does not plan are skipped. Reading B waits for a refreshed baseline when the rules or a batch are stale, so such a batch has no `items` work. Reading A needs only the tasks.
2. The judgments are the ones Job planning lists for the scale: one per task, seat and arm. Each call shows the judge one answer and never says which arm it is or that another answer exists. A task in `bench/exclusions.json` has no reading A judgments; the job prints it with its reason and date.
3. The checklist shown is the task's rules checklist (each item with its bucket from the sidecar) for `items`, and the request-only checklist for `outcome`. A task whose request-only checklist is missing, stale or unsafe waits for the checklist job. It is never judged against another checklist.
4. The judgment's answer must be current (see The pairs job). A missing or stale answer makes its judgments wait for the pairs job. An answer stored as `not_loaded` is never judged, and `plan` does not count its judgments: the task does not count in either reading.
5. The answer goes through the judge-input step (see What the judges see). If it is not eligible, no call is made: the job writes an `ineligible` record for that arm with the reason and a cost of 0, and the task does not count for that reading. While one arm's answer is not loaded or not eligible, the other arm's judgments of that task are not made either (`other_arm_unusable`, counted on the last line): no call and no file, and neither `plan` nor the projection counts them, because a seat with one valid arm never counts. They are pending again once that answer can be used; a judgment already made is kept. Before the first judge run, `plan` cannot know that an answer will be found not eligible, so it may count the sibling call that the job then holds.
6. A projection (one call per pending judgment at the p90 of its seat's model in the cost profile; retries and repeated blocks are not in it) above `max_usd`, with what the run already spent or reserved, refuses the job. The ledger refuses each call that would pass a limit. Each call reserves its ceiling (see Judge calls), which is well above its p90, so the ledger can refuse a call while the projection still fits: leave `max_usd` room for the calls in flight (the width of the seats' pools times their ceilings).
7. Fresh credentials are exported once for `aws_profile`, and no call starts within 3 minutes of their expiry. A job with no call to make exports nothing.
8. Each seat has its own pool of `judge_concurrency` calls (or its `judge_concurrency_by_seat` entry), so a slow seat cannot hold the fast seats' slots, and its own call timeout.
9. Each call has the output limit of its seat: its entry in `judge_max_output_tokens_by_seat`, else `judge_max_output_tokens`. A reply cut off at the limit, or one that used the whole limit and could not be read, is a failed try and is counted in `cut_off` of the job result and in a log line, apart from the other failures, so a limit set too low shows. A try that is retried and cut off again counts again.

`--ladder <file>` lets `--skills` also name the items of a dose ladder (see Controls). The items are not given to `plan`; the ladder must pass its audit. An item has no `items` judgment, and on `outcome` each of its two answers is the ladder's authored one, judged on its own, so it never waits for the pairs job.

A judgment file, `judgments/<scale>/<skill>/<batch>/<task>.<seat>.<with|without>.json`, holds only a finished result:

| Status       | What it holds                                                                                                                       |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `valid`      | One label per item for the one answer, its score, its guard figure on `items`, the judge's reason and reply (redacted), the cost    |
| `ineligible` | Why the answer is not eligible. No call was made                                                                                    |
| `refused`    | The provider blocked the judge 3 times across launches (the error and the last reply). It is not tried again until an input changes |

All record the scale, the seat, the arm, the judge model, the prompt version and hash, the checklist (and on `outcome` which request-only checklist it was), the answer hash, the OpenCode version, and what the judge-input step removed from the answer, never the answer text. A judgment is current when its input digest (the arm and that arm's answer hash, the checklist hash (on reading B this covers each item and its bucket, so a sidecar edit that moves an item makes that task's judgments pending again), the judge prompt hash, the judge model, the sanitizer version and rules hash) equals today's; the OpenCode version is not part of it. The other arm's answer is not in the digest, so a new answer for one arm leaves the other arm's judgments current. A current judgment is never made again. One that is not current is pending, and when it is made again the old file is kept as `<file>.superseded-<time>`. A `valid` record is also not current when its seat or arm is not the judgment's, its score is outside 1 to 5, or its guard figure does not fit the checklist (a record edited by hand, cut short or copied from another seat), so one bad file never stops the reading.

Unless it is a dry run, the job prints one line for each task that does not count, `task <skill>/<batch>/<task>: not counted: <reason>`, and the last line gives the number of tasks and how many count. A task counts for the reading with at least 2 seats with a valid judgment for both arms, and no answer that is not loaded or not eligible. A seat's gap is its score of the `with` answer minus its score of the `without` answer.

What happens when a call goes wrong:

| What happened                                                         | What the job does                                                                                                             |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| the call failed, timed out, was throttled, or the parser rejects it   | retried, up to 3 tries with a growing pause; a rejected reply is always this, whatever words the judge used                   |
| every try failed                                                      | kept as `<file>.failed-<time>` with the error and the last reply; no judgment file, so it stays pending, never a 0            |
| the provider blocked the reply                                        | one more try to confirm it; blocks count across launches, and at 3 the judgment is written as `refused`                       |
| the provider says the call can never work (access denied)             | not retried; stays pending                                                                                                    |
| 4 judgments in a row failed every try (blocks and the above excepted) | the job stops (`systemic`): that points at the credentials or the provider                                                    |
| credentials missing, expired, or within 3 minutes of expiry           | no new call starts; the job stops (`credentials`)                                                                             |
| the ledger refuses a call, or cannot be used                          | the job stops (`spend`, `ledger`)                                                                                             |
| a judgment cannot be stored (disk full, read-only folder)             | no new call starts, the calls in flight finish, and the job ends with the error (a system error, exit 74 with "cannot write") |

`plan` counts a judgment file as done, so a failed judgment, which has none, is still pending there. The other arm of a `refused` judgment is not judged on that seat (`other_arm_unusable`, as for an answer that is not loaded or not eligible), and `plan` does not count it. A task counts for the reading when at least 2 seats gave a valid judgment for both arms and no answer is not loaded or not eligible; a seat's gap is its score of the `with` answer minus its score of the `without` answer. A judgment file that names another seat or arm than the job it was read for is left out, as if it were missing. The last line gives `tasks_counted` of `tasks`.

| Result    | Meaning                                                                                       | Exit       |
| --------- | --------------------------------------------------------------------------------------------- | ---------- |
| `done`    | every judgment of the reading is current (an answer that is not loaded leaves no judgment)    | 0          |
| `refused` | `plan` refused, or the projection is above `max_usd`                                          | 1          |
| `partial` | a judgment failed, was blocked for good, or waits for an answer or a checklist; each is named | 3          |
| `stopped` | credentials (4), spend (5), the ledger (6) or systemic (9); finished judgments are kept       | 4, 5, 6, 9 |

A rerun resumes: a current judgment is never made again.

## The rules writer jobs

The rules writer makes the rules and tasks of a skill in three paid steps, with a check by the skill's owner before the last. Its files are under `bench/out/writer/<skill>/`, which git ignores, and they are shared by every run id; the ledger still books each call under the run that made it. `finish-baseline.js` then turns these files into the committed baseline (see below).

| Job     | What it does                                                                                                                                                      | Calls                                                                                 | Writes                                                                                                          |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `rules` | A model reads `SKILL.md` and writes 8 to 12 candidate rules. Every reply is checked (`lib/rules-extract-checks.js`); a rejected reply goes back with its problems | At most 3 per skill, writer model (`models.rubric_writer`, else the `anthropic` seat) | `rules.json`, and every call under `evidence/`                                                                  |
| `vote`  | Each judge seat says whether a careful expert wants each rule's outcome. A seat sees the request context, the hint and the outcome only                           | 1 per rule and seat                                                                   | `votes/<rule>.<seat>.json`, `vote.json`, `rule-list.md`                                                         |
| `tasks` | After the owner approves the flagged rules, a model writes two batches of 8 tasks from the kept rules; the second must not repeat the first                       | At most 3 per batch, writer model                                                     | `approval.md`, `approval.json`, `tasks/<batch>.json` and `.txt` for `w1` and `w2`, every call under `evidence/` |

```sh
node scripts/bench/job.js rules --skills my-skill --run w1 --max-usd 5 --dry-run
node scripts/bench/job.js rules --skills my-skill --run w1 --max-usd 5
node scripts/bench/job.js vote --skills my-skill --run w1 --max-usd 12 --dry-run
node scripts/bench/job.js vote --skills my-skill --run w1 --max-usd 12
node scripts/bench/launch.js vote --skills my-skill --run w1 --max-usd 12
node scripts/bench/job.js tasks --skills my-skill --run w1 --max-usd 8 --dry-run
node scripts/bench/job.js tasks --skills my-skill --run w1 --max-usd 8
```

- `rules.json` is never replaced. To extract a skill again, move its file aside. A person may edit it before the vote. A `rules.json` made from another `SKILL.md` gets a `warning:` line, and `rules` makes no call for it.
- A rule is kept when at least 2 of the 3 seats endorse it and fewer than 2 call it style only. Read `rule-list.md` for each seat's reason.
- Once the owner's `approval.json` exists, the approval was made from that vote. `vote` refuses (exit 1, before any call) a skill that would be voted again, and it does not rewrite a `vote.json` that would change: it keeps the file and prints a warning. To vote again, move `approval.json` and `approval.md` aside.
- The writer model may share its family with a seat (by default it is the `anthropic` seat's model). `vote.json` names those seats as `writer_seats` and marks a rule whose outcome turns on their vote as `writer_decided`. Such a rule is a 2 of 3 keep or a 1 of 3 drop, and the owner's approval flags it, so the writer's family never decides a rule alone. A `models.rubric_writer` of another family keeps the writer off the panel; that setting also picks the model of the request-only checklists.
- Each vote records the SHA-256 of the exact `rules.json` bytes it voted on. An edit to the file voids every vote, and the next `vote` job votes again.
- `vote` refuses a rules file that fails a check or was made from another `SKILL.md`, before any call, because a seat would be shown text that could reveal the skill.
- Control skills are refused: their rules are written by hand and committed.
- `vote` stops as systemic (exit 9) after 4 votes in a row on one seat that got no reply on any try, as the judge job counts judgments. A vote that ended on a call that can never work counts; a provider block neither counts nor resets the count; any reply resets it. `rules` stops after 4 skills in a row with no reply, counted the same way.
- On a stop, the last line of `vote` gives `kept`, `dropped` and `pending` as `null`.
- A vote counts only for the seat model it was made by: a changed model in `models.judges` votes that seat again.
- Run one writer job per skill at a time. The writer folder is shared by every run id and has no lock, so two jobs on the same skill under different run ids both pay for the same calls.
- In the last line, `done` and `pending` are counted when the job plans its work: for `rules` the skills already done and the calls that may be made, for `vote` the finished votes and the votes to make, for `tasks` the batches already written and the calls that may be made. `results` is empty when there was nothing to do.
- `tasks` reads `vote.json` only when it was made from the exact `rules.json` on disk and has no pending rule.
- The owner's check, for many skills at once: `node scripts/bench/approve.js --skills a,b` shows every skill's state and flagged rules on one page (`--out <file>` writes it), and `--by "<name>"` then approves each list that waits, as it stands, with `approved_by` and `approved_at` (now, or `--at <date>`). A list that this call wrote has not been read: `--by` names it, approves nothing and exits 1 until you run it again. It prints each approved skill's flagged rule ids. A stale approval is refused and named. See Setup commands.
- The owner's check. The first `tasks` run writes `approval.md` and `approval.json` and leaves the skill out when a rule is flagged: a kept style rule, a rule kept by 2 of 3 seats, a rule dropped with 1 of 3 seats endorsing it, a rule dropped as style only although 2 or 3 seats endorse it, or a rule the writer's family decided. Read `approval.md`, then set `"approved": true`, `"approved_by"` to your name and `"approved_at"` to the date in `approval.json`, and run `tasks` again; an approval without a name and a date is not used. With no flagged rule the list is approved on its own (`"auto": true`, with the time it was written). The other skills of the job run; a `warning: left out:` line names each skill that waits, and the job is refused (exit 1) only when no skill can run. The files are written once; when `rules.json` or `vote.json` changes afterwards the approval is stale, and the files must be moved aside. An `approval.json` whose flagged list is not the one the vote gives is refused, so a hand-written file cannot skip the check. A dry run writes no approval.
- Before any call, `tasks` refuses a skill whose kept rules or sections cannot make a valid set: 2 value rules, 1 guard rule and 5 distinct sections (the `target_sections` setting can list a skill's own).
- Every task reply goes through `lib/rules-task-checks.js`, then two checks of `lib/rules-tasks.js`: one for checklist items that need a tool the answering assistant does not have, and, for `w2`, one that no task repeats one of `w1`. Each call's evidence records, for `w2`, the `w1` task every new task comes closest to. A batch is written only for a passing reply and never over a file that exists; `w2` is not tried until `w1` is written. Each batch records the SHA-256 of the `rules.json` and `vote.json` it was written from, and `w2` also that of the `w1` tasks file it avoided; a batch that cannot be read, or was written from other rules, another vote or another `w1`, refuses the job until a person moves it aside. A heading repeated in `SKILL.md` counts as one section.
- A task call gets at least 15 minutes and an output limit of 32000 tokens. A reply that runs past it goes back as a repair that asks for a shorter set.
- The projection prices every pending call at what the ledger reserves for it, its ceiling: for `rules` all 3 calls of every pending skill, for `vote` one try of every vote, for `tasks` all 3 calls of every pending batch. It must fit under `max_usd` with what the run has already spent. A vote that needs a retry costs more, and the ledger then stops the job at `max_usd`. Run with `--dry-run` first: it prints the projection. With the default models a skill needs about $1 for `rules`, about $6 for the vote of 12 rules and about $6 for both task batches at the ceiling; the first live batch settled $1.16.
- `vote` needs exactly three judge seats in `models.judges`.
- An extract call gets at least 10 minutes (`judge_timeout_ms` when that is longer); a vote call gets its seat's timeout (`judge_timeout_ms_by_seat`).
- A skill whose `SKILL.md` makes the extract prompt too long for one call is refused before any call.

The exit codes are the job's: 0 done or dry run, 1 refused, 3 partial (a skill with no passing reply, or a vote that failed; the last line lists them under `results.failed`, and a rerun tries them again), 4, 5, 6, 9 and 74 (a writer file that cannot be written) for a stop. `--provider stub` in a stub run id runs both jobs with made-up replies.

### Writing the baseline

```sh
node scripts/bench/finish-baseline.js --skills my-skill --dry-run
node scripts/bench/finish-baseline.js --skills my-skill
node scripts/bench/finish-baseline.js --skills my-skill --replace
```

`finish-baseline.js` is offline: no call is made and nothing is spent. It checks the writer files as `tasks` does (a vote of these exact rules, a current approval, both batches written from these rules and this vote), builds the baseline with `lib/rules-baseline.js`, and writes `bench/baselines/<skill>/rules.json` and the task and bucket files of the batches `rules-w1` and `rules-w2`. Then it rewrites `MANIFEST.json` and runs the manifest check. A skill that already has a baseline needs `--replace`, which also removes the files of its old batches; git keeps them if they were committed. Nothing is written when any skill has a problem, or when the baselines did not match `MANIFEST.json` before the step. When a write fails part way, every file is put back as it was; a file that cannot be put back is named on stderr, and `git checkout -- bench/baselines` (or deleting the folder of a new skill) then `baseline-manifest.js check` repairs it. A record in `bench/exclusions.json` for a batch the step removes, or for `rules-w1` or `rules-w2` naming one of the skill's tasks, gets a warning, since task ids repeat across batches: check that the record still applies. Warnings go to stderr as `warning:` lines; stdout holds only the JSON line. The task files' `skills_version` is the last commit that touched `skills/`, or `uncommitted` when the skill's folder has changes git has not committed. It never commits: review the diff, then commit the baseline files and `MANIFEST.json` together. Exit codes: 0 written (or a dry run that would write), 1 refused, 64 (including a skill name that is not a safe file name), 66, 70 and 74 as for `plan`.

## The next command

`next` says what a run should do now. It prints one JSON line and exits:

```
node scripts/bench/bench.js next --skills brew-log --run r1 [--max-usd 5] [--max-minutes 90 --started-at 2026-11-12T15:30:00Z] [--provider live|stub] [--config <file>] [--root <dir>]
```

It works from the baselines and the files on disk and reads no plan file, so a rerun after a crash or a STOP starts at the first unfinished job. It spends nothing and writes no file. The jobs come in this order, and the first one with work left is the answer:

| Order | Job                     | Stage                  |
| ----- | ----------------------- | ---------------------- |
| 1     | `pairs`                 | 2 rules reading        |
| 2     | `judge --scale items`   | 2 rules reading        |
| 3     | `checklists`            | 3 request-only reading |
| 4     | `judge --scale outcome` | 3 request-only reading |

A job's work left is what its own dry run lists, so `next` and the job always agree. A judgment of an answer that is not eligible is work for the judge job too, because only the job records it (with no call).

| Line                                               | Exit | Meaning                                                                                                                                                                                                                                         |
| -------------------------------------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{"next":"job","job":"pairs",...,"command":[...]}` | 0    | Run `command` from the repository root (the job in the foreground; its script path is relative to the root, while `--root` and `--config` are absolute). Also `scale`, `stage`, `pending`, `estimated_usd` and `estimated_minutes`.             |
| `{"next":"done","status":"done",...}`              | 0    | Nothing is left. `status` is `partial` when a judgment is blocked by the provider for good. Also `not_loaded`, `ineligible`, `blocked`.                                                                                                         |
| `{"next":"stop","kind":"spend","reason":"..."}`    | 1    | `plan` refuses the run: this run's spend so far plus the pending work is above `max_usd`, or the ledger would pass `total_cap_usd`.                                                                                                             |
| `{"next":"stop","kind":"time","reason":"..."}`     | 1    | `max_minutes` is reached, or the next job's estimate does not fit in the time left. Finished work is kept; rerun to continue. A job estimated at more than `max_minutes` on its own never fits, so the reason then says to raise `max_minutes`. |
| `{"next":"stop","kind":"refused","reason":"..."}`  | 1    | `plan` or the job refuses for another reason, such as an invalid baseline.                                                                                                                                                                      |

`--max-minutes` and `--started-at` go together: the limit counts from the start of the run, given as a UTC time that is not more than a minute ahead of the clock (a later time would add minutes to the limit, so it is a usage error). The estimate of a job is its calls in waves of the job's concurrency, at 3 minutes a wave of subject runs, 1.5 a wave of checklist writer calls and 1 a wave of judge calls. These are assumed upper bounds for the check, not limits: the slowest judge call seen took about 42 s, a checklist writer call took a median of about 80 s, and no timing file is kept in the repository. A usage error exits 64, as for `plan`. The `reason` of a `stop` line is redacted and cut to 2000 characters, so the line is always whole JSON.

The Quickstart loop and the Crew workflow stop when a job exits with anything but 0. `scripts/bench/run-loop.sh` goes on past exit 3 and stops at its pass limit. A job that ends `partial` (exit 3) is named again by the next `next`, so a failed call is tried again on the next pass, once per pass and not once per loop.

## The stub provider

`--provider stub` runs a job with no model, AWS or network call. `lib/stub-provider.js` stands in for the `claude` and `opencode` processes and refuses any other command. Everything above the process is the real code: the arms, the isolation settings, the trace readers, the secret sweep, the judge input step, the reply parser and the ledger, which charges the cost each stub call reports (1 USD per subject run, 0.001 USD per judge or writer step). So a spend STOP and a resume behave as in a paid run. Those dollars are made up, so a stub run keeps its own ledger, `bench/out/<run-id>/ledger.jsonl`: `job.js`, `launch.js` and `next` read and write it for `--provider stub`, and the shared `bench/out/ledger.jsonl` that counts toward `total_cap_usd` of real runs is never touched. `plan` has no `--provider`, so it still shows the shared ledger.

| Stub    | Answers                                                                                      |
| ------- | -------------------------------------------------------------------------------------------- |
| subject | The `with` arm loads the skill and gives a full answer; the `without` arm gives a short one. |
| writer  | The number of checklist items it is asked for.                                               |
| judge   | Every item `MET` for the full answer, only the first item `MET` for the short one.           |

Stub answers must never be read as a measurement, so the run id keeps them apart. The stub runs only in a run whose id is `stub` or starts with `stub-`, and such a run id takes only the stub: `--provider live`, or no `--provider` (which means live), is refused with exit 64 by `job.js`, `launch.js` and `next`, because a live job would read the stub's answers, checklists and judgments as current. Answer and judgment records name the version `stub` where a CLI version goes; checklist records and ledger rows carry no marker. `job.js` and `launch.js` take the same `--provider`, and `next --provider stub` puts it in each command. `tests/scripts/bench/stub-run.test.js` runs `plan`, then `next` and its jobs until done on the fixture skill, with a spend STOP and a resume on the way, and compares the steps and the stored judgments with `tests/fixtures/bench/stub-run.expected.json`.

## The guard report

`lib/guard-report.js` reads the stored `items` judgments of a run (reading B) and, for each skill and batch, shows how often each bucket's checklist items were met with and without the skill. It makes no call and writes no file.

- **MET rate.** MET labels over all labels of the bucket, pooled over the bucket's items and the judge seats. `PARTIAL` counts as not met, so the rate reads "met in full". (The score in Scoring weighs `PARTIAL` as 0.5; the rate here does not.)
- **Per-task gap.** For each task, its MET rate with the skill minus its MET rate without, in the bucket. Each task is one point. The report gives the mean over the tasks with a 95% t interval (tasks minus 1 degrees of freedom) and a 95% paired bootstrap interval (`lib/gap-stats.js`: the tasks resampled 10,000 times from a fixed seed, so the interval is the same on every machine). With 2 or 3 tasks the bootstrap interval is the range of the gaps, and the t interval can pass the limits of -100 and +100 points, so read the intervals of a batch with few tasks as rough.
- **Guard reading.** The guard bucket only: both MET rates, the per-task gap with its intervals, and `loss`, which is true when the 95% t interval of the per-task guard gap lies wholly below 0, the same rule that gives the `harm` label. It is decided on the unrounded upper end of the interval, so an end that prints as 0 can still be below it. With fewer than 2 tasks with a guard rate in both arms there is no interval, and `loss` is false. A drop in the pooled rates whose interval contains 0 is not a loss: it is within the noise between tasks.
- **No guard data.** A skill with no `generic` rule has no guard items, and its batches print "no guard data". So does a batch where no task counted.

The guard report reads the same tasks and seats as the task gap of reading B: a task with an answer that is not loaded or not eligible is left out, a seat counts with a valid judgment for both arms (each answer is judged on its own, and each arm's labels come from that arm's judgment), and a task counts with at least 2 such seats. Every task left out is listed with its reason. A valid judgment whose labels do not fit its checklist, or that names another seat or arm than the job it was read for, is listed as a problem and does not count. (The judge job already treats a file with another seat or arm as not current, so reading B meets such a file only when it changed after the plan was made; the guard report checks it when it reads.)

The guard result changes no label. Reading B uses every item of the checklist, whatever its bucket, so a skill that only adds style rules still raises B. The `value` and `format` figures are kept for later work, and no rule reads them.

## The readings report

`lib/readings-report.js` reads the stored judgments of a run on both scales and gives, for each skill and for each control, reading A (`outcome`) and reading B (`items`) of the same stored answers. It makes no call and writes no file.

- **Task gap.** The same gap the judge job uses (`taskGaps`): the mean over the counted seats of the score with the skill minus the score without, on the 1 to 5 scale. Each answer is judged on its own, so a seat has one judgment per arm. A task counts with at least 2 seats that gave a valid judgment for both arms and no answer that is not loaded or not eligible. Every task left out is listed with its reason.
- **Reading.** The mean of the counted task gaps with a 95% t interval (tasks minus 1 degrees of freedom), pooled over the skill's batches, and the same for each batch alone. With fewer than 2 counted tasks there is no interval.
- **Current judgments only.** A judgment is read only when the judge job counts it as current. A judgment file made from other inputs leaves its job pending; the coverage table counts it as stale and it is never read.
- **Exclusions.** A task in `bench/exclusions.json` is never read by A. B is never excluded, but its main figure is read over the tasks A reads, so the two compare like for like; `B_all` is B over every task.
- **Coverage.** The judge jobs of each reading are counted by state: done, pending, waiting, not loaded, not eligible, and other arm unusable (not judged, because the other arm's answer cannot be used). The counts add up to the number of jobs, and a job in any other state is refused.
- **Length ratio.** The mean of the with / without word counts per task, counted on the stored answers as written and not on the text the judges were shown, so a reader can see when one arm simply writes more. It is over every task of the skill that has both stored answers, whatever its state, so its task count can be larger than the counts of A and B.

The controls are cases whose right answer is known in advance. Their pass rules are kept in the code (`PASS_RULES`, dated), and the report writer added in a later PR will hold them in `report.json` and name their date in `report.md`:

| Control              | Pass rule                                                                                                                         |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `convention-control` | B's lower end is above 0, and A's interval contains 0.                                                                            |
| Dose ladder          | Read by A: D4 has the lowest mean gap, D0's interval contains 0, and the gap does not rise from D1 to D2 to D4, with D4 below D1. |

A control reading that cannot decide is `NOT RUN`, not a pass or a fail: one with fewer than 2 counted tasks, one that does not count every task of the control, and one with any judgment that is pending, waiting or stale. A control judged on some of its tasks therefore cannot pass. A run is trusted only when every control it includes passes; `controls_status` is `PASS`, `FAIL` (a control failed or was not run) or `NONE` (no control was read in the report, so not trusted either). The rules read the unrounded interval ends, so a lower end that prints as `+0.00` can still be above 0.

`readSkill` reads one skill from the judge jobs `planJudging` lists for each scale, `ladderDoses` matches a dose ladder's doses to their items (`fixture-d0`, ...), and `buildReadingsReport` puts the skills and the controls together. A later PR adds the report writer that turns the result into `report.md`.

## Labels and the report

`node scripts/bench/bench.js report --skills <a,b> [--run <id>] [--provider live|stub] [--config <file>] [--root <dir>]` reads the stored answers and judgments of a run, applies the label rules and writes `bench/out/<run-id>/report.json` and `report.md`. It makes no network, model or AWS call and spends nothing. It writes those two files in the run folder; while it reads, it builds and removes scratch copies of the arms in the system temp folder (the same step `plan` and the judge job use). It prints one JSON line (`{"report":"written",...,"labels":{...}}`; when the controls did not pass, `labels_published` is false and each label is `withheld (controls: FAIL)`, as in `report.md`) and exits 0 whenever the files are written, also for a `NO DATA` or `FAIL` report. Other exits: 64 for a usage error, which includes a text in the data too long for the redactor to scan (the message names the field, such as a warning that quotes a `target_section`, and nothing is written; an exclusion reason is at most 500 characters, so it is never that long); 66 when a file vanishes while it is read, as for `plan`; 70 for a bug in the benchmark; 74 when a file cannot be read or the report cannot be written. `--provider stub` reads a stub run's spend from its own ledger, and a stub report says `STUB DATA: not a measurement` at the top of `report.md` and has `"provider": "stub"` in `report.json` (`"live"` otherwise). It reads the judge jobs the judge job itself lists, so a judgment counts here exactly when the judge job counts it as current.

The `spend` part of `report.json` holds this run's spend and reservations (`run_spent_usd`, `run_reserved_usd`), the whole ledger's total and call count (`ledger_total_usd`, `ledger_calls`), this run's calls charged at their mean because the CLI reported no usable cost (`estimated_calls`, `estimated_usd`), this run's calls that ended before a model step started and were charged 0 (`unstarted_calls`), and the calls charged at their mean over the whole ledger, shared with other runs (`ledger_estimated_calls`, `ledger_estimated_usd`). It is null, with a warning, when the ledger cannot be read.

The two files are written through temporary files: each goes to a temporary file first, and the two renames follow. A write that fails before the renames (a full disk, a run folder that cannot be written, a folder where `report.md` should be) exits 74 with `cannot write file` and the path of the report file, leaves the previous `report.json` and `report.md` as they were and leaves no temporary file. A failure or a kill between the two renames can leave the new `report.json` beside the old `report.md`; run `report` again and both are replaced.

`lib/labels.js` gives each skill one label from reading A and reading B, pooled over its batches, checked in this order (the first match wins):

| Order | Label                              | Condition                                  |
| ----- | ---------------------------------- | ------------------------------------------ |
| 1     | `helps quality`                    | A's lower end is above 0.                  |
| 2     | `harm`                             | A's upper end is below 0.                  |
| 3     | `teaches conventions (human call)` | B's lower end is above 0 and A contains 0. |
| 4     | `no change`                        | Neither lower end is above 0.              |

A skill is `NO DATA` instead, with every reason listed, when a reading counts fewer than 12 of every 16 of its tasks (a task excluded from A is a task A does not count), when a judgment of either reading is stale, when a batch was not read (no judge job in it), when `plan` does not run the skill, or when A has no interval. A batch whose reading B waits for a refreshed baseline (`SKILL.md` or the batch changed after the rules were written) is still read by A: the skill is labeled from A alone, with B treated as having no interval, so it is `NO DATA` only when A contains 0, and the reason names the batch. The rules read the unrounded interval ends, so an end of exactly 0 is neither above nor below 0. The rules text is kept in the code (`LABEL_RULES`, dated) and printed in the report. A label is a reading of one run, not a keep or prune verdict, and the report says so at the top.

So that a reader sees why a skill has no label without opening its section, the label table of `report.md` has two columns that read what the readings already hold and add no judging. **With loaded (A)** is `<loaded> of <attempted>`: of the tasks reading A reads, how many had a with answer that loaded the skill. A with answer stored as not loaded never counts, whatever the judges would have said of it. A with answer that is missing or stale, or whose request-only checklist is, is not known to have loaded, so it is not counted as loaded; it is shown as `<loaded> of <attempted>, <n> unknown`. **No data because** is one short phrase for a `NO DATA` skill, the short form of the first reason in its list (`n/a` for a skill that has a label):

| Phrase                 | Meaning                                                                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `not read`             | `plan` does not run the skill, the skill could not be read, or a batch has no judge job.                                                                            |
| `not loaded`           | A reading counts too few tasks, and the tasks whose with answer never loaded the skill are enough to account for it: counting them would reach 12 of every 16.      |
| `judging not finished` | A reading counts too few tasks, and the tasks that still have a judgment to make or one that waits would reach 12 of every 16 once judged. Run the judge job again. |
| `too few tasks`        | A reading counts too few tasks for any other cause (an answer that is not eligible, a seat short of judgments), or A or B has fewer than 2 counted tasks.           |
| `stale judgments`      | A judgment of either reading was made from other inputs and is not read.                                                                                            |
| `rules stale`          | Reading B waits for a refreshed baseline, and A's interval contains 0, so A alone cannot give a label.                                                              |

`report.json` holds both per skill: `with_loaded` (`{ "loaded": n, "attempted": m, "unknown": u }`, null for a skill that could not be read) and `no_data_reason` (the phrase, null for a skill that has a label). `report.md` withholds `No data because` with the label when the controls fail, and shows `With loaded (A)` always, because it is a coverage figure.

Beside each label, and changing nothing: the pooled guard result (the per-task guard gaps of every batch with guard data, with a 95% t interval, and `loss` when any batch has one) and `a_batches_agree`, true when A's mean gap has the same sign in every batch (null with one batch).

Each skill also gets a suggested verdict, read from the same pooled readings as the label. It is a suggestion for the maintainer, who makes the final call. "Mean" is the pooled mean gap, and the first match wins:

| Order | Suggested verdict | Condition                                                |
| ----- | ----------------- | -------------------------------------------------------- |
| 1     | `keep`            | A's lower end is above 0.                                |
| 2     | `prune`           | A's upper end is below 0.                                |
| 3     | `lean keep`       | A's mean is -0.10 or more and B's mean is +0.50 or more. |
| 4     | `lean prune`      | A's mean is -0.10 or less, or B's mean is under +0.30.   |
| 5     | `close call`      | Anything else.                                           |

A `NO DATA` skill gets `no data`. The cut points -0.10, +0.30 and +0.50 are a maintainer's choice, not a statistical test. Each verdict comes with one action: a `prune` or `lean prune` with B's mean at +0.50 or more says to fix the rules that cost task quality, or prune, because the answers follow the skill but the task result is worse. The rules text is kept in the code (`VERDICT_RULES`, dated) and printed in the report. `report.md` shows the skills under each verdict before the labels, a verdict column in the label table, and the verdict with its action in each skill's section; `report.json` holds `verdict`, `verdict_why` and `verdict_action` per skill. The verdicts are withheld from `report.md` exactly when the labels are.

`lib/report.js` builds the summary and the markdown. Each answer is judged on its own, so a seat gives a task one judgment per arm; these figures read a seat's two judgments together, and a seat counts only with a valid judgment for both arms. Per skill and reading it adds:

- **Seats agree.** How many counted tasks had every counted seat vote the same way: `WITH` when the seat scored the with answer higher, `WITHOUT` when lower, `TIE` when the same.
- **Item losses** (reading B). The rules checklist items where a seat gave the with answer a lower label than the without answer more often than a higher one, worst first.

A skill's task bank can have been trimmed (see Trimming easy tasks), which changes what its readings are made of. When the skill's task files carry `trims`, its section in `report.md` has one line, `- Trims: run <id> on <date> dropped <n> tasks (threshold <t>, at least <m> per batch)`, with one such phrase for each trim, oldest first and separated by `;` (trims of one day keep the order the task files list them in); the entries one trim wrote in several batches are one trim. `report.json` holds the same as `trims` per skill: `[{ run_id, date, threshold, min_per_batch, dropped: { <batch>: [task ids] } }]`, an empty list when there are none. No `trims` can mean the bank was never trimmed, or was trimmed before the history was recorded.

The label entries in `report.json` (`A`, `B`, `B_all`) hold the printed interval (`t_interval`, 4 decimals) and the unrounded one the rules read (`t_interval_exact`). The `why` of a label prints an interval end with 2 decimals, or with 2 significant digits when the end is not 0 but would print as `+0.00` or `-0.00`. The coverage line of each reading in `report.md` lists every judgment state, `other arm unusable` included, so the counts add up to the expected judgments.

`convention-control` is read as a control, never labeled; its pass rule comes from the readings report. When a control fails or is not run, the report prints `controls: FAIL` at the top and withholds the labels from `report.md`; `report.json` keeps them with `labels_published: false`. `convention-control` and the dose ladder are also read when `--skills` leaves them out, provided the run folder holds a stored answer, checklist or judgment of the control (of one of the ladder's items `fixture-d0`, ... for the ladder): a control that failed in the run cannot be hidden by the command line. The report then carries a warning that the control was read from the run and not named in `--skills`. If the run holds data of the ladder and the ladder file fails its audit, is missing or is not JSON, `report` stops with a usage error (exit 64) and writes nothing, as it does when `--skills` names the ladder. A ladder file that cannot be read gives no item names, so the run is then judged by the names of its folders: a stored checklist or outcome judgment under a folder named `fixture-d` followed by digits counts as ladder data. A run with no such folder is reported as before, with the ladder left out. A report that reads no control prints `Controls: NONE` ("no control was read in this report", not trusted) and shows its labels. Every free-text field is put on one line, with `<` and the `](` of a link escaped so that a viewer loads no image or HTML from a record, and both files are redacted before they are written: `report.md` as text, `report.json` string by string (keys too), so a quote written as `\"` in JSON cannot hide a secret. A checklist item in a table cell is redacted before it is cut to 110 characters, so a cut cannot leave the front half of a secret. `tests/fixtures/bench/report.expected.txt` holds the markdown of a fixture report, and `stub-run.test.js` runs the stubbed loop down to a labeled report, compared with `tests/fixtures/bench/stub-run.report.expected.txt`.

## Controls

A control is a case whose right answer is known in advance. Include both in a run before trusting its labels; their pass rules are in the readings report above. The controls belong to the benchmark, so they live under `scripts/bench/` and no installer ships them:

| Control              | Files                                                                                                                | Select with                   |
| -------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `convention-control` | `scripts/bench/skills/convention-control/SKILL.md`, and its baseline in `scripts/bench/controls/convention-control/` | `--skills convention-control` |
| Dose ladder          | `scripts/bench/controls/dose-ladder-v1.json`                                                                         | `--skills dose-ladder`        |

`convention-control` is a skill of five arbitrary, harmless conventions (an opening word, a summary heading, a closing line, a bullet marker, a date style) and one guard rule about keeping the request's own names, figures and dates as given. No request names a convention, so only a model that has the skill follows them. The conventions are written to cost an answer nothing: each one only chooses a spelling, and the skill says so, so none adds, drops or shortens a fact, sets a length, or decides whether an answer adds a placeholder, a worked-out date or a remark to the requester. The guard rule once told the writer to use no placeholders, and no `with` answer in five runs had one, against 17 of 40 `without` answers. In `nat-1` the control then failed its pass rule (reading A -0.17 [-0.31, -0.02]). The current wording replaces it; the pass rule is unchanged. Its baseline has one batch of 8 tasks, named after the control, in the same formats as any baseline, and it always runs under `k-developer`. `plan`, `next`, the jobs and `report` run it like a skill (subject runs and both readings); the report reads it as a control and never labels it. It does not appear in the list of skills with a baseline.

The folder `scripts/bench/skills/` holds the controls and nothing else. A folder there that has a `SKILL.md` but is not a control (the list is fixed in `layout.js`) stops the jobs that build the arms with an error that names it, because the arms would install it in place of the skill of the same name.

The dose ladder has authored answers, so it has no subject runs and no rules checklist. `next --skills dose-ladder` names only the two reading A jobs, `checklists` and `judge --scale outcome`, with the ladder's items (`fixture-d0`, `fixture-d1`, `fixture-d2`, `fixture-d4`) and `--ladder scripts/bench/controls/dose-ladder-v1.json`; the judge job takes the answers from the ladder itself. `report --skills dose-ladder` reads each dose by A and applies the ladder's pass rule. The ladder must pass its audit, or `next` and `report` exit 64 with a usage error.

A control counts only through judgments that are current for today's judge prompt, judges, checklist and answers, so a control whose judgments are stale or missing is `NOT RUN`, never a pass. A live run of both controls costs about $12 at the means of the cost profile, with an upper estimate (p90) of about $21, so `max_usd` must be at least 21 to run both in one run; start it by hand:

```sh
node scripts/bench/bench.js next --skills convention-control,dose-ladder --run controls --max-usd 21
```

Run the command it prints, call `next` again until it prints `done`, then run `report` with the same `--skills` and `--run`.

## Trimming easy tasks

Easy tasks leave the task bank for good. A task whose answer scores near the top of the 1 to 5 scale both without and with the skill leaves almost no room for a gain, and every later run still pays to answer and judge it. The rule reads both arms: a task is dropped only when its without-arm reading A mean and its with-arm reading A mean are both at or above the threshold (4.8 by default). A task that is easy without the skill but scores lower with it stays, because the skill may be hurting there and a later run should keep measuring that. A task with no counted with-arm judgment is never dropped. After each trusted run, run `trim` on that run:

```sh
node scripts/bench/bench.js trim --run <run-id> [--skills a,b] [--threshold 4.8] [--min-per-batch 5] [--dry-run] [--list-kept]
```

| Flag                  | Default                   | Meaning                                                                                                                                                                                            |
| --------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--run <id>`          | required                  | The run whose stored judgments say which tasks are easy.                                                                                                                                           |
| `--skills <a,b>`      | every skill of the report | Only these skills are trimmed. Each must be a skill the run's report measured; a control (`convention-control`, `dose-ladder`) is refused, because the controls are never trimmed.                 |
| `--threshold <n>`     | 4.8                       | A task is easy when the mean reading A score of its `without` answers and the mean of its `with` answers, each over the counted seats, are both at least `n` (1 to 5). A mean of exactly 4.8 goes. |
| `--min-per-batch <n>` | 5                         | A batch keeps at least `n` tasks, 5 or more (the format minimum). When fewer would stay, the easy tasks with the lowest means (the lower of the two arms) stay.                                    |
| `--dry-run`           | off                       | Prints the decisions and writes nothing.                                                                                                                                                           |
| `--list-kept`         | off                       | Adds `kept_ids`, the ids of the tasks that stay, to each batch of the printed line. The line is long for many skills.                                                                              |

`trim` reads the same stored judgments `report` reads (the reading A judge jobs, counted the same way) and drops each easy task from `bench/baselines/<skill>/tasks-<batch>.json` and from its `.buckets.json`. A task with no counted reading A judgment, such as an excluded one, is never dropped. It writes each file through a temporary file and a rename, rewrites `MANIFEST.json`, runs the manifest check and prints one JSON line: for each skill and batch the number of tasks `kept` (and with `--list-kept` their ids as `kept_ids`), the `dropped` tasks (id, `without_mean` and `with_mean`) and the `restored` ones (easy tasks kept to reach the minimum). A batch whose dropped tasks held the last checklist item of a rule also has `rules_emptied`, the ids of those rules: reading B pools the batches of a skill, so a rule that another batch still has items for is read from there. It spends nothing and calls no model.

Each task file `trim` rewrites also gains an entry in its optional `trims` list (see the task file format above): the run id, the threshold and minimum it used, the date and the ids of the tasks it dropped from that batch. The entry goes into the same temporary-file write, the same rename and the same manifest refresh as the task files, so the history and the tasks cannot disagree. A batch the trim leaves alone gets no entry, and `--dry-run` records nothing. `report` reads the entries back, so a skill's section says which trims its task bank went through; the baselines trimmed before the field existed have no entries and show no line.

If a write fails part way (a full disk, for example), the files already replaced are written back one at a time from their old text and the error is the one that came first (exit 74). A file that could not be put back is named on a second `error:` line after the I/O error, and `git checkout -- bench/baselines` repairs it. The same command repairs the baselines after a `trim` that was killed (SIGINT or SIGKILL) between two renames, which nothing handles.

It refuses with exit 64, and writes nothing, when:

- the run has no `report.json`, or the report is of a stub run;
- the run is not trusted: `controls_status` in its report is not `PASS`;
- the report is stale: the judgments on disk now give other coverage, per-batch readings or controls than the report holds (run `report` again). Right after a trim the baselines have fewer tasks than the report counted, and the message says that the run was trimmed already: a second trim of the same run finds nothing new, so there is nothing to repeat;
- a skill's reading A counts fewer than 12 of every 16 of its tasks;
- the trim would leave a rule of a skill without a checklist item in any of its batches, so reading B could not read it (raise `--threshold`, or leave that skill out of `--skills`);
- a task, bucket or manifest file was edited after the plan was made. `trim` compares each file with the text it planned from just before it replaces the file, and writes nothing when one differs. That narrows the window to the moment between the comparison and the renames; it is not a lock, so do not edit baselines while `trim` runs.

It refuses with exit 1 when `bench/baselines/` does not match `MANIFEST.json` before the command starts, because rewriting the manifest would approve a change nobody reviewed. Commit the trimmed files and the new manifest together; a baseline change is a change to what every later run is measured against.

## The Crew workflow

`scripts/bench/workflows/skill-benchmark.py` runs the Quickstart loop in [Kiro Crew](../../docs/guides/kiro-crew-integration.md). Launch it with Crew's workflow tool, with the file's text as the source and these inputs as its args. An input with any other name is refused, so a misspelt limit never falls back to its default:

| Input         | Default   | Meaning                                                                                                                                                                                                                        |
| ------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `repo`        | required  | The absolute path of this checkout. Letters, digits and `/._-@+=,:` only.                                                                                                                                                      |
| `skills`      | required  | The skills, as a list or a comma string. The controls are named the same way.                                                                                                                                                  |
| `max_usd`     | 50        | This run's spend limit, at most 2 decimals. Passed to every `next`, and through the command `next` prints, to every job.                                                                                                       |
| `max_minutes` | 50        | This run's time limit, whole minutes from 1 to 55 (Crew ends a run after 60 minutes by default; a host that sets a lower limit ends it sooner, so set `max_minutes` below it). Passed to every `next` with the run start time. |
| `run`         | `default` | The run id.                                                                                                                                                                                                                    |
| `provider`    | `live`    | `stub` runs with no model call, in a run named `stub` or `stub-<name>`.                                                                                                                                                        |

Each step is one agent call that runs one command in `repo` and copies the fields of the JSON line it prints:

1. `next --skills ... --run ... --max-usd ... --max-minutes ... --started-at ...`, where the start time is the workflow run's own start (`ctx.now`).
2. When `next` names a job, the workflow checks the command: it must be `node scripts/bench/job.js <job>` with plain arguments that carry this run's `--run` and `--max-usd`, exactly one `--skills` list that names this run's skills (the dose ladder's own items may be added next to a `--ladder` pair), and `--provider stub` if and only if `provider` is `stub`. The driver refuses a live job in a stub run and a stub job outside one as well. It then starts the same arguments with `launch.js`, which runs the job detached and, for a step that is retried, returns the running job instead of starting a second one.
3. It waits for the job's process to end, at most 10 minutes per agent call and never past `max_minutes`, then reads the job's last log line. A job that exits 0 sends it back to step 1.
4. When the loop ends for any reason but FAILED, it runs `report`. The loop makes at most 12 passes.

| Status    | When                                                                                                                                                                                                                                                                 | What to do                                                   |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `OK`      | `next` says `done` and the report is written with its labels published. The reason names the controls status and the labels. A stub run says its answers are made up.                                                                                                | Read `report.md`.                                            |
| `STOP`    | `next` stops for spend, for another refusal, or for time before any job ran, a job exits 1, 4 to 9 or 10, the launcher refuses the launch (exit 1 with its reason), or a control failed or was not run (kind `controls`: the labels are withheld, read `report.md`). | Read the reason; raise a limit or fix the cause, then rerun. |
| `RUNNING` | `max_minutes` is reached after a job ran in this run (`next` stops for time), or a job still runs detached when the limit is hit.                                                                                                                                    | Rerun with the same inputs. Nothing is started twice.        |
| `PARTIAL` | A job exits 3, or `next` says `done` with a judgment the provider blocks for good.                                                                                                                                                                                   | Rerun to try the failed calls again; the report names them.  |
| `FAILED`  | A bad input, a step with no usable reply, a command that is not the job script, or another exit code.                                                                                                                                                                | Read the reason. No report is written.                       |

Each stop prints a `STOP <kind>: <reason>` line to the run's log and returns it as the reason. Finished work stays on disk. The workflow adds no limit of its own: the limits are the driver's, and the spend ledger refuses any call past one. It reads no credential and names no AWS profile; each job exports its own credentials from `aws_profile`.

The script uses only what the Crew sandbox allows: no import, a fixed set of builtins and no `str.format`. `tests/scripts/bench/crew-workflow.test.js` runs it against a stub `ctx` (`tests/scripts/bench/workflow-stub.py`) with the same builtins, and runs the Quickstart loop with the stub provider. The workflow tests need `python3` and skip without it.

## Tests

`npm run test:bench` runs every test in `tests/scripts/bench/`. CI splits them in two. `make bench-check` runs the tests that use the committed fixtures and the committed `bench/baselines/` only, among them the hash check against `MANIFEST.json` and the credential, home-path and 12-digit-number scan of the baselines (`baselines-manifest.test.js`), and a failure fails the PR. That test reads no `agents/` or `skills/` file, so a removed or renamed skill cannot fail it. `make bench-live-check` runs the tests that read the real `agents/` and `skills/` (`baselines-committed.test.js`, which also holds the per-skill format and `SKILL.md` checks, and `real-agent-specs.test.js`). Other PRs change those files on their own, so a failure there is a warning on the PR, not a failed check. The PR that renames or removes a skill, or rewords an agent prompt, fixes the baselines or the list the failing test names (for example `REFUSED_REAL_PAIRS`, `SKILLS_WITH_REFUSED_AGENT`), or a follow-up does.

## Not built yet

`plan` prices the dose ladder (see Running `plan`), but the plan `next` checks is of the skills only. Before it names a ladder job, `next` checks the limits the job and the ledger enforce: the job's upper estimate (p90) on top of this run's spend and reservations must fit `max_usd`, and on top of the ledger's total and reservations `total_cap_usd`, with a figure at exactly a limit allowed; otherwise `next` answers `stop` with kind `spend`. A ledger that cannot be parsed is a `refused` stop; one that exists but cannot be opened ends the command with exit 74. The ledger still refuses every call past a limit.
