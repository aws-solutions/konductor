// SPDX-License-Identifier: Apache-2.0
'use strict';

// `plant-trace --replay3d` (B-041, FR-41 v2): a 3D replay of an arm trial you can scrub and turn, inside the static trace page.
// This side reads the logged poses (through plants/arm-sim/sim/arm_replay3d.py, one source for the poses-to-frames path), copies
// the official MuJoCo 3.13.0 WebAssembly build into the page, and writes the markup. The page's script (client.js) loads the
// model, sets each frame's qpos, calls mj_forward and draws on a canvas. Nothing is fetched at view time. Opt-in: with no
// --replay3d the page has none of this. Calls no model and no network.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');
const { esc } = require('../html.js');
const { PlantTraceError } = require('../load.js');
const { armPython, hasPoses } = require('../frames.js');

const PHYSICAL = path.join(__dirname, '..', '..', '..', 'physical');
const MUJOCO_VERSION = '3.13.0';
const TIMEOUT_MS = 60000;
const IMPORT_BASE = "'file:///mujoco.js'";
const read = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8');

/**
 * `{data, unavailable}` for the arm trial in `dir`, or null when it is not an arm trial (its world log has no poses). `data` is
 * `{xml, frames: [{t_ms, qpos}], moments: [{cause, why, index}]}`, or null with `unavailable` saying why not. The data needs
 * no MuJoCo, so any Python 3 will do: `python` (a path), else the arm Python, else python3.
 */
function replayFor(dir, { python } = {}) {
  let world;
  try { world = fs.readFileSync(path.join(dir, 'plant', 'world.jsonl'), 'utf8'); } catch { return null; }
  if (!hasPoses(world)) return null;
  const bin = typeof python === 'string' ? python : (armPython() || 'python3');
  const r = spawnSync(bin, ['-m', 'sim.arm_replay3d', path.join(dir, 'plant', 'gateway.jsonl'), path.join(dir, 'plant', 'world.jsonl')], { cwd: PHYSICAL, encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: 256 * 1024 * 1024 });
  if (r.error || r.status !== 0) return { data: null, unavailable: `Python could not run sim.arm_replay3d (${r.error?.message ?? `exit ${r.status}: ${String(r.stderr).trim().split('\n').at(-1)}`})` };
  try {
    const data = JSON.parse(r.stdout);
    return data?.unavailable ? { data: null, unavailable: data.unavailable } : { data, unavailable: null };
  } catch {
    return { data: null, unavailable: 'sim.arm_replay3d printed something that is not JSON' };
  }
}

/**
 * The MuJoCo files of the unpacked npm package `mujoco-dir` (`npm pack @mujoco/mujoco@3.13.0`, then untar): `{js, wasmGz}`, the
 * glue as base64 and the wasm gzipped as base64 (the page unzips it with DecompressionStream). Throws PlantTraceError when
 * the dir is not that package at 3.13.0, the version of the physics the arm is pinned to.
 */
function readAssets(mujocoDir) {
  const fail = (why) => new PlantTraceError(`--replay3d ${mujocoDir}: ${why}. Give the unpacked npm package @mujoco/mujoco ${MUJOCO_VERSION} (npm pack @mujoco/mujoco@${MUJOCO_VERSION}, then untar it)`);
  let version;
  try { version = JSON.parse(fs.readFileSync(path.join(mujocoDir, 'package.json'), 'utf8')).version; } catch { throw fail('cannot read package.json'); }
  if (version !== MUJOCO_VERSION) throw fail(`the package is version ${version}, the arm is pinned to ${MUJOCO_VERSION}`);
  let glue, wasm;
  try {
    glue = fs.readFileSync(path.join(mujocoDir, 'mujoco.js'), 'utf8');
    wasm = fs.readFileSync(path.join(mujocoDir, 'mujoco.wasm'));
  } catch { throw fail('cannot read mujoco.js and mujoco.wasm'); }
  if (!glue.includes('import.meta.url')) throw fail('mujoco.js no longer uses import.meta.url, so the blob-import fix in readAssets no longer applies');
  // The page imports the glue from a blob, where import.meta.url is not a base for new URL(); the wasm is handed over as bytes, so any base will do.
  return { js: Buffer.from(glue.replaceAll('import.meta.url', IMPORT_BASE)).toString('base64'), wasmGz: zlib.gzipSync(wasm, { level: 9 }).toString('base64') };
}

/** JSON that can sit in a <script> block: no `<` can start a closing tag. */
const scriptJson = (value) => JSON.stringify(value).replace(/</g, '\\u003c');

/** The block that goes once in the page: the MuJoCo glue and wasm as inert text, then geom.js and the client script. */
const sharedBlock = (assets) => `${assetBlocks(assets)}${scriptSources().map((s) => `<script>${s}</script>`).join('')}`;

/** One run's 3D replay section (`lane` is its index), or its note when the data could not be made. */
function runBlock(replay, lane) {
  if (!replay.data) return `<p class="note">3D replay not drawn: ${esc(replay.unavailable)}</p>`;
  const { frames, moments } = replay.data;
  const buttons = moments.map((m) => `<button type="button" class="r3d-moment" data-index="${esc(m.index)}">${esc(m.cause)}: ${esc(m.why)}</button>`).join('');
  return `<div class="r3d" data-lane="${lane}">
<p class="eyebrow">3D replay</p>
<p class="note">The 3D replay is drawn in this page by the MuJoCo ${MUJOCO_VERSION} WebAssembly build: one frame per logged pose (${frames.length}), loaded with mj_forward, no physics run again. The still frames above were drawn by MuJoCo's own native renderer. Drag to turn, scroll to zoom.</p>
<button type="button" id="r3d-load-${lane}">Load the 3D replay</button>
<div id="r3d-body-${lane}" hidden>
<canvas id="r3d-canvas-${lane}" width="720" height="440" role="img" aria-label="3D view of the arm cell at the chosen frame"></canvas>
<div class="r3d-bar"><button type="button" id="r3d-play-${lane}">Play</button><input type="range" id="r3d-slider-${lane}" min="0" max="${frames.length - 1}" value="0" aria-label="Replay position"><span id="r3d-time-${lane}" class="na"></span></div>
<div class="r3d-moments">${buttons}</div>
</div>
<script type="application/json" id="r3d-data-${lane}">${scriptJson(replay.data)}</script>
</div>`;
}

/** The page's replay script sources in load order (geom.js, player.js, client.js), for a page that hashes its scripts (`bench sim`). */
const scriptSources = () => ['geom.js', 'player.js', 'client.js'].map(read);

/** The two inert text blocks that carry the MuJoCo glue and wasm; the page's script reads them by id. */
const assetBlocks = (assets) => `<script type="text/plain" id="r3d-js">${assets.js}</script><script type="text/plain" id="r3d-wasm">${assets.wasmGz}</script>`;

module.exports = { replayFor, readAssets, runBlock, sharedBlock, scriptSources, assetBlocks, MUJOCO_VERSION };
