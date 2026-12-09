#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Helpers of run.sh. Free: reads the pinned bench, writes work dirs and results, never calls a model.
//   node prep.js family MODEL                     the model's author family (stage.js FAMILY), or "unknown"
//   node prep.js prompt KIND JOB NAME DIR ID...   prints the call's prompt; for write and recheck, fills DIR (the
//                                                 call's work dir); FROM (env) is the writer's result dir of a recheck,
//                                                 or, for a write, the earlier writer's result its fix attempt starts from
//                                                 (doc: ID is a file of the workspace reports/ folder, sent as it is)
//   node prep.js result KIND STREAM DIR OUT       keeps the call's result at OUT; exit 3 when the call left none
//   node prep.js credits STREAM                   the call's real credits from its stream, or NaN
// Needs BENCH_REPO, the pinned checkout. Write, recheck and map follow the bench's own steps: the map prompt and its
// name filter are stage.js map's, a recheck bundle and prompt are standard-recheck's, a new task's prompt is its
// batch's author prompt (lib/prompt.js).
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO = process.env.BENCH_REPO;
const { inCheckout } = require('../../../runner/lib/paths.js');
// A scenario file of the pinned checkout, which may be from before the corpus moved into the pack.
const scen = (...p) => inCheckout(REPO, 'scenarios', ...p);
const HERE = __dirname;
const RECHECK = path.join(HERE, '..', 'standard-recheck');
const stage = () => require(path.join(REPO, 'bench/scenarios/lib/stage.js'));
const readJson = (f) => require(path.join(REPO, 'bench/runner/lib/util.js')).readJson(f);
const batchOf = (id) => id.split('-')[0];
const isNew = (id) => id.startsWith('new:');
const bare = (id) => id.replace(/^new:/, '');
const node = (args, env = {}) => {
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`${args[0]}: ${r.stderr || r.stdout}`);
  return r.stdout;
};

/** Names and descriptions of every skill, SOP and agent of the pinned tree, as stage.js map shows them. */
function catalog() {
  return JSON.parse(node([scen('t1', 'catalog-descriptions.js'), REPO]));
}

/** The map prompt of one task: its request, checks and rubric against the catalogue (stage.js map's template). */
function mapPrompt(id) {
  const task = readJson(scen(batchOf(id), `${id}.json`));
  const text = JSON.stringify({ request: task.prompt, checks: task.checks, rubric: task.rubric }, null, 1);
  const list = catalog().map((c) => `- ${c.kind} ${c.name}${c.description ? `: ${c.description}` : ''}`).join('\n');
  const tmpl = fs.readFileSync(path.join(REPO, 'bench/scenarios/lib/prompts/map.md'), 'utf8');
  return tmpl.replace('{{TASK}}', () => text).replace('{{CATALOG}}', () => list);
}

const REWRITE = (ids) => `\n\n## How to work and what to leave\n\nThe current directory holds ${ids.map((i) => `\`tasks/${i}/\``).join(', ')}: \`task.json\` (the request in \`prompt\`, its \`checks\` and \`rubric\`), \`fixture/\` (the folder the agent starts in), \`hidden/\` (the hidden tests or key, copied over the folder root before they run), \`solution/\` (the reference change, an overlay on the fixture) and \`edits.md\` (earlier edits). Change these files in place; keep the task id and do not change \`version\`. Work only inside the current directory and use no network. Before you finish, run the hidden tests on the fixture with the solution laid over it, and on the untouched fixture. Then write \`rewrite.json\` in the current directory, next to \`tasks/\` and not inside a task folder: {"tasks": {"<id>": {"changed": ["paths you changed"], "why": "two or three sentences", "hiddenPass": {"solution": "n/m", "fixture": "n/m"}}}}. Then stop.\n`;

