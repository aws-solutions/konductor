// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-393: a plant suite must hide the checkout (walls.js requireCheckoutHidden), but a scripted control passed as
// --kiro-bin lives in it and loads bench modules by relative path. The suite copies the control folder and those
// modules outside the hidden tree, so the control starts under the hide. Only control suites are staged; a real
// agent is a pinned binary outside the checkout and never goes through here.

const fs = require('node:fs');
const path = require('node:path');

const BENCH = path.join(__dirname, '..', '..', '..');
const CONTROLS = path.join(BENCH, 'physical', 'controls');
// The bench folders a control loads (plant-control.js, arm-control.js and what they require, plus the plant and
// plugin descriptors the registry reads). shortcut: a fixed list, not a traced closure; the stage test fails when a
// control loads a module from outside it, so widen the list then.
const STAGE_DIRS = ['physical/controls', 'plugins', 'sdk', 'core', 'runner/lib', 'plants'];
const SKIP = new Set(['node_modules', '__pycache__', '.venv']);

const realOrSame = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const inside = (p, dir) => p === dir || p.startsWith(dir + path.sep);

/**
 * The --kiro-bin a control suite should run. `bin` is the given path, `hide` the --hide list, `stageParent` a folder
 * outside every hide that the suite removes when it ends. Returns `bin` when no hide covers it, the staged copy's
 * path when a hide covers a bench control, or null when a hide covers a file that is not a bench control.
 */
function stageControlBin({ bin, hide = [], stageParent }) {
  const real = realOrSame(bin);
  if (!hide.some((h) => inside(real, realOrSame(h)))) return bin;
  const controls = realOrSame(CONTROLS);
  if (!inside(real, controls)) return null;
  const root = path.join(stageParent, 'control-bench');
  const bench = realOrSame(BENCH);
  for (const rel of STAGE_DIRS) {
    fs.cpSync(path.join(bench, rel), path.join(root, rel), { recursive: true, filter: (src) => !SKIP.has(path.basename(src)) });
  }
  return path.join(root, 'physical', 'controls', path.relative(controls, real));
}

module.exports = { stageControlBin, STAGE_DIRS };
