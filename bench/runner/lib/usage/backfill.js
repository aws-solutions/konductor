// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `backfill` (B-016). Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js backfill --run DIR [--credits] [--skills] [--write] [--bench-dir DIR] [--repo-root DIR] [--extra-tasks DIR,DIR]
       (repairs finished runs from their stream.jsonl with the runner's own parsers. DIR is one results cell, for example <study>/claude.
       --credits (the default when no mode is given): engine v3 runs saved before the runner could read v3; rewrites credits, turn duration,
       tool names and spawn metrics. A timed-out or killed run has no credit data in v3 and stays censored.
       --skills: rewrites the skill-load fields and capInvocation, which the orchestrator pass rule reads, and prints skills loaded per arm before
       and after. Killed and timed-out runs are included, since their skill calls are in the stream; their credits are not touched.
       --bench-dir and --repo-root locate the tasks and the skill listing, as for "skills". Give both modes to run them in one pass, credits first.
       Without --write it only prints what it would change. --credits --write keeps result.json.pre-backfill, adds creditsBackfill and appends a
       "backfill" line to credit-ledger.jsonl, never editing an earlier line. --skills --write keeps result.json.pre-skills-backfill and adds
       skillsBackfill. Run it when the cell has finished; safe to repeat)`;
