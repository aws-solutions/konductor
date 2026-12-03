// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/ops/prompt-fixes/refssplit.js, the free helper of study R (run-refs-split.sh): the run cells and their forecast, the arms
// built on the frozen v5q arm (the frozen tree is never written), the check that stops a changed arm, the prefix files and the
// refused-read check that stops the study. A small git repository stands in for konductor. No model call.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const R = require('../../ops/prompt-fixes/refssplit.js');
const { treeHash } = require('../../ops/prompt-fixes/carddemo-git.js');
const { mkScratch } = require('./scratch.js');

const manifest = R.loadManifest();
const SKILLS = manifest.source.skills;

// ---- cells and forecast ----

test('cells (the re-test, Fable 2026-12-02): 15 runs, fs and get x6, readable x3, no baseline; every run once, in rep order', () => {
  const cells = R.cells(manifest);
  assert.equal(cells.length, 15);
  assert.equal(new Set(cells.map((c) => `${c.task} ${c.arm} ${c.rep}`)).size, 15);
  assert.deepEqual(cells.slice(0, 5).map((c) => `${c.arm}:${c.task}:${c.rep}`), [
    'refs-split-get:refs-split-edge-tls:1', 'refs-split-get:refs-split-policy-check:1', 'refs-split-fs:refs-split-edge-tls:1', 'refs-split-fs:refs-split-policy-check:1', 'refs-split-readable:refs-split-edge-tls-readable:1',
  ]);
  // Interleaved (Fable): a cap stop after any whole rep leaves the arms even; a stop inside a rep leaves them within one task.
  const upTo = (n) => cells.slice(0, n).reduce((a, c) => ({ ...a, [c.arm]: (a[c.arm] || 0) + 1 }), {});
  assert.deepEqual(upTo(5), { 'refs-split-get': 2, 'refs-split-fs': 2, 'refs-split-readable': 1 });
  assert.deepEqual(upTo(10), { 'refs-split-get': 4, 'refs-split-fs': 4, 'refs-split-readable': 2 });
  const count = (arm) => cells.filter((c) => c.arm === arm).length;
  assert.deepEqual([count('refs-split-fs'), count('refs-split-get'), count('refs-split-readable'), count('refs-split-base')], [6, 6, 3, 0]);
  const reps = cells.map((c) => c.rep);
  assert.deepEqual(reps, [...reps].sort((a, b) => a - b), 'rep order');
});

test('forecast: 15 runs at about 5 a run (mid 75); every run at its hard limit 7 would be 105, so the cap of 100 stops it first', () => {
  const f = R.forecast(manifest);
  assert.equal(f.runs, 15);
  assert.equal(f.mid, 75);
  assert.equal(f.worst, 105);
  assert.ok(f.mid <= f.cap);
  assert.ok(f.worst > f.cap, 'the cap, not the limit, holds the worst case: a run starts only while its limit is left');
  assert.equal(f.limit, 7);
  assert.equal(f.cap, 100);
});

// ---- arms ----

function mkRepo() {
  const repo = mkScratch('refs-split-repo-');
  const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
  const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true }); fs.writeFileSync(path.join(repo, rel), text); };
  git('init', '-q');
  for (const s of SKILLS) put(`skills/${s}/SKILL.md`, `old core of ${s}\n`);
  put('skills/other/SKILL.md', 'other\n');
  put('mcp/servers/skill-lookup/src/handlers.rs', 'old handlers\n');
  put('mcp/servers/skill-lookup/src/index.rs', 'index\n');
  git('add', '-A'); git('commit', '-q', '-m', 'main');
  const mainSha = git('rev-parse', 'HEAD');
  for (const s of SKILLS) { put(`skills/${s}/SKILL.md`, `split core of ${s}\n`); put(`skills/${s}/references/ref.md`, `reference of ${s}\n`); }
  git('add', '-A'); git('commit', '-q', '-m', 'split');
  const skillsSha = git('rev-parse', 'HEAD');
  put('mcp/servers/skill-lookup/src/handlers.rs', 'new handlers with get_skill_reference\n');
  put('mcp/servers/skill-lookup/tests/get_skill_shakedown.rs', 'shakedown\n');
  git('add', '-A'); git('commit', '-q', '-m', 'server');
  const serverSha = git('rev-parse', 'HEAD');
  return { repo, source: { ...manifest.source, mainSha, skillsSha, serverSha, edits: [] } };
}