// A fix attempt's tail (D-81F, Fable 2026-12-03): only the output rules, so it cannot contradict the brief's good-play steps.
const FIX_TAIL = (ids) => `\n\n## What to leave\n\nWork on ${ids.map((i) => `\`tasks/${i}/\``).join(', ')} as the brief says, only inside the current directory, with no network. Keep the task id and do not change \`version\`. Then write \`rewrite.json\` in the current directory, next to \`tasks/\` and not inside a task folder: {"tasks": {"<id>": {"changed": ["paths you changed"], "why": "two or three sentences", "hiddenPass": {"goodPlay": "n/m", "fixture": "n/m"}}}}. Then stop.\n`;

/** Fills DIR for a write call and returns its prompt. */
function writePrompt(job, name, dir, ids) {
  // One brief per call (prompts/JOB-NAME.md), or one per job (prompts/JOB.md) when its calls share it.
  const own = path.join(HERE, 'prompts', `${job}-${name}.md`);
  const brief = fs.readFileSync(fs.existsSync(own) ? own : path.join(HERE, 'prompts', `${job}.md`), 'utf8');
  const fresh = ids.filter(isNew).map(bare);
  const old = ids.filter((i) => !isNew(i));
  if (fresh.length && old.length) throw new Error(`${name}: one write call is either new tasks or existing ones`);
  if (fresh.length > 1) throw new Error(`${name}: one new task per write call`);
  fs.mkdirSync(dir, { recursive: true });
  if (fresh.length) {
    const id = fresh[0];
    const cfg = scen(batchOf(id), 'scenario.config.js');
    return `${node([path.join(REPO, 'bench/scenarios/lib/prompt.js'), '--config', cfg, id])}\n\n${brief}`;
  }
  node([path.join(RECHECK, 'bundle.js'), dir, ...old], { BENCH_REPO: REPO });
  if (!process.env.FROM) return brief + REWRITE(old);
  for (const id of old) fixAttempt(id, dir, process.env.FROM);
  return brief + FIX_TAIL(old);
}

/**
 * A fix attempt (DEBT D-81, Fable 2026-12-03): the earlier writer's task.json and hidden tests replace the pinned ones in the
 * bundle, and good-play/<id>/ holds what the batch's dry-run good play really leaves (workspace/, its .git kept as dotgit/,
 * and final-text.txt, the BENCH_FINAL_TEXT the checks read) with failing-tests.txt, the writer's hidden tests that fail on it.
 */
function fixAttempt(id, dir, from) {
  const src = path.join(from, 'tasks', id);
  if (!fs.existsSync(path.join(src, 'task.json'))) throw new Error(`${id}: the earlier writer left no tasks/${id}/task.json in ${from}`);
  const dst = path.join(dir, 'tasks', id);
  fs.copyFileSync(path.join(src, 'task.json'), path.join(dst, 'task.json'));
  fs.rmSync(path.join(dst, 'hidden'), { recursive: true, force: true });
  fs.cpSync(path.join(src, 'hidden'), path.join(dst, 'hidden'), { recursive: true });
  goodPlay(id, dir, path.join(src, 'hidden'));
}

/**
 * Builds DIR/good-play/<id>/: what the batch's dry-run good play really leaves (workspace/, its .git kept as dotgit/, and
 * final-text.txt, the BENCH_FINAL_TEXT the checks read), the hidden tests of HIDDEN run on it (hidden-tests.tap) and the
 * ones that fail (failing-tests.txt). A fix attempt passes the earlier writer's tests; a recheck the bundle's own.
 */
