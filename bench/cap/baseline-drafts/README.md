# Draft skill baselines (not frozen)

These are the five pilot baselines of the skill keep-or-prune restart (2026-11-28, DEBT K-1): `adversarial-design-review`, `design-quality-check`, `doc-accuracy-analyzer`, `threat-modeling` and `verification`. Each folder has the same files as a frozen baseline in `../baselines/`: `rules.json` (rules quoted from today's `SKILL.md`, with `source`), two batches of 8 tasks with their `.buckets.json`, and `selection.json` (5 requests that should load the skill and 5 near misses that should not, taken from `bench/skill-evals/skills/<name>/queries.json`).

A run reads this folder only when told to: `cap select --baselines bench/cap/baseline-drafts` and `cap keep-prune --baselines bench/cap/baseline-drafts` run the stub on a draft and write its selection tasks (`--write-tasks`). Every such result is labelled draft and can never open the whole-skill call, and a paid keep-prune run refuses this folder.

Status 2026-11-29: the owner approved all five in chat and Mate recorded it with `cap baseline-sign` (`bench/cap/baseline-signoffs.json`); `cap baseline-freeze` moved them into `../baselines/`. They stay here as the author tool wrote them, and `kp-pilot-drafts.test.js` checks the frozen copies are the signed bytes. The second-family check is still owed.

A draft moves to `../baselines/` when a person who did not write it signs it off (workspace `reports/skill-baselines-pilot-2026-11-28.md`). The second-family check of its tasks (step A of the stage 1 plan) can follow. The two steps (D-306, both free):

1. The owner reads the draft and signs its exact bytes: `node bench/runner/bench.js cap baseline-sign --from bench/cap/baseline-drafts --skill NAME` prints the files and their digest; adding `--by NAME --yes` records the sign-off in `../baseline-signoffs.json`.
2. `node bench/runner/bench.js cap baseline-freeze --from bench/cap/baseline-drafts --skill NAME` copies the folder into `../baselines/` (replacing an old baseline of the skill) and merges its `MANIFEST.json` entries. It refuses without a sign-off of the current bytes, so a draft rebuilt after signing needs a new sign-off. The draft stays here as the author tool wrote it.

Who wrote them: one Claude worker, by hand, with no model call. That makes them single-family drafts, so the second-family check is still owed (`cap skill-author --from-source FILE --review-only`, 2 paid calls a skill).

How they are made: never edit these files. Edit the skill's source in `../skill-sources/<skill>.json`, then run `node bench/runner/bench.js cap skill-author --skill NAME --from-source bench/cap/skill-sources/NAME.json`, which writes the folder and this `MANIFEST.json` and runs the verifier. The paid author writes the same files from its own source (design: `bench/docs/history/skill-author-design-2026-11-28.md`).

The check: `node --test bench/runner/test/kp-pilot-drafts.test.js` runs the frozen-baseline verifier (`cap/baselineverify.js`) on this folder and checks each draft matches its source.