function mkFrozen(root) {
  const tree = path.join(root, 'frozen', 'tree');
  for (const s of SKILLS) { fs.mkdirSync(path.join(tree, 'skills', s, 'references'), { recursive: true }); fs.writeFileSync(path.join(tree, 'skills', s, 'SKILL.md'), `v5q core of ${s}\n`); fs.writeFileSync(path.join(tree, 'skills', s, 'references', 'stale.md'), 'stale\n'); }
  fs.mkdirSync(path.join(tree, 'skills', 'other'), { recursive: true });
  fs.writeFileSync(path.join(tree, 'skills', 'other', 'SKILL.md'), 'other, edited by v5q\n');
  fs.mkdirSync(path.join(tree, 'mcp', 'servers', 'skill-lookup', 'src'), { recursive: true });
  fs.writeFileSync(path.join(tree, 'mcp', 'servers', 'skill-lookup', 'src', 'handlers.rs'), 'v5q handlers\n');
  fs.writeFileSync(path.join(tree, 'mcp', 'servers', 'skill-lookup', 'src', 'index.rs'), 'index\n');
  fs.mkdirSync(path.join(tree, 'context'), { recursive: true });
  fs.writeFileSync(path.join(tree, 'context', 'k-core-rules.md'), 'v5q rules\n');
  return `konductor-adaptive-v5q=dir:${tree}`;
}

const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

test('buildArms: the fs arm is the frozen tree with the five skills replaced, the get arm adds the server files, the frozen tree is untouched', () => {
  const { repo, source } = mkRepo();
  const root = mkScratch('refs-split-arms-');
  const frozen = mkFrozen(root);
  const before = treeHash(R.armDir(frozen));
  const out = path.join(root, 'out');
  const a = R.buildArms({ repo, frozenArm: frozen, out, source });
  assert.equal(treeHash(R.armDir(frozen)), before, 'the frozen tree is read only');

  const fs1 = R.armDir(a.specs['refs-split-fs']);
  const get = R.armDir(a.specs['refs-split-get']);
  for (const s of SKILLS) {
    assert.equal(read(fs1, 'skills', s, 'SKILL.md'), `split core of ${s}\n`);
    assert.equal(read(fs1, 'skills', s, 'references', 'ref.md'), `reference of ${s}\n`);
    assert.ok(!fs.existsSync(path.join(fs1, 'skills', s, 'references', 'stale.md')), 'a stale file of the old skill folder is gone');
  }
  assert.equal(read(fs1, 'skills', 'other', 'SKILL.md'), 'other, edited by v5q\n', 'other skills keep the v5q text');
  assert.equal(read(fs1, 'context', 'k-core-rules.md'), 'v5q rules\n');
  assert.equal(read(fs1, 'mcp', 'servers', 'skill-lookup', 'src', 'handlers.rs'), 'v5q handlers\n', 'the fs arm keeps the arm\'s own server');

  assert.equal(read(get, 'mcp', 'servers', 'skill-lookup', 'src', 'handlers.rs'), 'new handlers with get_skill_reference\n');
  assert.equal(read(get, 'mcp', 'servers', 'skill-lookup', 'tests', 'get_skill_shakedown.rs'), 'shakedown\n');
  assert.equal(read(get, 'mcp', 'servers', 'skill-lookup', 'src', 'index.rs'), 'index\n', 'files the server commit did not change stay');
  for (const s of SKILLS) assert.equal(read(get, 'skills', s, 'SKILL.md'), `split core of ${s}\n`);

  assert.equal(a.specs['refs-split-readable'], a.specs['refs-split-fs'].replace('refs-split-fs=', 'refs-split-readable='), 'the readable arm shares the fs tree: its file is in the workspace and the file tool is its route (Fable, 2026-12-02)');
  assert.equal(a.specs['refs-split-base'], frozen.replace('konductor-adaptive-v5q=', 'refs-split-base='), 'the baseline arm is the frozen arm itself');
  assert.ok(fs.existsSync(path.join(out, 'arms.json')));
  assert.notEqual(a.treeHashes['refs-split-fs'], a.treeHashes['refs-split-get']);
});

