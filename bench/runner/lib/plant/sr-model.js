// SPDX-License-Identifier: Apache-2.0
'use strict';

// The SO-101 model pre-fetch (DEBT D-431). A gateway runs with an almost empty environment, where the model download fails;
// so before any gateway starts, `bench run --plant-arm-body so101` and `bench sim --plants so101` run sim.arm_sr_fetch with
// the runner's own environment, into one pinned cache. The cache then goes into the runner's environment, and every gateway
// (gateway-proc.js, the sim host) gets it and fetches nothing.

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CACHE_ENV = 'ROBOT_DESCRIPTIONS_CACHE';
const PHYSICAL = path.join(__dirname, '..', '..', '..', 'physical');
const FETCH_TIMEOUT_MS = 600000;

/**
 * Fetches the SO-101 model files with `python` (one with strands-robots) unless they are already cached, and sets `env`'s
 * ROBOT_DESCRIPTIONS_CACHE to the cache (`env` is process.env unless a test passes another). Returns `{cache, model}`.
 * Throws an Error with the fetcher's own reason (offline, no strands-robots) when it fails.
 */
function prefetchSrModel(python, { env = process.env } = {}) {
  const r = spawnSync(python, ['-m', 'sim.arm_sr_fetch'], { cwd: PHYSICAL, env: { ...process.env, ...env }, encoding: 'utf8', timeout: FETCH_TIMEOUT_MS });
  if (r.error) throw new Error(`could not run ${python} -m sim.arm_sr_fetch to fetch the SO-101 model: ${r.error.message}`);
  if (r.status !== 0) throw new Error(String(r.stderr).trim().split('\n').at(-1) || `sim.arm_sr_fetch exited ${r.status}`);
  const out = JSON.parse(r.stdout);
  env[CACHE_ENV] = out.cache;
  return out;
}

/** The prefetch for arm body `armBody`: `prefetch(python)` for the SO-101, null for our own arm (no fetch needed). */
const srModelFor = (armBody, python, prefetch = prefetchSrModel) => (armBody === 'so101' ? prefetch(python) : null);

module.exports = { prefetchSrModel, srModelFor, CACHE_ENV };
