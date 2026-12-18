// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `trace` (B-016). Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js trace --run DIR --arm A --task T --rep N [--format md|json|atif] [--full] [--instructions] [--repo-root DIR]
       (the timeline of one saved run from its stream.jsonl: the prompt, each assistant turn, every tool call, skill discovery and loads, each delegation with its
       brief and what came back, files written, credits and time per turn, and a header with the entry agent, skills listed against loaded, the spawn tree, wall time,
       credits, flags and what the run directory cannot show. --full prints briefs, results and thoughts in full. --instructions adds, for each skill load and
       delegation, the installed instruction lines that mention it (read from the arm's commit in --repo-root, default this repository), marked INFERRED. Kiro and Claude Code runs.
       --format atif prints the run as Harbor's ATIF trajectory, the trajectory.json a run saves beside stream.jsonl; see bench/docs/harbor.md)`;