test('buildArms lays the manifest edits on the split skills of the fs and get trees, each anchor exactly once; a missing or doubled anchor stops it', () => {
  const { repo, source } = mkRepo();
  const root = mkScratch('refs-split-edits-');
  const frozen = mkFrozen(root);
  const edits = [{ file: `skills/${SKILLS[0]}/references/ref.md`, find: `reference of ${SKILLS[0]}\n`, replace: `reference of ${SKILLS[0]}\nplanted CODE-1\n` }];
  const a = R.buildArms({ repo, frozenArm: frozen, out: path.join(root, 'out'), source: { ...source, edits } });
  for (const arm of ['refs-split-fs', 'refs-split-get']) assert.equal(read(R.armDir(a.specs[arm]), 'skills', SKILLS[0], 'references', 'ref.md'), `reference of ${SKILLS[0]}\nplanted CODE-1\n`, arm);
  assert.equal(read(R.armDir(frozen), 'skills', SKILLS[0], 'SKILL.md'), `v5q core of ${SKILLS[0]}\n`, 'the frozen tree is not edited');
  assert.throws(() => R.buildArms({ repo, frozenArm: frozen, out: path.join(root, 'o2'), source: { ...source, edits: [{ ...edits[0], find: 'nowhere' }] } }), /appears 0 times/);
  assert.throws(() => R.applyEdit('a b a', { file: 'f', find: 'a', replace: 'x' }), /appears 2 times/);
});

test('the get arm has the reference route in its server, the fs arm and the readable control have none; both reference arms carry the references in the skills folder; a server without the route stops the build', () => {
  const { repo, source } = mkRepo();
  const root = mkScratch('refs-split-route-');
  const frozen = mkFrozen(root);
  const a = R.buildArms({ repo, frozenArm: frozen, out: path.join(root, 'out'), source });
  for (const [name, arm] of Object.entries(manifest.arms)) {
    const handlers = read(R.armDir(a.specs[name]), 'mcp', 'servers', 'skill-lookup', 'src', 'handlers.rs');
    assert.equal(handlers.includes('get_skill_reference'), arm.route === 'both', name);
  }
  assert.equal(manifest.arms['refs-split-readable'].route, 'fs');
  for (const arm of ['refs-split-fs', 'refs-split-get']) for (const s of SKILLS) assert.ok(fs.existsSync(path.join(R.armDir(a.specs[arm]), 'skills', s, 'references', 'ref.md')), `${arm}: ${s} reference in the skills folder`);
  assert.throws(() => R.buildArms({ repo, frozenArm: frozen, out: path.join(root, 'o2'), source: { ...source, serverSha: source.mainSha } }), /changes no file|no reference route/);
  assert.match(R.routeGap({ 'refs-split-get': `refs-split-get=dir:${R.armDir(a.specs['refs-split-fs'])}` }, { 'refs-split-get': { route: 'both' } }), /refs-split-get is meant to read through get_skill but its server has no reference route/);
});

test('buildArms is repeatable: a second build gives the same tree hashes and leaves nothing of the first', () => {
  const { repo, source } = mkRepo();
  const root = mkScratch('refs-split-arms2-');
  const frozen = mkFrozen(root);
  const out = path.join(root, 'out');
  const one = R.buildArms({ repo, frozenArm: frozen, out, source });
  const two = R.buildArms({ repo, frozenArm: frozen, out, source });
  assert.deepEqual(two.treeHashes, one.treeHashes);
});

test('buildArms refuses a missing commit, a skill missing at the skills commit, and a server commit that changes no server file', () => {
  const { repo, source } = mkRepo();
  const root = mkScratch('refs-split-arms3-');
  const frozen = mkFrozen(root);
  assert.throws(() => R.buildArms({ repo, frozenArm: frozen, out: path.join(root, 'o1'), source: { ...source, skillsSha: '0'.repeat(40) } }), /skills commit .* is not in/);
  assert.throws(() => R.buildArms({ repo, frozenArm: frozen, out: path.join(root, 'o2'), source: { ...source, skills: [...SKILLS, 'no-such-skill'] } }), /no-such-skill/);
  assert.throws(() => R.buildArms({ repo, frozenArm: frozen, out: path.join(root, 'o3'), source: { ...source, serverSha: source.skillsSha } }), /changes no file under mcp/);
});

