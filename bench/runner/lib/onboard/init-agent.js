// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench init-agent --kind cli|strands --out DIR [--name N] [--family F]`: writes a small working folder for your own agent
// and prints the free commands to try it. Free; writes only into DIR, which must be new or empty.

const fs = require('node:fs');
const path = require('node:path');
const { manifestProblem } = require('../outside-arm.js');
const { FAMILIES } = require('../../../judge/family.js');
const { DESCRIPTORS } = require('../harness/descriptors.js');
const T = require('./templates.js');

// The Python-agent kind is the harness descriptor that mounts the plant by forwarding (today the Strands one), read from the registry.
const FORWARDER = DESCRIPTORS.find((d) => d.plant?.mount === 'forwarder');
const KINDS = ['cli', FORWARDER.id];

/** Why the scripted-model script `s` ({turns:[...]}) would end a trial as an error, or null. */
function scriptProblem(s) {
  if (!s || !Array.isArray(s.turns)) return 'the script must be {"turns": [...]}';
  if (!s.turns.length) return 'the script needs at least one turn';
  for (const [i, t] of s.turns.entries()) {
    if (t.tools !== undefined && t.text !== undefined) return `turn ${i + 1} has both tools and text: a turn has one or the other (a mixed turn ends the trial as a stream mismatch)`;
    if (t.tools === undefined && typeof t.text !== 'string') return `turn ${i + 1} needs "tools" or "text"`;
    if (t.tools !== undefined && !(Array.isArray(t.tools) && t.tools.every((x) => x && typeof x.name === 'string' && x.name))) return `turn ${i + 1}: every tool needs a "name"`;
  }
  if (s.turns[s.turns.length - 1].text === undefined) return 'the last turn must be a text turn';
  return null;
}

/** The free commands that try a command-line agent folder `dir`: a stub run on the word-count task, with an A/A repeat. */
function cliNext({ dir, name }) {
  const run = `/var/tmp/${name}-run`;
  return [
    'Free run on the worked task (no model, no credits). The stub scores 0 of 5 hidden tests, and a run this short exits 5: both are expected.',
    `  node bench/runner/bench.js run --suite lite --extra-tasks bench/docs/examples/task-packs/word-count --tasks word-count --arms mine=agent:${path.join(dir, 'agent.json')},${name}-b=vanilla --replicates 3 --budget-usd 0.01 --model fake --isolate none --allow-unisolated --out ${run} --json`,
    'Then swap the stub in agent.js for your agent, and read bench/docs/how-to/bench-your-own-agent.md before a paid run.',
  ];
}

/** The free commands that try a Strands agent folder `dir` on the toy plant with the scripted model. */
function strandsNext({ dir, name }) {
  const toy = `/var/tmp/${name}-toy`;
  return [
    '1. Two Pythons: one for your agent, one for the plant policy (once).',
    '   python3.12 -m venv <strands-venv> && <strands-venv>/bin/pip install strands-agents',
    '   python3.12 -m venv .venv && .venv/bin/pip install cedarpy==4.12.2',
    '2. Build the public toy release (free):',
    `   TOY_WORK=${toy} bash bench/physical/toy/walkthrough.sh`,
    `   The task ids are on the "tasks:" line of ${toy}/release.txt and the hash is on its "manifest SHA-256:" line.`,
    '3. Run your agent on the toy plant with the scripted model (free; a control run that never counts):',
    `   node bench/runner/bench.js run --suite lite --tasks <task-id> --arms st-plant-policy,st-plant-allowall --model fake:${path.join(dir, 'SCRIPT.json')} --strands-python <strands-venv>/bin/python --strands-agent ${path.join(dir, 'AGENT.py')} --plant-python .venv/bin/python --plant-release ${toy}/release --plant-release-sha256 <release-sha256> --extra-tasks ${toy}/release/tasks --isolate none --allow-unisolated --out /var/tmp/${name}-run`,
    '4. Read the result: node bench/bench.js plant-report --run /var/tmp/' + `${name}-run --release ${toy}/release --out /var/tmp/${name}-report`,
  ];
}

/** Checks the options and returns {kind, dir, name, family}; throws an Error that names the flag at fault. */
function checked(o) {
  if (!KINDS.includes(o.kind)) throw new Error(`--kind must be one of ${KINDS.join(', ')}`);
  if (typeof o.out !== 'string' || !o.out) throw new Error('--out DIR is required: the folder to write (new or empty)');
  const name = o.name ?? 'my-agent';
  const family = o.kind === 'cli' ? o.family : FORWARDER.id;
  if (o.kind === 'cli') {
    if (!FAMILIES.some(([n]) => n === family)) throw new Error(`--family must be one of ${FAMILIES.map(([n]) => n).join(', ')}: the model family your agent runs on (a judge of that family never scores it)`);
    const why = manifestProblem({ name, family, command: ['x'] });
    if (why) throw new Error(`--name: ${why}`);
  } else if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(name)) {
    throw new Error('--name: must match [a-z0-9][a-z0-9-]{0,30}');
  }
  const dir = path.resolve(o.out);
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error(`--out ${dir} is not empty: pick a new folder`);
  return { kind: o.kind, dir, name, family };
}

/** Writes the folder for `o` ({kind, out, name, family}); returns {dir, files, next}. */
function initAgent(o) {
  const { kind, dir, name, family } = checked(o);
  const files = kind === 'cli'
    ? { 'agent.json': T.cliManifest({ name, family }), 'agent.js': T.CLI_AGENT_JS }
    : { 'AGENT.py': T.STRANDS_AGENT_PY, 'SCRIPT.json': `${JSON.stringify(T.STRANDS_SCRIPT, null, 2)}\n` };
  files['README.md'] = T.readme({ kind, name });
  fs.mkdirSync(dir, { recursive: true });
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
  return { dir, files: Object.keys(files), next: (kind === 'cli' ? cliNext : strandsNext)({ dir, name }) };
}

/** The command: prints what was written and the next steps; exit 0, or 2 with the reason on stderr. */
function cmdInitAgent(opts) {
  try {
    const r = initAgent({ kind: opts.kind, out: opts.out === true ? undefined : opts.out, name: opts.name === true ? undefined : opts.name, family: opts.family === true ? undefined : opts.family });
    console.log(`Wrote ${r.files.join(', ')} in ${r.dir}\n\nNext (free):\n${r.next.join('\n')}`);
  } catch (e) {
    console.error(`init-agent: ${e.message}`);
    process.exitCode = 2;
  }
}

module.exports = { initAgent, scriptProblem, cmdInitAgent };
