// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `cap` (B-016). Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js cap list [--base REF] [--cap ID,ID] [--kind skill|agent|sop|context] [--all] [--init] [--json]
       [--repo-root DIR] [--bench-dir DIR] [--extra-tasks DIR,DIR]
       (registry plus a scan of the capabilities at --base (default v1.2.0): owner, agents that reach each, tasks, trigger
       queries, gaps. --init prints skeleton registry entries for unregistered capabilities and writes nothing. No credits)
  node bench/runner/bench.js cap audit [--base REF] [--harness kiro-cli|opencode|both] [--out DIR] [--public] [--json] [--update-baseline [--force]]
       [--cap ID,ID] [--kind skill|agent|sop|context] [--all] [--repo-root DIR] [--bench-dir DIR] [--extra-tasks DIR,DIR]
       (static checks, no model: description lint, bytes, near duplicates, reachability, inbound references, startup bytes,
       task coverage, leakage, registry validity; writes cap-audit.md and cap-audit.json; exit 1 on any error finding.
       --public also scans registry text, task prompts and docs for internal markers. --base takes a ref, dir:PATH or an arm spec.
       Lint checks: name equals directory and is kebab-case, third-person description, SKILL.md length, links, orphan and too-deep reference files,
       frontmatter keys, a When to Use section that repeats the description, blocks copied between skills. If bench/capabilities/audit-baseline.json
       exists, only listed lint findings are tolerated: a new finding fails, and so does a listed one that no longer occurs. --update-baseline writes
       the file (all findings if absent; afterwards it only removes stale waivers, adding needs --force); it is never run for you)
  node bench/runner/bench.js cap variant --scratch DIR [--base REF] [--drop ID,ID] [--replace ID=FILE] [--overlay ID=DIR] [--add ID=FILE --to-agent A,B]
       [--preset skills-only|bare|noskills] [--hook list|nudge|filler] [--as-is] [--verify] [--force] [--acting-agent A] [--agent-engine v2|v3] [--cache DIR] [--cargo-target DIR]
       [--cargo-online] [--repo-root DIR] [--bench-dir DIR] [--json]
       (builds a dir: arm from git archive of the base ref with the capability dropped, replaced or added, and prints the arm string for the run command.
       --overlay skill:NAME=DIR replaces SKILL.md and adds references/** and scripts/** from DIR in one step (a section moved out of a skill); it never overwrites a base file.
       --hook list adds a userPromptSubmit hook to konductor that prints every skill name and a line to check the list and load a matching
       skill before starting (design A, no matching, under 3,000 bytes); --hook nudge prints the 3 skills whose trigger lines best match the
       request (design B, a local matcher, not run: a documented negative result); --hook filler prints neutral text the size of the list, the control.
       --verify builds it and trial-installs it with a scratch HOME. Exit 2 when the capability is not reachable at startup, unless --force)
  node bench/runner/bench.js cap plan --mode lift|trigger|improve --cap ID [--base REF] [--reps N] [--tasks id,id] [--budget-credits X]
       [--vanilla] [--allow-regex] [--force] [--candidate FILE] [--acting-agent A] [--agent-engine v2|v3] [--scratch DIR] [--seed N]
       [--repo-root DIR] [--bench-dir DIR] [--extra-tasks DIR,DIR] [--json] [--profile quick|detailed]
       (prints the variant, run, contrast, judge and report commands and a credit estimate; runs nothing. Refuses regex-only lift tasks
       without --allow-regex, and refuses to guess credits without observed figures unless --budget-credits is given or --profile is.
       --profile sets the replicates and the profile flag on the printed commands. With detailed, a skill plan also prints the scenario and known-answer
       controls steps and warns when it has fewer than 8 tasks. With a profile the printed run has no budget unless you pass --budget-credits)
  node bench/runner/bench.js cap draft --cap ID,ID [--n 24] [--model M] [--out DIR] [--base REF] [--model-cmd CMD] [--isolate auto|unshare|sandbox-exec|none]
       [--kiro-bin PATH] [--kiro-sha HEX] [--auth-db FILE] [--hide DIR,DIR] [--repo-root DIR] [--bench-dir DIR]
       (one tool-less model call per capability, in a scratch HOME and an empty directory: candidate trigger queries (about half should load,
       half should not, at least half of those near misses of a similar capability), task ideas and, for a SOP, its declared output sections.
       Writes DIR/drafts/<id>.json and .md for human review; assigns no splits; never writes into the repository. Costs credits)
  node bench/runner/bench.js cap import --from FILE --cap ID [--n 24] [--out DIR] [--repo-root DIR] [--bench-dir DIR]
       (reads a skill-creator style JSON array of { query, should_trigger } into the same draft format; should_trigger true is expect load, false is none)
  node bench/runner/bench.js cap scenarios --cap ID,ID [--mode lift|trigger] [--n N] [--seed-queries FILE] [--model M] [--model-cmd CMD] [--out DIR] [--base REF] (--budget-credits N | --dry-run)
       [--isolate auto|unshare|sandbox-exec|none] [--kiro-bin PATH] [--kiro-sha HEX] [--auth-db FILE] [--hide DIR,DIR] [--repo-root DIR] [--bench-dir DIR]
       (drafts 8 to 30 task scenarios for each skill, at least three quarters where the skill should help and at least one where it should change nothing,
       one tool-less model call per skill in a scratch HOME. Writes DIR/scenarios/<id>.json and .md for human review and never writes into the repository.
       --dry-run writes only the prompt, calls no model, needs no login and spends no credits. --mode trigger instead drafts --n (8 to 10, default 10)
       tasks that should make the agent load the skill on its own, in varied phrasings that never name it, and as many near misses that share its words
       but belong elsewhere (skill-creator's should-trigger and should-not-trigger method), into DIR/scenarios/<id>.trigger.json and .md, with a queries view
       that cap trigger reads as its query file. --seed-queries FILE seeds it with a skill-creator eval set or a cap draft file for that one skill)
  node bench/runner/bench.js cap forced-prefix --cap skill:NAME|sop:NAME|agent:NAME [--harness kiro-cli|opencode] [--out DIR] [--base REF] [--repo-root DIR] [--bench-dir DIR]
       (free: writes the forced-load instruction for one skill and harness, to pass with run's arm prefix option to a forced arm and its A/A repeat in a run of their own)
  node bench/runner/bench.js cap nudge-preview --tree DIR --tasks id,id --extra-tasks DIR,DIR [--json]
       (free: what a built nudge arm prints for each task, with the rank-1 margin, for a person's leak check)
  node bench/runner/bench.js cap nudge-check --run DIR,DIR [--json]
       (free: per finished run, whether the hook text reached the agent, the skills loaded, those loaded in full and the preview-only loads;
       exit 1 when a hook arm ran without its hook text; a cell that never started, budget skipped or with no stream and no session, is "not run", never a miss;
       an error whose last interrupted shell call is a kill and whose kiro-cli exited on SIGTERM is "agent self-kill")
  node bench/runner/bench.js cap keep-prune --skill NAME --run stub-ID [--out DIR] [--depth quick|deep|both] [--provider stub] [--subject-model ID] [--judges A,B,C] [--replicates N] [--rejudge] [--selection FILE] [--baselines DIR] [--repo-root DIR] [--json]
  node bench/runner/bench.js cap keep-prune --skill NAME|--skill-from PATH|URL@COMMIT --provider kiro --run ID --cap N --ledger FILE --work DIR [--depth quick] [--subject-model ID] [--judges A,B,C] [--baselines DIR] [--signoffs FILE] [--selection FILE] [--out DIR] [--kiro-bin PATH] [--kiro-sha HEX] [--auth-db PATH] [--repo-root DIR] [--controls-only] [--dry-run]
  node bench/runner/bench.js cap select --skill NAME (--run stub-ID [--reps N] [--stub-behaviour always|never|correct|fake] | --from-run DIR | --write-tasks DIR [--fixture NAME]) [--requests FILE] [--baselines DIR] [--usage-runs DIR,DIR] [--neighbours FILE] [--out DIR] [--repo-root DIR] [--json]
  node bench/runner/bench.js cap baseline-sign --from DIR --skill NAME [--by NAME --yes] [--from-label TEXT] [--signoffs FILE] [--repo-root DIR] [--against REF]
  node bench/runner/bench.js cap baseline-freeze --from DIR --skill NAME [--to DIR] [--signoffs FILE] [--repo-root DIR] [--against REF] [--vote-file FILE] [--dry-run]
  node bench/runner/bench.js cap baseline-status [--against REF] [--dir DIR] [--repo-root DIR] [--json]   (free: how many frozen skill baselines are fresh against the skills/ of REF)
       (the keep-or-prune check at a quick and a deep depth under Michael Lin's copied rules; writes DIR/<run>/records/NAME.json with both verdicts side by side. Free on the stub;
       the kiro provider is paid (quick depth, every call counted at 15 credits against the cap, a frozen baseline signed off for its bytes; its dry run is free and prints the call count).
       A baselines folder other than bench/baselines is a draft, and its results are labelled draft. baseline-sign records the owner's sign-off of a draft folder's exact bytes; baseline-freeze
       moves a signed draft into bench/baselines and merges its MANIFEST.json, and refuses without that sign-off or when the frozen MANIFEST.json does not
       match its files; it puts the folder back on a failed write, records the SKILL.md, rules, task and vote file hashes with the sign-off, and a dry
       run checks it all and writes nothing (from konductor #676). Both free)
  node bench/runner/bench.js cap units [--kind agent|sop|context] [--coverage FILE] [--out FILE] [--repo-root DIR] [--json] [--list] [--sections] [--unit NAME] [--drop-piece ID]
  node bench/runner/bench.js cap unit-stage --kind agent|sop|context --unit NAME --run stub-ID [--out DIR] [--provider stub] [--delegation FILE] [--repo-root DIR]
  node bench/runner/bench.js cap unit-stage --kind agent|sop|context --unit NAME --provider kiro --run ID --cap N --ledger FILE --work DIR [--depth quick] [--model M] [--judges A,B,C] [--baselines DIR] [--controls-only] [--role-line] [--out DIR] [--kiro-bin PATH] [--kiro-sha HEX] [--auth-db PATH] [--repo-root DIR] [--dry-run]
       (PAID: the same stage on the kiro provider, quick depth only, one-turn kiro-cli calls with no tools; the ledger is read before every call at the larger of
       15 and its real credits and a call is refused past --cap; the baseline (in --baselines, default bench/cap/unit-baselines) must be fresh and signed off
       (source.signedOffBy); a rerun of the same --run resumes and pays only calls not saved yet. --controls-only runs the two controls and not the
       unit. --role-line starts both arms of each unit task with the kind's role line (context: "You orchestrate a team of specialist
       agents."), so the gap measures the file and not the role; control prompts do not change. --dry-run prints the calls by section (cached and new), the worst case and what would stop the run, free)
  node bench/runner/bench.js cap unit-stage --whole RECORD[,REPEAT.json] --trim RECORD[,REPEAT.json] [--baselines DIR]
       (free, D-419: the trim arm (--drop-piece) read against the whole-file arm of the same unit: the gap of each task whole and trimmed, the tasks whose baseline
       entry names the dropped piece apart, the mean difference of each group, and the noise between an arm's two repeats. Written beside the trim record as .compare.md)
  node bench/runner/bench.js cap unit-stage ... --repeat K
       (the Kth set of quick answers to the same tasks, K a whole number of 1 or more; K above 1 is a new paid set of answers with its own judgments and
       record file (name ends in r then K), so run the whole-file arm and the trim arm of each K in one window; the comparison above reads them as repeats)
  node bench/runner/bench.js cap unit-author --kind agent|sop|context --unit NAME --add-pieces --from SIGNED_BASELINE [--briefs FILE] --out FILE [--repo-root DIR]
  node bench/runner/bench.js cap unit-author --kind agent|sop|context --unit NAME --repin --from SIGNED_BASELINE --reviewer NAME --reviewed ID,ID,... --out FILE [--repo-root DIR]
       (free, D-420: the signed baseline's tasks plus a piece field from the briefs (default briefs-pieces.json beside the unit's baselines), written as a NEW unsigned
       draft beside --out with its own sha256 printed; the signed file is not changed; a person freezes the draft with --sign-off NAME)
  node bench/runner/bench.js cap unit-stage --render RECORD.json [--baselines DIR]
       (free: redraws the .md of a finished stage record with the review grades written after the run; the JSON and its readings do not change)
  node bench/runner/bench.js cap unit-author --kind agent|sop|context --unit NAME --work DIR --ledger FILE --cap N [--briefs FILE] [--out FILE] [--replace ID] [--sign-off NAME] [--kiro-bin PATH] [--kiro-sha HEX] [--auth-db PATH] [--repo-root DIR] [--dry-run]
       (PAID: writes a unit's frozen baseline from its briefs: glm-5 writes, deepseek-3.2 reviews, one fix, then a still failing task is dropped and recorded;
       at most 8 calls, each spend-checked as above, resumable from --work. --dry-run prints the steps and the worst case, free. --replace ID: a dropped
       task's replacement, deepseek-3.2 writes and glm-5 reviews, two calls, into the draft. --add-task ID --from BASELINE: one new task for an existing
       baseline (the brief ID is in --briefs, e.g. briefs-pieces-v4.json), the writer family writes it in one call counted 15, no reviewer; the copy is a new
       unsigned draft beside --out with source.added, and the source is not changed. --sign-off NAME: free, freezes the draft into --out with source.signedOffBy)
  node bench/runner/bench.js cap skill-author --skill NAME --from-source FILE [--out DIR] [--repo-root DIR]
       (free: a hand-written skill baseline source becomes a draft folder in bench/cap/baseline-drafts, checked by the frozen verifier)
  node bench/runner/bench.js cap skill-author --skill-from PATH --from-source FILE [--out DIR]   (free; an outside skill's draft; the source carries "queries")
  node bench/runner/bench.js cap skill-author --skill NAME --from-baseline DIR --source-out FILE [--repo-root DIR]
       (free: the source of an older frozen baseline folder, for a re-freeze; refused when a rule quote is gone from today's SKILL.md)
  node bench/runner/bench.js cap skill-author --skill NAME --rewrite-gone DIR --reviewer amazon-ergo|gpt-5.6-luna --work DIR --ledger FILE --cap N [--out DIR] [--dry-run] [--repo-root DIR]
       (PAID: DIR is the older frozen baseline; one glm-5 call rewrites only the rules whose quote left SKILL.md, every other rule and task stays, then one review a batch; 3 calls at most)
  node bench/runner/bench.js cap skill-author --skill NAME [--from-source FILE --review-only [--reviewer amazon-ergo|gpt-5.6-luna] [--redo BATCH]] [--redo-batch a|b] [--vote] --work DIR --ledger FILE --cap N [--out DIR] [--kiro-bin PATH] [--kiro-sha HEX] [--auth-db PATH] [--repo-root DIR] [--dry-run]
       (PAID: glm-5 writes the rules and two batches of 8 tasks, deepseek-3.2 reviews, one fix, then a still failing task is dropped and recorded; at most
       9 calls, spend-checked, resumable from --work. --review-only: deepseek-3.2, or --reviewer (a calibrated family that wrote none of the source),
       checks each batch of a source once and drops what fails, one call a batch; --redo BATCH sets that batch's saved reply aside
       (steps/superseded) and reviews it again, for a source fixed after the review. --redo-batch, author path only: writes a batch again that a
       finished run left under 5 tasks or the freeze check refuses (a home path, a batch b repeat), its replies set aside; a clean
       passed batch is never redone; repeat it (or a,b) for both batches.
       --vote (or KP_RULE_VOTE=1): 3 calibrated seats of other families than the writer vote on each rule after the rules step,
       blind, kept on 2 of 3 (cap/rulevote.js, from konductor #674); vote.json and rule-list.md; it approves nothing)
  node bench/runner/bench.js cap unit-author --kind agent|sop|context --unit NAME --rewrite FILE --from BASELINE --out FILE --work DIR --ledger FILE --cap N [--kiro-bin PATH] [--auth-db PATH] [--repo-root DIR] [--dry-run]
       (PAID: a new version of a frozen baseline with the tasks of --rewrite written again (its families, one batch, one fix, then drop and record; at
       most 4 calls); every other task is copied unchanged and --out has no sign-off. --dry-run prints the steps and the worst case, free)
  node bench/runner/bench.js cap delegation --agent NAME --run stub-ID [--stub-behaviour always|never|correct|other] [--requests FILE] [--reps N] [--out DIR] [--repo-root DIR] [--json]
  node bench/runner/bench.js cap delegation --plan [--agent NAME] [--reps N] [--run-credit-limit N] [--requests FILE] [--repo-root DIR] [--json]
  node bench/runner/bench.js cap delegation --agent NAME (--write-queries FILE | --write-tasks DIR | --from-run DIR [--out DIR] [--json]) [--requests FILE] [--repo-root DIR]
       (free: the live side of stage 2's selection test. --plan counts the runs (requests x reps, default 3) and the worst case at a hard per-run credit limit (default 15) for one
       agent or all, and prints the live cap trigger command; --write-queries and --write-tasks write the request set as the queries file or the trigger tasks that run reads;
       --from-run reads a finished run folder into the same delegation result the stub writes. The paid run itself is cap trigger on agent:NAME in live mode)
  node bench/runner/bench.js cap unit-baselines [--dir DIR] [--signoffs FILE] [--repo-root DIR] [--json]
  node bench/runner/bench.js cap unit-baselines --sign --kind agent|sop|context --unit NAME [--by NAME --yes] [--dir DIR] [--signoffs FILE] [--repo-root DIR]
       (free: checks every unit baseline folder in cap/unit-baselines against the tree: briefs (2 batches of 8, unique ids), an agent's request set, a baseline's tasks (each
       one a brief's, 3 to 5 rubric items, no prompt naming the unit, 2 batches of 8 with a dropped task recorded, signed off) and the stage 1 scan for credentials and home
       paths in every file; exits 1 on a problem. --sign shows the folder's digest, and with --by NAME --yes pins it in baseline-signoffs.json (key kind:name), so a later
       change to any file of the folder is a problem)
  node bench/runner/bench.js cap unit-stage --estimate [--kind agent|sop|context] [--depth quick|deep|both] [--max-units N] [--repo-root DIR]
       (free: keep-or-prune stages 2 to 4. units lists the agent files, SOPs and always-loaded context with their drop arm and selection test; unit-stage runs
       one unit through the stage 1 pipeline on the stub provider, or prints a stage's dry-run cost in credits and USD; delegation is stage 2's selection
       test on the stub: does the orchestrator hand a request to the agent when it should. See docs/keep-prune-stages.md)
  node bench/runner/bench.js cap controls --out DIR [--base REF] [--reps 5] [--scratch DIR] [--agent-engine v2|v3] [--repo-root DIR] [--bench-dir DIR] [--json]
  node bench/runner/bench.js cap controls --check RUN --base-arm ARM --keep ARM --prune ARM [--aa ARM] --extra-tasks DIR [--bench-dir DIR] [--json]
       (known-answer controls for skill studies. With --out it writes a skill that holds a fact nobody can guess (keep), a decoy skill (prune) and one task for
       each, and prints the variant, run and check commands; free. With --check it reads a finished controls run and exits 0 only when the planted lift was
       found and the decoy showed no effect; it writes controls-check.json beside the run)
  node bench/runner/bench.js cap trigger --cap ID --mode proxy|live|runs [--from-runs DIR[,DIR]] [--split train|heldout|all] [--reps 3] [--harness kiro-cli|opencode] [--base REF]
       [--queries FILE] [--out DIR] [--model M] [--model-cmd CMD] [--from-run DIR] [--from-arm NAME] [--acting-agent A] [--concurrency N]
       [--crosscheck F] [--crosscheck-run DIR] [--budget-credits X] [--budget-usd X] [--run-credit-limit X [--run-credit-limit-mode hard|soft]] [--stop-on first-capability|first-load|end_turn]
       [--max-tool-calls N] [--seed N] [--censored-floor X] [--dry-run] [--kiro-bin PATH] [--kiro-sha HEX] [--auth-db FILE] [--isolate auto|unshare|sandbox-exec|none]
       [--hide DIR,DIR] [--cache DIR] [--cargo-target DIR] [--cargo-online] [--agent-engine v2|v3] [--effort LEVEL] [--aws-creds-file FILE]
       [--aws-profile NAME] [--opencode-bin PATH] [--rg-bin PATH] [--repo-root DIR] [--bench-dir DIR] [--extra-tasks DIR,DIR] [--json] [--profile quick|detailed]
       (trigger precision, recall and F1 with Wilson intervals for one capability; queries come from the registry (train, heldout or both; the
       reserve is never used) or from a draft file or a skill-creator eval set ([{ query, should_trigger }]) with --queries. A kiro-cli call needs the pinned build: --kiro-bin and --kiro-sha default to the pin in bench/ops/lib.sh, another sha256 stops before any call, and --dry-run prints the check. proxy: tool-less model calls; on kiro-cli the model writes find_skills arguments,
       the offline find_skills returns the candidates and a second call picks, so retrieval failures and judgment failures are reported separately;
       on opencode the skill index is in the prompt. The surface is the acting agent's skill filter from --from-run's recorded startupResources
       (arm --from-arm) or from the agent spec at --base. live: real runs of trigger tasks, stopped at the first load or delegation (first-load by
       default; first-capability also stops at find_skills), at most 4 tool calls; needs --budget-credits (--budget-usd on opencode) unless --profile is given, which also sets --reps (quick 1 to 3, detailed at least 5). --crosscheck F
       runs a share F of the queries live (at least one per kind) and --crosscheck-run DIR reads a finished live run; kappa below 0.6 or fewer than
       12 queries prints "proxy not validated". --dry-run only writes the trigger tasks and prints the run command. Harnesses are never merged.
       --cap takes skill:, sop: and agent: ids (proxy reads skills, and SOPs on opencode; live and runs read all three). --mode runs reads no model and starts no run:
       it scores the unit from the loadCheck of finished task runs in --from-runs (a konductor arm; --from-arm picks one): runs of tasks that list the unit in
       loadCheck.mustLoad or have it as a target are should-load, runs of tasks that list it in mustNotLoad are should-not, and it also prints the share loaded
       before the first file write)
  node bench/runner/bench.js cap prune-report --base REF [--harness kiro-cli|opencode|both] [--runs DIR[,DIR...]] [--runs-glob GLOB]
       [--min-exposure N] [--evidence FILE] [--out DIR] [--json] [--detail quick|full] [--format md|html|both] [--repo-root DIR] [--bench-dir DIR]
       (read-only, no credits: one recommendation per skill and harness from the audit at --base, the skill loads recomputed from the stream.jsonl of
       every non-vanilla run in the run directories (quote the glob), and an optional evidence file. Classes: HARMS, RELOCATE, PRUNE, FIX, KEEP, NEEDS DATA,
       plus a TRIM flag. A class is a recommendation, never a deletion. Writes prune-report.md, .html, .json and charts/ with one decision card per skill; exit 0, or 2 on an input error)
  node bench/runner/bench.js cap skill-plan --base REF [--runs DIR[,DIR...]] [--runs-glob GLOB] [--tier loaded|large|duplicates|triage|all] [--only a,b]
       [--tasks-per-skill N] [--reps N] [--max-sections N] [--min-section-bytes N] [--large a,b] [--large-top N] [--duplicates a:b,c:d]
       [--agent-engine v2|v3] [--model M] [--arm-config name=key.path=value] [--credits-per-run X|low,mid,high] [--sec-per-run N] [--judge-usd-per-run X]
       [--budget-credits X] [--profile quick|detailed] [--allow-regex] [--screen] [--screen-tasks N] [--forced-load low-load|always|off] [--out DIR] [--json] [--repo-root DIR] [--bench-dir DIR] [--extra-tasks DIR,DIR]
       (read-only, no credits: which skills get which study. Tiers: loaded (the skill loaded in a finished run), large (named large skills and the biggest),
       duplicates (near-duplicate and named pairs), triage (the rest: free checks only, because a skill nobody loads cannot show lift). Per skill: the tasks
       that exercise it (registry links, tasks naming it, tasks where it loaded), the shortfall against the profile minimum, the sections that can be tested,
       the waves (1 control, A/A and delete; 2 section removals; 3 moves to references) and credit, judge and wall-clock estimates from observed per-run
       figures. --budget-credits marks the skills that fit, in tier order. --screen puts skills that enter through the same agent into one shared wave 1
       (one control and A/A, one delete arm per skill, the most common tasks, at most --screen-tasks). --forced-load adds the forced wave as its own estimate line,
       3 arms x tasks x reps x qualifying skills, outside the totals. Writes skill-plan.md and skill-plan.json with --out)
  node bench/runner/bench.js cap skill-study --study DIR (--init | --status | --dry-run | [run]) [--tier T] [--only a,b] [--base REF] [--runs DIR[,DIR...]] [--runs-glob GLOB]
       [--tasks-per-skill N] [--reps N] [--max-sections N] [--min-section-bytes N] [--large a,b] [--large-top N] [--duplicates a:b,c:d] [--agent-engine v2|v3]
       [--model M] [--arm-config name=key.path=value] [--credits-per-run X|low,mid,high] [--sec-per-run N] [--judge-usd-per-run X] [--budget-credits X]
       [--profile quick|detailed] [--allow-regex] [--screen] [--screen-tasks N] [--seed N] [--scratch DIR] [--control-reps N] [--judge-backend kiro|opencode] [--aws-creds-file FILE]
       [--aws-profile NAME] [--aws-region R] [--budget-usd X] [--wave-budget-credits X] [--auth-db FILE] [--cache DIR] [--cargo-target DIR] [--kiro-bin PATH]
       [--opencode-bin PATH] [--forced-load low-load|always|off] [--forced-held-min X] [--waves 1|all] [--repo-root DIR] [--bench-dir DIR] [--extra-tasks DIR,DIR]
       (the per-skill study in one shared directory. --init plans it into study.json (idempotent for the same base); --status shows waves, runs and credits;
       --dry-run prints each wave and its exact commands and builds nothing; with none of them it runs: the known-answer controls first (a failed control stops the study),
       then per skill wave 1, then wave 2 only if removing the skill lost quality, then wave 3 for the sections whose removal lost quality, judging each wave
       on the opencode backend with --aws-creds-file, and finally cap decide. Resumable: a finished wave is skipped, an unfinished one is moved to incomplete/.
       --forced-load adds wave 1f after wave 1: the skill forced to load (frc and its A/A repeat frc-b) against the skill deleted (with a neutral filler of the
       same word count), for skills that loaded in under 30% of wave 1 control runs (low-load; an unknown rate does not run it) or for all (always). It is reported in
       its own section of decisions.md, never feeds a call, and a failure is recorded in w1f.failed without stopping the study. --forced-held-min X (default 0.9)
       is the share of runs each forced arm (frc and frc-b) must load the skill in. --forced-load off clears a value saved in the study. --waves 1 runs the controls and wave 1 only and skips the forced wave and waves 2 and 3.
       Spends credits only when it runs; run it with no other bench study active)
  node bench/runner/bench.js cap decide --study DIR [--out DIR] [--no-patches] [--forced-held-min X] [--json] [--repo-root DIR] [--bench-dir DIR] [--extra-tasks DIR,DIR]
       (read-only, no credits: one call per skill from the study waves: DELETE, PRUNE (sections to remove or move, with SKILL.md line ranges), KEEP or NEEDS DATA,
       with confidence, lift against the control with an interval, the A/A spread, tokens saved and a unified diff per DELETE or PRUNE under patches/. No call
       unless the controls passed, an A/A arm exists, scores are on a 0 to 1 scale, enough runs back it and the skill loaded. Nothing is applied)
  node bench/runner/bench.js cap review --run DIR [--n N] [--seed S] [--sample-only] [--out DIR] [--key-out DIR] [--force] [--bench-dir DIR] [--extra-tasks DIR,DIR]
       [--max-file-chars N] [--max-bundle-chars N] [--redact-file FILE]
       (free, no model call: a static review page, review.html, for a person to rate the calibration sample side by side, one task at a time,
       pass, partial or fail per rubric criterion. n and seed default to the run's calibration-sample.json, else 25 and 1. Each task shows every
       arm's run of the drawn task and replicate (--sample-only: the drawn runs only) under the letters A, B, ... in a seeded random order; the
       letter-to-arm map goes to review-key.json in its own directory, never the page's. Outputs are the judge bundles, with the same redaction
       plus credential scrubbing. The page loads nothing and needs no server; ratings download as a JSON file. Defaults: --out
       DIR/calibration/review, --key-out DIR/calibration/review-key. The key records the run relative to itself, not as an absolute path)
  node bench/runner/bench.js cap review-import --ratings FILE --key FILE [--run DIR] [--rater ID] [--out DIR] [--save FILE] [--force] [--kappa-min 0.6] [--agreement-min X] [--spearman-min X] [--json]
       (free: checks the downloaded ratings against review-key.json (always given with --key; never looked for next to the page), finds the
       run from the key's own location or --run DIR when the run moved without its key, joins each letter back to its run and keeps the
       ratings per rater under raters/ID/ in the key's directory (ID from --rater, else the Rater name on the page). Each rater is scored alone, and all raters on file are pooled into the
       sheet.json and key.json that calibrate score reads and into DIR/calibration/result.json, which report reads; it prints judge-vs-human
       kappa, agreement and Spearman and checks any evidence quotes against the output. A file that rates nothing is refused. An existing
       rater's ratings, or a result.json this page did not write, are kept unless --force; nothing is written when the import is refused)
  node bench/runner/bench.js cap criteria --study DIR | --runs DIR[,DIR] | --runs-glob 'DIR/*' [--baseline ARM] [--aa ARM] [--out DIR] [--json] [--margin 0.1]
       [--saturated 0.95] [--judge-disagree 0.3] [--replicate-sd 0.4] [--min-runs 5] [--no-adjust] [--bench-dir DIR] [--extra-tasks DIR,DIR]
       (read-only, no model call, advisory: per rubric criterion and check, the pass rate per arm and the variant minus baseline difference with an interval,
       flagged NON-DISCRIMINATING, SATURATED or HIGH-VARIANCE (or reported INSUFFICIENT-DATA) from the judgments and check results on disk. Writes criteria.md and criteria.json to --out
       (default DIR/criteria for --study). Changes no call, margin or floor of cap decide)`;
