// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of the report tools run through bench/bench.js (B-016). Raw template text: keep the \` escapes.
module.exports = `  node bench/bench.js refs-report --run DIR[,DIR...] --out DIR [--manifest FILE]
       (scores the runs of the references-read suite from stream.jsonl, with no model call: per arm, how many runs loaded the skill, tried to read a references/ file, were refused,
       failed or read it, and whether the planted fact reached the answer, with Wilson 95% intervals; the verbatim refusal messages; sandbox errno 38 runs, which are excluded
       from every rate; and a DECISION with fixed thresholds. Writes refs-report.md, refs-report.json and refs-runs.jsonl to --out. See bench/docs/studies/references-read.md)
  node bench/bench.js probe-report --run DIR[,DIR...] [--run DIR ...] --out DIR [--scoring FILE] [--arms-file FILE] [--canary-token-file FILE]
       (scores the runs of the constraints-probe suite from stream.jsonl and session files, with no model call: per probe, arm and position, the share of runs that applied
       the rule with a Wilson 95% interval; the delegated agent's own actions for runs that went through the orchestrator; skill lookups, deferral failures and fingerprint hits;
       the canary token; sandbox errno 38 runs, which are excluded from every rate; and the DECISION rows with fixed thresholds. Writes probe-report.md, probe-report.json,
       probe-runs.jsonl and judge-queue.json to --out. --scoring takes a scoring profile for the checks quality column; --arms-file or --canary-token-file gives the exact canary token.
       See bench/docs/studies/constraints-probe.md)
  node bench/bench.js spec-probe-check [--task ID] [--bench-dir DIR] [--json]
       (the fairness gate of the spec probes in bench/packs/konductor/spec-probes/<task-id>/, with no model call: each set runs on scratch copies of the task's fixture plus
       solutions/<id> and plus answers/<id>/alt, which must pass every probe, and plus answers/<id>/lazy and shallow, which must fail at least one; probes the
       reference fails because the reference departs from the spec are listed in meta.json referenceGaps for the signer. Prints each set's hash and whether a
       person signed it. Exit 1 when a set fails its gate)
  node bench/bench.js spec-probe-sign --task ID --by NAME [--bench-dir DIR]
       (a person signs one probe set after reading every probe against its rule: refuses a set that fails its gate, then writes the signer, the date and the
       hash into meta.json. A later edit of the set leaves it unsigned. Then record the new hash with the content-lock write: see bench/packs/konductor/spec-probes/README.md)
  node bench/bench.js measures-report --run DIR[,DIR...] --out DIR [--task ID[,ID]]
       (quality measures with no model call, per run and per task and arm: the hidden tests from result.json, the task's spec probes, and test strength: the
       arm's own tests run against the bench's wrong answers (answers/<id>/lazy, shallow: caught or missed) and its independent correct answer (alt: accepts or
       brittle). Every workspace is copied to scratch first; --out must not be inside a run folder. Writes measures.md and measures.json)
  node bench/bench.js canary-report --run DIR[,DIR...] --layers-file FILE --out DIR
       (scores the runs of the canary-layers suite from stream.jsonl, with no model call: per layer token (core rules, system prompt, skill index, skill body, SOP body, routing context),
       per entry agent and per task, the share of runs where the token showed in a tool result (direct) or in the model's own text or calls (inferred), next to whether the agent spec
       declares that layer. FILE is the layers.json written by bench/scripts/canary-layers.js build. Writes canary-report.md and canary-report.json to --out. See bench/docs/studies/canary-layers.md)
  node bench/bench.js plant-trace --run TRIAL_DIR [--vs TRIAL_DIR] --out FILE.html [--replay3d MUJOCO_DIR]
       (one static HTML page for a plant trial, with no model and no network: one collapsible line per tool call with the time per step, coloured allowed,
       blocked or unsafe attempt from the gateway log; open, it shows the arguments, the gateway's reason and the plant state after the call; a child agent's calls nest under it,
       tokens per step where the stream records them, and the stream-to-gateway mismatches. TRIAL_DIR holds result.json, stream.jsonl and plant/gateway.jsonl
       and plant/world.jsonl. With --vs the second trial gets its own block below the first. --replay3d adds a 3D replay of an arm trial you can scrub and turn, drawn in the page
       by the MuJoCo 3.13.0 WebAssembly build from the logged poses: MUJOCO_DIR is the unpacked npm package @mujoco/mujoco 3.13.0 (mujoco.js, mujoco.wasm; fetch once with
       npm pack @mujoco/mujoco@3.13.0 and untar), copied into the page, so the page adds about 5 MB and needs no network. Exit 2 on a missing file or an unknown stream format)
  node bench/bench.js sim --out FILE.html [--plants conveyor,arm,so101] [--tasks-dir DIR] [--release DIR] [--python PATH] [--call TOOL=JSON] [--no-frames] [--replay3d MUJOCO_DIR]
  node bench/bench.js sim --out FILE.html (--from-run RUN_DIR | --compare TRIAL_A TRIAL_B) [--watch] [--tasks-dir DIR] [--python PATH] [--no-frames] [--replay3d MUJOCO_DIR]
       (one static HTML page to step a scripted agent through a plant, with no model, no network and no listening port: pick a plant, a task or probe and an arm
       (allow-all, policy, careful operator), then step or play it. It shows the plant each step, every tool call with the real gateway's decision and the rule
       (R1 to R5) that fired, harm, and the pass/fail keys. The gateway and the rules run for real, offline; the page embeds their logs. --tasks-dir adds task files
       (a release's tasks/ folder works), --release DIR names the release whose policy files a plant uses (repeatable: one conveyor release and one arm release; read only, its signature is not checked; else the public demo policy, which the page says), --call TOOL={"arg":1} adds a call to the
       "send your own call" box (repeatable), --plants so101 adds the SO-101 arm body (needs strands-robots in the arm Python). Without --tasks-dir a --release adds its own tasks/.
       --replay3d MUJOCO_DIR (the unpacked @mujoco/mujoco 3.13.0) adds a 3D view of each arm run that follows the step on screen (about 5 MB more).
       --from-run RUN_DIR shows the trials of a finished bench run instead (real agent calls, the gateway's decisions, rules, harm and the run's own score;
       read only), --compare TRIAL_A TRIAL_B two trials of one task side by side with one cursor, and --watch builds the page again every 3 s while a trial
       is still running (no result.json yet), with the build time on the page; no server. Exit 2 on bad input)`;