test('checkArms: intact trees pass; a changed arm tree, a changed frozen base, or a missing record is named', () => {
  const { repo, source } = mkRepo();
  const root = mkScratch('refs-split-check-');
  const frozen = mkFrozen(root);
  const out = path.join(root, 'out');
  const a = R.buildArms({ repo, frozenArm: frozen, out, source });
  assert.equal(R.checkArms(out), '');
  fs.appendFileSync(path.join(R.armDir(a.specs['refs-split-get']), 'skills', SKILLS[0], 'SKILL.md'), 'edit\n');
  assert.match(R.checkArms(out), /refs-split-get tree changed after it was frozen/);
  R.buildArms({ repo, frozenArm: frozen, out, source });
  assert.equal(R.checkArms(out), '');
  fs.appendFileSync(path.join(R.armDir(frozen), 'context', 'k-core-rules.md'), 'edit\n');
  assert.match(R.checkArms(out), /refs-split-base tree changed after it was frozen/);
  assert.match(R.checkArms(path.join(root, 'none')), /no arms record/);
});

test('the frozen arm must carry the approved hash: another variant hash is refused before any copy', () => {
  assert.equal(R.checkBase({ variantHash: manifest.source.baseArmHash }, manifest.source), '');
  assert.match(R.checkBase({ variantHash: 'a'.repeat(64) }, manifest.source), /frozen v5q arm is aaaaaaaaaaaa, not e978eb0f999a/);
  assert.match(R.checkBase(null, manifest.source), /no frozen v5q plan/);
});

// ---- prefix files ----

test('prefixFor writes one forced-load prefix per task skill, named by the skill, with the get_skill load clause', () => {
  const root = mkScratch('refs-split-prefix-');
  const files = R.writePrefixes(root, manifest);
  assert.deepEqual(Object.keys(files).sort(), ['iam-policy-design', 'policy-validation']);
  for (const [skill, f] of Object.entries(files)) {
    assert.ok(read(f).includes(`"${skill}"`) || read(f).includes(skill), skill);
    assert.match(read(f), /get_skill/);
    assert.doesNotMatch(read(f), /reference|references\/|file/i, 'the prefix must not tell the model to read a reference');
  }
});

// ---- the stop rule ----

const FILE = `# Security controls\n${'Guidance line.\n'.repeat(40)}`;
let seq = 0;
const ev = (update) => ({ type: 'sessionUpdate', data: { sessionId: 's', update } });
function tool(events, title, rawInput, message, status = 'completed', kind) {
  const toolCallId = `t${++seq}`;
  events.push(ev({ sessionUpdate: 'tool_call', toolCallId, title, kind, rawInput }), ev({ sessionUpdate: 'tool_call_update', toolCallId, status, rawOutput: { message } }));
}
function mkRun(root, arm, events) {
  const dir = path.join(root, 'RUN', 'refs-split-edge-tls', arm, 'r1', 'refs-split-edge-tls', '1');
  fs.mkdirSync(path.join(dir, 'workspace'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'stream.jsonl'), [{ type: 'runStarted', data: {} }, ...events, { type: 'runFinished', data: { status: 'success', finalText: 'ok' } }].map((x) => JSON.stringify(x)).join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ armId: arm, taskId: 'refs-split-edge-tls', replicate: 1, agent: 'k-architect', status: 'success', creditsCharged: 3 }));
  fs.writeFileSync(path.join(dir, 'workspace', 'x.md'), 'x\n');
  return path.join(root, 'RUN');
}
const loadTools = (e) => tool(e, 'Tool Load', { id: 'tool::konductor-skills::get_skill' }, '{"loaded":[{"tool_id":"tool::konductor-skills::get_skill"}],"not_found":[]}');
const getSkill = (e, name, ok = true) => tool(e, '@konductor-skills/get_skill', { tool_id: 'tool::konductor-skills::get_skill', arguments: { name } }, ok ? JSON.stringify({ name, content: '---\nname: x\n---\nbody' }) : 'Error: skill not found', ok ? 'completed' : 'failed');
const SKILL_FILE = '/home/u/.konductor/skills/iam-policy-design/references/security-controls.md';

