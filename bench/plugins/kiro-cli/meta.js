// SPDX-License-Identifier: Apache-2.0
'use strict';

// Static description of the kiro-cli runtime. A separate file with no requires so runtime.js and arms.js can read it
// without loading the harness (the harness needs result.js, which needs runtime.js).
module.exports = Object.freeze({
  id: 'kiro-cli',
  label: 'Kiro CLI',
  proseName: 'kiro-cli',
  armPrefix: '',
  costUnit: 'credits',
  streamFormat: 'kiro-acp',
  supports: Object.freeze({ trace: true, stopOn: true, effort: true, runCreditLimit: true, multiTurn: true, freshSessions: true, capCommands: true, skillStudy: true, agentEngine: true, prepareOnly: true, armConfig: true, containerIsolation: true }),
  flags: Object.freeze({ own: Object.freeze([]), refused: Object.freeze({}), perRunCapFlag: null }),
  // How runs skip the agent's own approval prompts (design 15.3, A-4). kiroArgs passes the flag.
  noPrompt: Object.freeze({ flags: Object.freeze(['--trust-all-tools']), env: Object.freeze({}), note: 'plant runs list built-in tools by name plus @plant in the agent file, never @builtin' }),
  // How plant arms mount the gateway (DEBT D-111): the shim named in the plant agent file; the release pins `versions.kiroCli`.
  // controlBin: the ctx key of the binary a control suite stages when it lies under --hide (intake.js controlBinOf, D-393).
  plant: Object.freeze({ mount: 'agent-file', pinKey: 'kiroCli', controlBin: 'kiroBin' }),
  multiTurnNote: null,
  trace: Object.freeze({
    sessionFiles: true,
    timeNote: 'stream.jsonl has no timestamps per event; time is only known per turn',
    skillsListing: 'agent-filter',
  }),
  // What the reports say about the runtime (report/*.js): see CONTRACT.md.
  report: Object.freeze({ factorialKey: 'kiro', usdNote: null, killNote: null, costWords: null }),
  // How the cap commands reach a capability on this runtime (cap/cli.js, cap/registry.js): see CONTRACT.md.
  capabilities: Object.freeze({
    tools: Object.freeze({ skill: 'get_skill', sop: 'prompt', agent: 'subagent', context: 'resource' }),
    actingAgents: true,
    surface: 'agent-filter',
    proxyCallsPerQuery: 2,
    // The forced arm's load clause per kind ({name} is the unit): cap/forced.js. A SOP is a file read load-check.js counts.
    forcedLoad: Object.freeze({
      skill: 'load the skill named "{name}" with the get_skill tool of the skills server and read it',
      sop: 'read the SOP named "{name}", the installed file "{name}.sop.md", with your file tool',
      agent: 'hand the whole task below to the agent named "{name}" with the subagent tool',
    }),
  }),
  // What --introspect records (runner/lib/introspect): the v3 engine's request and configuration dumps and timeline markers.
  introspect: Object.freeze({ probe: 'request-dump' }),
});
