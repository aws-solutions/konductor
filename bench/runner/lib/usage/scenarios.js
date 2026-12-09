// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `scenarios` (B-016). Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js scenarios lint DIR --base REF|dir:PATH [--repo-root DIR] [--json]
       (the prompt leak lint: refuses a task prompt that names a skill, SOP or agent of the konductor tree at --base, uses a term from the fixed method
       list, or says "do not ask" on a task where questions are allowed; also refuses a v3 task (one with a phase) with no authorship.source or an empty
       licence. DIR holds task files, or batch directories of them. Exit 1 when there is any finding. No credits)
  node bench/runner/bench.js scenarios prereg freeze DIR --base REF|dir:PATH [--accept-gaps REASON] [--selection-only FILE] [--repo-root DIR] [--date YYYY-MM-DD]
  node bench/runner/bench.js scenarios prereg check DIR
       (freeze first runs scenarios lint and the coverage gate on the --base tree: a new lint finding or a stale lint baseline entry refuses (exit 1),
       and so do coverage holes and phase or role shortfalls unless --accept-gaps gives the reason, which the lock records under gates. Then it writes
       DIR/PREREG.json: every task's id, version and file sha256, the SR-32 DEV and HELD-OUT lists recomputed from the ids, and the fixed
       protocol of bench/scenarios/protocol.js (margin, verdict words, bootstrap draws and seed, reps, stop rules), with a hash of the whole record. It
       refuses a task with no integer version and never overwrites a lock. check recomputes everything and exits 1, naming each task whose file changed,
       a task added or missing, a split list or protocol that no longer matches, or an edited lock)
  node bench/runner/bench.js scenarios coverage DIR --base REF|dir:PATH [--selection-only FILE] [--out DIR] [--fail-on-hole] [--repo-root DIR]
       (writes coverage.json and coverage.md into --out (default DIR) from the task files under DIR: the phase by role counts of real tasks against the
       target counts, and one row per skill, SOP and agent of the tree at --base with its targeted DEV and HELD-OUT tasks, twins and controls, effect
       tasks and a status: covered (3 targeted tasks, 2 of them HELD-OUT, 1 twin or control), selection-only (a unit listed with a reason in
       --selection-only FILE, default DIR/selection-only.json, as { "skill:name": "reason" }) or hole. --fail-on-hole exits 1 on any hole or any phase
       or role below its minimum. No credits)
  node bench/runner/bench.js scenarios pilot-table DIR... [--pack DIR] [--json]
       (one row per pilot run in the wave directories: code-scored quality (hidden tests and substance checks, no judges), time, credits, SOP and skill
       loads, and the task-health flags of the pilot: broken (error, timeout, hidden suite not parsed), too-easy (90 or more), too-hard (15 or less, or a
       dry-run reference under 95), answer-leak (a tool call named a hidden or answer path, or an output repeats the reference's own text),
       second-family (under 1 in 3 tasks of the batch from a second author family), noisy (a check differs between replicates, or flips against a
       per-check dry run where reference and stub agreed), hand-edited, recheck missing (handEdited set and no review.recheck; blocks a lock), fix (the task
       file records a lazy score over 40 or pilot.decision fix or drop). A handEdited column gives the editor's family or no, for the hand-edit split, and a
       singleFamily column shows single-family-authored for a task whose authorship.singleFamily is set (then no second-family flag). A per-batch table follows:
       runs, distinct tasks, and for each flag the number of distinct tasks with a flagged run. --pack is the scenario pack, default bench/scenarios. Reads files only; no credits)
  node bench/runner/bench.js scenarios ready [DIR] [--batch tN] [--ids [--late]] [--json]
       (which pack tasks may enter a pilot wave: the batch folder loads in the runner and pilot.dryRun records reference >= 95, stub <= 20, lazy <= 40
       and alternative >= 80. Prints per-batch counts (tasks, ready, fix, not ready; ready plus not ready is every task, fix is part of
       not ready) with an all row, the ready list and each not-ready task with its reasons (wave W9 late). --ids prints the ready ids
       as a comma list for the tasks flag of run; with --late the not-ready ones. A task with a lazy score
       over 40 or pilot.decision fix or drop is listed as fix and is not ready. Hand-edited tasks with no review.recheck are listed apart as lock blocked;
       they may still run in the pilot. DIR defaults to bench/scenarios. No credits)
  node bench/runner/bench.js scenarios spot-review [DIR] [--seed N] [--out FILE]
       (the owner's spot-review sample: per batch a shuffle of the task ids with its own seed (base seed plus the batch number), dropped tasks
       left out, the first 10% rounded up and at least one, as markdown with links; DIR/spot-review.json pins samples already read and marks
       batches pending until final. Default seed 20261119, the sample in bench/packs/konductor/scenarios/SPOT-REVIEW.md. No credits)
  node bench/runner/bench.js scenarios emit DRAFT --scenario ID --hidden-writer MODEL --out DIR [--task-id ID] [--repo-root DIR]
       (one scenario of a reviewed cap scenarios lift draft becomes a task skeleton in DIR, outside the repository: DIR/<id>.json with the
       prompt, the target skill and authorship from the draft, TODO checks and rubric, and fixtures/<id>/TODO.md and hidden/<id>/TODO.md
       with the ideas. --hidden-writer is the model that will write the hidden tests: a Claude-family or unknown-family model is refused.
       Then runs validate-tasks on DIR and lists its problems, the work left. Refuses an existing task file. No credits)`;