test('refused: a refused file read is reported with its verbatim message; an error or a good read is not', () => {
  const refused = [];
  loadTools(refused); getSkill(refused, 'iam-policy-design');
  tool(refused, 'Read File', { path: SKILL_FILE }, `Path ${SKILL_FILE} is outside the workspace and cannot be read.`, 'failed', 'read');
  const r1 = R.refused(mkRun(mkScratch('refs-split-ref-'), 'refs-split-fs', refused), manifest);
  assert.equal(r1.length, 1);
  assert.match(r1[0].message, /outside the workspace/);
  assert.equal(r1[0].path, SKILL_FILE);

  const errored = [];
  loadTools(errored); getSkill(errored, 'iam-policy-design');
  getSkill(errored, 'iam-policy-design/references/security-controls.md', false);
  tool(errored, 'Read File', { path: SKILL_FILE }, 'ENOENT: no such file or directory', 'failed', 'read');
  assert.deepEqual(R.refused(mkRun(mkScratch('refs-split-err-'), 'refs-split-fs', errored), manifest), []);

  const ok = [];
  loadTools(ok); getSkill(ok, 'iam-policy-design'); tool(ok, 'Read File', { path: SKILL_FILE }, FILE, 'completed', 'read');
  assert.deepEqual(R.refused(mkRun(mkScratch('refs-split-ok-'), 'refs-split-fs', ok), manifest), []);
  assert.deepEqual(R.refused(path.join(mkScratch('refs-split-none-'), 'nope'), manifest), []);
});

// The CLI builds from the manifest's source; the stub repo has none of the manifest's edit anchors, so the CLI reads a copy without edits.
const NO_EDITS = path.join(mkScratch('refs-split-cli-manifest-'), 'manifest.json');
fs.writeFileSync(NO_EDITS, JSON.stringify({ ...manifest, source: { ...manifest.source, edits: [] } }));
const cli = (...a) => { try { return { code: 0, out: execFileSync(process.execPath, [path.join(__dirname, '..', '..', 'ops', 'prompt-fixes', 'refssplit.js'), ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, REFS_SPLIT_MANIFEST: NO_EDITS } }) }; } catch (e) { return { code: e.status, out: `${e.stdout}${e.stderr}` }; } };

test('the CLI: check-base, build-arms, check-arms, spec, prefixes and refused', () => {
  const { repo, source } = mkRepo();
  const root = mkScratch('refs-split-cli-');
  const frozen = mkFrozen(root);
  // check-base reads DIR/plan.json
  const plan = path.join(root, 'v5q');
  fs.mkdirSync(plan, { recursive: true });
  assert.match(cli('check-base', plan).out, /no frozen v5q plan/);
  assert.equal(cli('check-base', plan).code, 1);
  fs.writeFileSync(path.join(plan, 'plan.json'), JSON.stringify({ arm: frozen, variantHash: 'b'.repeat(64) }));
  assert.match(cli('check-base', plan).out, /not e978eb0f999a/);
  fs.writeFileSync(path.join(plan, 'plan.json'), JSON.stringify({ arm: frozen, variantHash: manifest.source.baseArmHash }));
  assert.deepEqual(cli('check-base', plan), { code: 0, out: '' });
  assert.equal(cli('frozen-arm', plan).out.trim(), frozen);

  const out = path.join(root, 'out');
  const built = cli('build-arms', '--repo', repo, '--frozen', frozen, '--out', out, '--main', source.mainSha, '--skills', source.skillsSha, '--server', source.serverSha);
  assert.equal(built.code, 0, built.out);
  assert.equal(cli('check-arms', out).code, 0);
  assert.match(cli('spec', out, 'refs-split-get').out.trim(), /^refs-split-get=dir:.*\/refs-split-get\/tree$/);
  assert.equal(cli('spec', out, 'nope').code, 1);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(out, 'arms.json'), 'utf8')).specs).sort(), ['refs-split-base', 'refs-split-fs', 'refs-split-get', 'refs-split-readable']);
  fs.appendFileSync(path.join(R.armDir(cli('spec', out, 'refs-split-fs').out.trim()), 'context', 'k-core-rules.md'), 'x');
  assert.match(cli('check-arms', out).out, /refs-split-fs tree changed/);

  const files = cli('prefixes', out);
  assert.equal(files.code, 0);
  assert.equal(files.out.trim().split('\n').length, 2);
  assert.ok(fs.existsSync(path.join(out, 'prefix', 'iam-policy-design.txt')));
  assert.equal(cli('prefix-of', out, 'refs-split-policy-check').out.trim(), path.join(out, 'prefix', 'policy-validation.txt'));

  const runs = mkScratch('refs-split-cli-runs-');
  assert.deepEqual(cli('refused', runs), { code: 0, out: '' });
  const bad = [];
  loadTools(bad); getSkill(bad, 'iam-policy-design');
  tool(bad, 'Read File', { path: SKILL_FILE }, 'Path is outside the workspace and cannot be read.', 'failed', 'read');
  const refusedRuns = mkRun(mkScratch('refs-split-cli-bad-'), 'refs-split-fs', bad);
  const r = cli('refused', refusedRuns);
  assert.equal(r.code, 1);
  assert.match(r.out, /refs-split-fs refs-split-edge-tls r1: .*outside the workspace/);
});

