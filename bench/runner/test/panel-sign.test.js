// SPDX-License-Identifier: Apache-2.0
'use strict';

// `panel.js sign DRAFT PACK --owner` is the owner's one step for the panel file (D-329/330/331): it sets signedBy to
// "owner" and chosenAt to now, writes <DRAFT's folder>/pack-PACK/panel.json, and runs the same check as `panel.js check`.
// A failed check leaves no panel file and the draft as it was. No model call; the calibration is the fixture's own.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { loadPack } = require('../../judge/pack/load.js');
const { calibrationFixture, writePanelFile } = require('./panel-fixture.js');

const PANEL_JS = path.join(__dirname, '..', '..', 'ops', 'pack-rescore', 'panel.js');
const REV = loadPack('quality').revision;
const JUDGES = ['gpt-5.6-luna', 'deepseek-3.2', 'glm-5'];

const sign = (...args) => spawnSync(process.execPath, [PANEL_JS, 'sign', ...args], { encoding: 'utf8' });

/** A draft in S/followup, unsigned, from a real calibration fixture; `opts` go to calibrationFixture. */
function draftIn(opts = {}) {
  const t = mkScratch('panel-sign-');
  const fx = calibrationFixture(t, opts);
  const draft = path.join(t, 'S', 'followup', 'panel-draft.json');
  writePanelFile(draft, fx, { judges: JUDGES, pack: REV, signedBy: 'UNSIGNED: the owner signs with panel.js sign' });
  return { draft, out: path.join(path.dirname(draft), `pack-${REV}`, 'panel.json') };
}

test('sign without --owner changes nothing', () => {
  const { draft, out } = draftIn();
  const before = fs.readFileSync(draft, 'utf8');
  const r = sign(draft, REV);
  assert.equal(r.status, 64);
  assert.match(r.stderr, /--owner/);
  assert.equal(fs.readFileSync(draft, 'utf8'), before);
  assert.equal(fs.existsSync(out), false);
});

test('sign --owner writes a signed panel.json that passes check, and leaves the draft alone', () => {
  const { draft, out } = draftIn();
  const before = fs.readFileSync(draft, 'utf8');
  const t0 = Date.now();
  const r = sign(draft, REV, '--owner');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), JUDGES.join(','));
  const p = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(p.signedBy, 'owner');
  assert.ok(Date.parse(p.chosenAt) >= t0 - 1000);
  assert.equal(fs.readFileSync(draft, 'utf8'), before);
  const c = spawnSync(process.execPath, [PANEL_JS, 'check', out, REV], { encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);
});

test('sign --owner on a draft that fails the check writes no panel file', () => {
  const { draft, out } = draftIn({ low: ['glm-5'] });
  const r = sign(draft, REV, '--owner');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /glm-5: kappa/);
  assert.equal(fs.existsSync(out), false);
  assert.deepEqual(fs.readdirSync(path.dirname(out)).filter((f) => f !== 'panel.json'), []);
});

test('sign refuses a draft that is already signed, and a missing draft', () => {
  const { draft } = draftIn();
  const d = JSON.parse(fs.readFileSync(draft, 'utf8'));
  fs.writeFileSync(draft, JSON.stringify({ ...d, signedBy: 'owner' }));
  const r = sign(draft, REV, '--owner');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /already signed/);
  assert.equal(sign(`${draft}.none`, REV, '--owner').status, 1);
});
