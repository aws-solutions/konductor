// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `init-agent`. Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js init-agent --kind cli|strands --out DIR [--name NAME] [--family FAMILY]
       (free: writes a small working folder for your own agent into the new or empty DIR and prints the free commands to try it. --kind cli writes agent.json and a stub agent.js for the coding tasks (--family, the model family your agent runs on, is required: a judge of that family never scores it); --kind strands writes AGENT.py and a scripted-model SCRIPT.json for the plant. NAME defaults to my-agent)`;