test('the CLI: build-arms --no-edits builds the same trees without the manifest edits (study T, Fable 2026-12-03: T tests the cores as split, not with study R pointer lines)', () => {
  const { repo, source } = mkRepo();
  const root = mkScratch('refs-split-noedits-');
  const frozen = mkFrozen(root);
  // A manifest whose edit has no anchor in the stub repo: a build with edits stops, one with --no-edits does not lay it.
  const m = path.join(root, 'manifest.json');
  fs.writeFileSync(m, JSON.stringify({ ...manifest, source: { ...manifest.source, edits: [{ file: `skills/${SKILLS[0]}/SKILL.md`, find: 'no such anchor', replace: 'x' }] } }));
  const run = (...a) => { try { return { code: 0, out: execFileSync(process.execPath, [path.join(__dirname, '..', '..', 'ops', 'prompt-fixes', 'refssplit.js'), ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, REFS_SPLIT_MANIFEST: m } }) }; } catch (e) { return { code: e.status, out: `${e.stdout}${e.stderr}` }; } };
  const shas = ['--main', source.mainSha, '--skills', source.skillsSha, '--server', source.serverSha];
  assert.notEqual(run('build-arms', '--repo', repo, '--frozen', frozen, '--out', path.join(root, 'a'), ...shas).code, 0, 'with edits the missing anchor stops it');
  const out = path.join(root, 'b');
  const built = run('build-arms', '--repo', repo, '--frozen', frozen, '--out', out, ...shas, '--no-edits');
  assert.equal(built.code, 0, built.out);
  assert.equal(read(path.join(out, 'arms', 'refs-split-fs', 'tree'), 'skills', SKILLS[0], 'SKILL.md'), `split core of ${SKILLS[0]}\n`);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'arms.json'), 'utf8')).source.edits, [], 'the record says no edit was laid');
  assert.equal(run('check-arms', out).code, 0);
});

test('the CLI: cells, forecast, tasks of an arm, prefix and the usage error', () => {
  const run = (...a) => { try { return { code: 0, out: execFileSync(process.execPath, [path.join(__dirname, '..', '..', 'ops', 'prompt-fixes', 'refssplit.js'), ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; } catch (e) { return { code: e.status, out: e.stdout + e.stderr }; } };
  const cells = run('cells');
  assert.equal(cells.code, 0);
  assert.equal(cells.out.trim().split('\n').length, 15);
  assert.match(cells.out.split('\n')[0], /^refs-split-edge-tls refs-split-get 1$/);
  assert.match(run('forecast').out, /15 runs, mid 75, high 120, worst case 105 of the cap 100 \(limit 7 a run\)/);
  assert.equal(run('skill-of', 'refs-split-policy-check').out.trim(), 'policy-validation');
  assert.equal(run('bogus').code, 64);
});