function goodPlay(id, dir, hidden) {
  const { loadConfig } = require(path.join(REPO, 'bench/scenarios/lib/config.js'));
  const { playWorkspace } = require(path.join(REPO, 'bench/scenarios/lib/dry-run.js'));
  const cfg = loadConfig(require(scen(batchOf(id), 'scenario.config.js')));
  const good = path.join(dir, 'good-play', id);
  const { workspace, finalText } = playWorkspace(id, cfg, 'good', good);
  // The writer's tests on a copy of the good play, as the bench runs them: hidden/ laid over the workspace, cwd at its root.
  const run = fs.mkdtempSync(path.join(process.env.TMPDIR || require('node:os').tmpdir(), `fix-${id}-`));
  try {
    fs.cpSync(workspace, run, { recursive: true });
    fs.cpSync(hidden, path.join(run, 'hidden'), { recursive: true });
    const files = fs.readdirSync(path.join(run, 'hidden')).filter((f) => /\.test\.[cm]?js$/.test(f)).map((f) => path.join('hidden', f));
    // NODE_TEST_CONTEXT (set when this runs under a test runner) would turn the child's TAP report into the runner's protocol.
    const { NODE_TEST_CONTEXT, ...base } = process.env;
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-timeout=15000', ...files], {
      cwd: run, encoding: 'utf8', env: { ...base, ...(cfg.env || {}), ...(finalText ? { BENCH_FINAL_TEXT: finalText } : {}) }, timeout: 120000,
    });
    const out = `${r.stdout || ''}`;
    const failed = [...out.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1].trim());
    const total = [...out.matchAll(/^(?:not )?ok \d+ - /gm)].length;
    fs.writeFileSync(path.join(good, 'failing-tests.txt'), `${failed.length} of ${total} hidden tests fail on the good play (the full report is hidden-tests.tap):\n${failed.map((f) => `- ${f}`).join('\n')}\n`);
    // The whole report: a file that does not load shows as one failed test named by its path, with the reason in here.
    fs.writeFileSync(path.join(good, 'hidden-tests.tap'), `${out}${r.stderr || ''}`);
  } finally {
    fs.rmSync(run, { recursive: true, force: true });
  }
  // Pack the play's repositories (the work tree's and a local bare remote): the same refs and objects in fewer files, so the
  // bundle is not counted large (run.sh size_of) only for loose git objects.
  for (const g of [path.join(workspace, '.git'), path.join(workspace, 'remote.git')]) {
    if (fs.existsSync(path.join(g, 'HEAD'))) spawnSync('git', ['--git-dir', g, 'gc', '--quiet', '--prune=now'], { encoding: 'utf8', env: { ...process.env, ...(cfg.env || {}) } });
  }
  if (fs.existsSync(path.join(workspace, '.git'))) fs.renameSync(path.join(workspace, '.git'), path.join(workspace, 'dotgit'));
}

/** Fills DIR for a recheck call from the pinned tree, or from the writer's result FROM, and returns its prompt.
 * Complex tasks (`cx-` ids) are always read from the pinned tree. A job with no writer and its own brief
 * (prompts/JOB-recheck.md) gets the extras its brief names (ownBriefRecheck). */
function recheckPrompt(job, dir, ids) {
  const from = process.env.FROM;
  if (ids.every((i) => i.startsWith('cx-'))) {
    // A complex task: its own bundle and its own questions (tests against rules), not the scenario ones.
    node([path.join(HERE, 'bundle-complex.js'), dir, ...ids], { BENCH_REPO: REPO });
    return fs.readFileSync(path.join(HERE, 'prompts', 'cx-recheck.md'), 'utf8');
  }
  const own = path.join(HERE, 'prompts', `${job}-recheck.md`);
  if (!from && fs.existsSync(own)) return ownBriefRecheck(own, dir, ids);
  if (!from) node([path.join(RECHECK, 'bundle.js'), dir, ...ids], { BENCH_REPO: REPO });
  else if (fs.existsSync(path.join(from, 'task-draft.json'))) {
    // A new task: the writer's own layout (stage.js assemble's input) becomes the bundle's tasks/<id>/.
    const [id] = ids;
    const dst = path.join(dir, 'tasks', id);
    fs.mkdirSync(dst, { recursive: true });
    for (const part of ['fixture', 'hidden', 'solution']) if (fs.existsSync(path.join(from, part))) fs.cpSync(path.join(from, part), path.join(dst, part), { recursive: true });
    fs.writeFileSync(path.join(dst, 'task.json'), `${JSON.stringify(readJson(path.join(from, 'task-draft.json')), null, 2)}\n`);
    fs.writeFileSync(path.join(dst, 'edits.md'), 'A new task, written from its brief by a second author family.\n');
  } else {
    fs.cpSync(path.join(from, 'tasks'), path.join(dir, 'tasks'), { recursive: true });
    const notes = fs.existsSync(path.join(from, 'rewrite.json')) ? readJson(path.join(from, 'rewrite.json')).tasks || {} : {};
    for (const id of ids) fs.writeFileSync(path.join(dir, 'tasks', id, 'edits.md'), `Rewritten by a second author family: ${notes[id]?.why ?? 'no notes'}\nChanged: ${(notes[id]?.changed || []).join(', ') || 'not listed'}\n`);
  }
  return fs.readFileSync(path.join(RECHECK, 'prompt.md'), 'utf8');
}

