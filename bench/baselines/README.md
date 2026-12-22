# Frozen baselines for the quick check

33 baselines were copied from Michael Lin's `bench/baselines/` (pull requests #268 to #271, commit `33b385f9`), same repository, Apache-2.0, byte-identical to his. On 2026-11-29 five pilot baselines the owner signed off (`../baseline-signoffs.json`) replaced two of them (`design-quality-check`, `doc-accuracy-analyzer`) and added three (`adversarial-design-review`, `threat-modeling`, `verification`): 36 folders now, 31 of them his. His other two, `asana-sprint-planning` and `adr-generator`, were retired on 2026-11-24 (owner decision, DEBT K-7): both skills were folded into others (`sprint-planning`, `decision-writing`), so their old tasks no longer test a skill; the merged skills get fresh baselines in the next approved baseline run. `MANIFEST.json` holds his hashes for them, plus one cap field, `identities`.

On 2026-12-07 21 more folders came in from Michael Lin's skill-benchmark branch (his pull request #485, merge `8a149cf00`): `about-konductor`, `adversarial-code-review-pass-schema`, `adversarial-code-review-pass-security`, `agents-md-authoring`, `architecture-advisor`, `architecture-diagram-generation`, `argumentation-reference`, `backend-development`, `backend-review`, `constraints`, `decision-writing`, `dynamodb-design`, `git-merge`, `git-workflow`, `humanize-writing`, `non-functional-requirements`, `smithy-modeling`, `smithy-validation`, `status-reporting`, `system-design-patterns`, `ui-text-validation`. His folders for `adversarial-design-review` and `threat-modeling` were not taken: the signed pilot folders here match main and stay. All 21 are **stale and unsigned**: their `skill_md_sha256` differs from `skills/<name>/SKILL.md` on `origin/main` (checked 2026-12-07), and none has an entry in `../baseline-signoffs.json`, a `source` or a `selection.json`. Staleness is read from the hash (no flag is stored), so `plan` and `cap keep-prune` give NO DATA for them, and a paid run refuses them without a sign-off. They are copies for reference until a person re-freezes each one (DEBT D-428).

Each skill folder has `rules.json` (the skill's rules and the hash of the SKILL.md they came from) and two batches of 8 tasks (`tasks-<batch>.json`, with `.buckets.json` sidecars). A folder may also have `kept-<batch>.json`, which records each trim of the batch as the task ids it kept (the tasks file keeps the full set; `cap/keptbank.js` rebuilds either bank). A folder may also have `selection.json`, the requests for the selection test (`cap select`): at least 3 that should load the skill and 3 that should not, none naming it. None of the 35 has one yet; each is drafted and checked as the baseline rule in design 20.10 says.

## Adding a baseline

A new or rewritten baseline comes from a draft folder (`../baseline-drafts/`, made by `cap skill-author`). The owner signs the draft's exact bytes (`cap baseline-sign`, recorded in `../baseline-signoffs.json`), then `cap baseline-freeze` copies it here and merges its manifest entries. A paid `cap keep-prune --provider kiro` run checks that sign-off against the bytes here, so a baseline edited after its sign-off does not run paid. See `../baseline-drafts/README.md`.

## The check before every run

`cap/baselineverify.js` is his baseline verifier, ported. `cap keep-prune` runs it on the whole folder before it reads any baseline, and one problem anywhere refuses every run. It checks:

- only skill folders, `MANIFEST.json` and this README are here, and each file is `rules.json`, `selection.json`, `tasks-<batch>.json`, `tasks-<batch>.buckets.json` or `kept-<batch>.json`;
- every file (`selection.json` included) is listed in the manifest with its hash, and every listed file exists;
- every file passes its format (`cap/baselineformats.js`) and agrees with the others: skill and batch names, rule ids, buckets, and the quotes of a current `rules.json` against `SKILL.md`;
- no file holds credential-shaped text, a home-directory path or a real-looking account number;
- a JSON file never repeats a key (`cap/checkedjson.js`);
- every baseline's skill exists in the tree, or `identities` maps it.

A task file whose `rules_sha256` differs from `rules.json` is stale, not broken: its reading B waits.

A task that plants a secret stores a placeholder, `{{FAKE_SECRET:stripe_test}}` (or `{{FAKE_SECRET:<kind>:<label>}}`),
never a key. The bench swaps it for a fake key only in the text it hands the agent and the judges
(`core/fake-secrets.js`), so the file, its sign-off and its task hash hold the placeholder, and GitHub push protection
has nothing to block. The writers' gate refuses a key, and `runner/test/secret-shapes-lint.test.js` fails on any new
key-shaped text under `bench/`.

(`cap/baseline.js` is something else: the audit-lint ratchet.)

## Fresh or stale

A baseline is fresh only when the whole loaded unit is unchanged (`cap/subjectunit.js`). The unit is `SKILL.md`, every other file in the skill folder except `evals/`, and every file of another skill that `SKILL.md` names. A stale or unmapped baseline gives NO DATA, with the reason named.

The skills whose `rules.json` hash no longer matches `skills/<skill>/SKILL.md` are listed in `bench/runner/test/baselines-stale-allow.json`; `baselines-stale.test.js` fails when a skill turns stale and is not listed, and when a listed skill is fresh again, so the list only shrinks (48 skills on 2026-12-18). `baselines-account-leak.test.js` reads every task prompt of the store, iam-policy-design by name, and fails on a 12-digit AWS account number other than the documentation example ids 123456789012, 111122223333 and 444455556666 (`cap/baselineverify.js accountNumbersIn`; the verifier's file scan uses the same rule).

His baselines hashed `SKILL.md` only (legacy). A legacy baseline is fresh only when `SKILL.md` is byte-identical and the unit is still `SKILL.md` alone. On the head that merged main on 2026-11-18 (`e5fa114c`, 80 skills), 1 of 35 is fresh (`frontend-review`) and 32 are stale, because main edited their skills. `asana-sprint-planning` was folded into `sprint-planning`, and `dynamodb-validation` was removed in #219. 47 skills have no baseline. Do not refresh stale baselines in place: a person writes and reviews new ones.

## Provenance fields for new baselines

- `rules.json` `source`: `commit` and `tree` (the Git commit and the skill folder's tree the rules were written from), and `subject` (the unit's `sha256`, `paths` and `unresolved` names).
- `MANIFEST.json` `sources.<skill>`: the same `commit`, `tree` and `subject_sha256`. The two must agree.
- `MANIFEST.json` `identities.<old name>`: `replaced_by`, `how` (`renamed` or `folded`), a `note`, and `migration` (`approved_by`, `date`, `note`). Until a person fills `approved_by` and `date`, the old name is NO DATA. Even after that, the old rules do not match the new unit, so the record stays stale until new rules and tasks are frozen. A skill removed with no successor in the tree has `how` `removed`, `replaced_by` null and a `note` saying where its job went; `cap keep-prune` and `cap select` refuse that name with the note, and every other baseline still runs.
