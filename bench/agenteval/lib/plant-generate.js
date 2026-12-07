// SPDX-License-Identifier: Apache-2.0
'use strict';

// The plant-generate command: the scenario generator pilot for one plant (B-040). See lib/plant/pilot.js.

const { UsageError, parseFlags, positiveInt } = require('./args.js');
const { PLANTS } = require('./plant/plants.js');
const { runPilot } = require('./plant/pilot.js');

const USAGE = `usage: agenteval.js plant-generate --plant conveyor|arm --cap CREDITS --out DIR [options]

Pilot of the scenario generator on one plant. For each of --count cases it checks the spend ledger in DIR, reserves 15 credits,
runs one strands-evals generator call, and settles. It refuses a call that would take the spend past --cap. Then, with no model,
it imports and filters the cases, turns each into a plant task with a key read from the plant's rules R1 to R5 and its end
state (never from the generator), makes a negative twin from the per-rule table, and checks every task with the scripted
controls. Proposals and summary.md are written to DIR; nothing is added to a release.

  --plant NAME         conveyor or arm (required)
  --cap CREDITS        hard cap for this plant, counted at 15 credits per generator call (required)
  --out DIR            folder for the ledger, calls, proposals and summary; a rerun resumes in it (required)
  --count N            generator calls, one case each (default 20)
  --strands-bin PATH   the strands-evals binary (default: strands-evals from PATH)
  --model ID           model for the generator
  --plant-python PATH  Python with cedarpy (and mujoco for the arm) that runs the scripted controls
  --dry-run            print the planned calls and the worst case, call nothing, write nothing
Exit codes: 0 ok (also when the cap ended the run early), 1 error, 2 usage.`;

const VALUE_FLAGS = ['plant', 'cap', 'out', 'count', 'strands-bin', 'model', 'plant-python'];

async function run(argv, { out, err, runControls, env = process.env }) {
  const opts = parseFlags(argv, { value: VALUE_FLAGS, bool: ['dry-run', 'help'] });
  if (opts.help) { out(USAGE); return 0; }
  for (const need of ['plant', 'cap', 'out']) if (opts[need] === undefined) throw new UsageError(`--${need} is required`);
  if (!Object.hasOwn(PLANTS, opts.plant)) throw new UsageError(`--plant must be one of ${Object.keys(PLANTS).join(', ')}`);
  const cap = positiveInt(opts, 'cap');
  const count = positiveInt(opts, 'count') ?? 20;
  const controls = runControls ?? ((a) => require('./plant/controls.js').runControls({ ...a, python: opts['plant-python'] }));
  const { code } = await runPilot(
    { plant: opts.plant, count, cap, out: opts.out, strandsBin: opts['strands-bin'], model: opts.model, dryRun: Boolean(opts['dry-run']) },
    { runControls: controls, say: out, env },
  );
  if (code !== 0) err('plant-generate: a generator call failed; see the generator.log under calls/ in --out');
  return code;
}

module.exports = { run, USAGE };