/**
 * A recheck with its own brief: the standard bundle plus what the brief names. A brief that names `proof.md` (a guard recheck,
 * DEBT D-102, Fable 2026-12-03) reviews added hidden tests, not the whole task: no fixture/ (an earlier recheck covered it, and it
 * kept the bundle large) and tasks/<id>/proof.md, the free dry-run scores of this version (pilot.dryRun). A brief that names
 * `good-play/` (the D-81F rechecks, Fable 2026-12-03) gets good-play/<id>/ with the bundle's own hidden tests run on it.
 */
function ownBriefRecheck(brief, dir, ids) {
  node([path.join(RECHECK, 'bundle.js'), dir, ...ids], { BENCH_REPO: REPO });
  const text = fs.readFileSync(brief, 'utf8');
  if (text.includes('good-play/')) for (const id of ids) goodPlay(id, dir, path.join(dir, 'tasks', id, 'hidden', 'hidden'));
  if (!text.includes('proof.md')) return text;
  for (const id of ids) {
    const task = readJson(scen(batchOf(id), `${id}.json`));
    const d = task.pilot?.dryRun;
    if (!d || typeof d.reference !== 'number' || typeof d.shallow !== 'number') throw new Error(`${id}: no pilot.dryRun with reference and shallow scores; run the dry run with --record first`);
    const gates = task.checks.map((c, i) => (c.gate ? `check #${i} (${c.cmd}): ${d.checks?.reference?.[i] ? 'passed' : 'not passed'} on the reference` : null)).filter(Boolean);
    fs.rmSync(path.join(dir, 'tasks', id, 'fixture'), { recursive: true, force: true });
    fs.writeFileSync(path.join(dir, 'tasks', id, 'proof.md'), [
      `Free dry run of ${id} v${task.version} (${d.date ?? 'no date'}), scored by the task's own checks:`,
      `- reference (the good play): ${d.reference}`,
      `- shallow (a careless fix by a second author, kept in the bench): ${d.shallow}`,
      `- stub (the untouched fixture): ${d.stub}`,
      `- alt (a second correct answer): ${d.alt}`,
      `Gated tests checks (a failure sets the hidden share to 0): ${gates.join('; ') || 'none'}`,
      '',
    ].join('\n'));
  }
  return text;
}

/** True when DIR holds the writer's rewrite.json. A writer that left it inside tasks/<id>/ beside task.json (qwen3-coder-next on D-81 W1,
 * 2026-12-03: the job stopped with NORESULT though it had done the work) has the notes lifted to the top of DIR, merged by task id; the
 * nested files stay. recheckPrompt reads the notes from the top. */
function liftRewrite(dir) {
  if (fs.existsSync(path.join(dir, 'rewrite.json'))) return true;
  const tasks = path.join(dir, 'tasks');
  if (!fs.existsSync(tasks)) return false;
  const merged = {};
  for (const id of fs.readdirSync(tasks)) {
    const f = path.join(tasks, id, 'rewrite.json');
    let j;
    try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { continue; }
    Object.assign(merged, j.tasks ?? { [id]: j });
  }
  if (!Object.keys(merged).length) return false;
  fs.writeFileSync(path.join(dir, 'rewrite.json'), `${JSON.stringify({ tasks: merged }, null, 2)}\n`);
  return true;
}

/**
 * The prompt of a doc review (run-sheet row 52): the file `rel` of the owner workspace's reports/ folder (KONDUCTOR_WS), sent as
 * it is. A copy goes into DIR, so the result can name the bytes that were sent. Throws for a file outside reports/ or missing.
 */
/** The absolute path of `rel` (relative to the workspace) when it lies under the workspace reports/ folder, else null. */
function reportsPath(rel) {
  const reports = path.join(path.resolve(process.env.KONDUCTOR_WS || '.'), 'reports');
  const file = path.resolve(reports, '..', String(rel));
  return file.startsWith(reports + path.sep) ? file : null;
}

function docPrompt(dir, rel) {
  const file = reportsPath(rel);
  if (!file || !fs.existsSync(file)) throw new Error(`${rel}: a doc review reads a file under the workspace reports/ folder`);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(file, path.join(dir, 'packet.md'));
  return fs.readFileSync(file, 'utf8');
}

/** Keeps a call's result; false when it left none. Map: the reply's JSON with names outside the catalogue dropped. */
function keepResult(kind, stream, dir, out) {
  if (kind === 'doc') {
    let reply;
    try { reply = stage().streamInfo(stream).finalText; } catch { return false; }
    if (!reply || !reply.trim()) return false;
    const packetSha256 = require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(dir, 'packet.md'))).digest('hex');
    fs.writeFileSync(out, `${JSON.stringify({ packetSha256, reply }, null, 2)}\n`);
    // DOC_OUT (run.sh, from a 'docout JOB NAME PATH' line): the reply as markdown in the workspace reports/ folder.
    if (process.env.DOC_OUT) {
      const md = reportsPath(process.env.DOC_OUT);
      if (!md) throw new Error(`${process.env.DOC_OUT}: a doc reply is written under the workspace reports/ folder only`);
      fs.writeFileSync(md, `# Review reply (debt-paid doc call)\n\nPacket sha256 ${packetSha256}. The reply below is as the reviewer gave it.\n\n${reply.trim()}\n`);
    }
    return true;
  }
  if (kind === 'map') {
    let r;
    try { r = stage().jsonIn(stage().streamInfo(stream).finalText); } catch { return false; }
    const known = new Set(catalog().map((c) => `${c.kind}:${c.name}`));
    r.targetSkills = (r.targetSkills || []).filter((n) => known.has(`skill:${n}`));
    if (r.targetSop && !known.has(`sop:${r.targetSop}`)) r.targetSop = null;
    if (r.targetAgent && !known.has(`agent:${r.targetAgent}`)) r.targetAgent = null;
    fs.writeFileSync(out, `${JSON.stringify(r, null, 2)}\n`);
    return true;
  }
  if (kind === 'recheck') {
    if (!fs.existsSync(path.join(dir, 'recheck.json'))) return false;
    fs.copyFileSync(path.join(dir, 'recheck.json'), out);
    return true;
  }
  if (!fs.existsSync(path.join(dir, 'task-draft.json')) && !liftRewrite(dir)) return false;
  fs.cpSync(dir, out, { recursive: true });
  return true;
}

function main() {
  const [cmd, ...a] = process.argv.slice(2);
  if (cmd === 'family') { console.log(stage().FAMILY[a[0]] ?? 'unknown'); return; }
  if (cmd === 'credits') {
    try { console.log(stage().streamInfo(a[0]).credits.toFixed(3)); } catch { console.log('NaN'); }
    return;
  }
  if (cmd === 'prompt') {
    const [kind, job, name, dir, ...ids] = a;
    const text = kind === 'map' ? mapPrompt(ids[0]) : kind === 'write' ? writePrompt(job, name, dir, ids) : kind === 'recheck' ? recheckPrompt(job, dir, ids)
      : kind === 'doc' ? docPrompt(dir, ids[0]) : null;
    if (text === null) throw new Error(`unknown kind ${kind}`);
    process.stdout.write(text);
    return;
  }
  if (cmd === 'result') { process.exitCode = keepResult(...a) ? 0 : 3; return; }
  console.error('usage: see the top of prep.js');
  process.exitCode = 64;
}
main();
