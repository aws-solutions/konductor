// SPDX-License-Identifier: Apache-2.0
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { applyEdits } = require('../../ops/prompt-fixes/build-candidates.js');
const { mkScratch } = require('./scratch.js');
const { BASE, EDITS, REPLY_EDITS, V3_EDITS, V4_EDITS, SAGE_EDITS, V5Q_EDITS } = require('../../ops/prompt-fixes/edits.js');

const SPEC = 'agents/konductor.agent-spec.json';
const fakeRead = (files) => (rel) => {
  if (!(rel in files)) throw new Error(`no ${rel}`);
  return files[rel];
};
const spec = (prompt) => `${JSON.stringify({ name: 'konductor', config: { systemPrompt: prompt } }, null, 2)}\n`;

test('applyEdits: replace, span, move and append, in order, on files and on the prompt string', () => {
  const read = fakeRead({ 'a.md': 'one two three\n## X\nmoved\n## Y\nend\n', [SPEC]: spec('p1\n## T\ntodo\n## C\nc') });
  const out = applyEdits(read, [
    { fix: '1', file: 'a.md', before: 'two', after: 'TWO' },
    { fix: '2', file: 'a.md', from: '## X\n', to: '## Y\n', moveTo: 'b.md' },
    { fix: '3', file: `${SPEC}#systemPrompt`, from: '## T\n', to: '## C\n', after: '' },
    { fix: '4', file: `${SPEC}#systemPrompt`, append: '\nlast' },
  ]);
  assert.equal(out.get('a.md'), 'one TWO three\n## Y\nend\n');
  assert.equal(out.get('b.md'), '## X\nmoved\n');
  const j = JSON.parse(out.get(SPEC));
  assert.equal(j.config.systemPrompt, 'p1\n## C\nc\nlast');
  assert.equal(j.name, 'konductor');
});

test('applyEdits: a before text found zero or two times fails and names the fix', () => {
  const read = fakeRead({ 'a.md': 'x y x' });
  assert.throws(() => applyEdits(read, [{ fix: '9', file: 'a.md', before: 'x', after: 'z' }]), /fix 9.*found 2 times/);
  assert.throws(() => applyEdits(read, [{ fix: '8', file: 'a.md', before: 'nope', after: 'z' }]), /fix 8.*found 0 times/);
  assert.throws(() => applyEdits(read, [{ fix: '7', file: 'a.md', from: 'y', to: 'q', after: '' }]), /fix 7.*"q".*found 0 times/);
});

test('applyEdits: an edit sees the text the earlier edits left', () => {
  const read = fakeRead({ 'a.md': 'alpha' });
  const out = applyEdits(read, [{ fix: '1', file: 'a.md', before: 'alpha', after: 'beta' }, { fix: '2', file: 'a.md', before: 'beta', after: 'gamma' }]);
  assert.equal(out.get('a.md'), 'gamma');
});

test('variantArgs: one --replace and one --add flag, comma-joined (a repeated flag keeps only its last value)', () => {
  const { variantArgs } = require('../../ops/prompt-fixes/build-candidates.js');
  const a = variantArgs('/o');
  assert.equal(a.filter((x) => x === '--replace').length, 1);
  assert.equal(a.filter((x) => x === '--add').length, 1);
  assert.equal(a[a.indexOf('--replace') + 1].split(',').length, 3);
  assert.ok(a[a.indexOf('--replace') + 1].includes('context:k-direct-work=/o/context/k-direct-work.md'));
});

// The real edits against konductor c042c7ba, read from git (skipped when this clone lacks the commit).
const repo = path.join(__dirname, '..', '..', '..');
const hasBase = spawnSync('git', ['-C', repo, 'cat-file', '-e', `${BASE}^{commit}`]).status === 0;
test('the prompt-fix edits apply once each to konductor c042c7ba', { skip: !hasBase && 'no c042c7ba in this clone' }, () => {
  const read = (rel) => {
    const r = spawnSync('git', ['-C', repo, 'show', `${BASE}:${rel}`], { encoding: 'utf8', maxBuffer: 1 << 26 });
    if (r.status !== 0) throw new Error(`no ${rel} at ${BASE}`);
    return r.stdout;
  };
  const out = applyEdits(read, EDITS);
  const dw = out.get('context/k-direct-work.md');
  assert.match(dw, /^Decide how to work before your first write or spawn\./m);
  assert.match(dw, /\| The phase made \| Gate review\? \|/);
  assert.ok(dw.includes('when the user asks for one') && dw.includes('`design-evaluation` for a design or threat model'), 'konductor tests read these');
  const core = out.get('context/k-core-rules.md');
  assert.ok(!core.includes('## Specialist handoffs'));
  assert.match(out.get('context/k-specialist-rules.md'), /^## Specialist handoffs\n\nIf you are a `k-\*` specialist/);
  const prompt = JSON.parse(out.get(SPEC)).config.systemPrompt;
  for (const s of ['Then write your Plan line.', '`Review gate: ran <agent>`', '`UNRESOLVED:`', '## Self-Check', '`Skills: none fit`']) assert.ok(prompt.includes(s), s);
  for (const s of ['## TODO Tracking', '## Direct-Execution Exception', 'Mid-Conversation']) assert.ok(!prompt.includes(s), s);
  assert.ok(prompt.includes('a one-file change of at most 50 changed lines whose build, test and lint commands passed'));
  assert.ok(prompt.includes('unless it touches auth, secrets, data, or infrastructure. When you use this exemption, say so in your status report with the diff stat.'));
});

test('the reply-check candidate (fixes 1 to 9, then P1 and P2) applies once each to konductor c042c7ba', { skip: !hasBase && 'no c042c7ba in this clone' }, () => {
  const read = (rel) => spawnSync('git', ['-C', repo, 'show', `${BASE}:${rel}`], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout;
  const base = applyEdits(read, EDITS);
  const out = applyEdits(read, [...EDITS, ...REPLY_EDITS]);
  const prompt = JSON.parse(out.get(SPEC)).config.systemPrompt;
  const header = prompt.indexOf('- Your first message starts with these lines, in this order, before any tool call:');
  assert.ok(header > prompt.indexOf('## Communication Style') && header < prompt.indexOf('## Self-Check'), 'P1 sits in Communication Style');
  assert.ok(prompt.includes('`Plan: after a read-only look`'));
  assert.equal(prompt.split('Load each skill you name with `get_skill`, at most 3').length - 1, 1, 'the Skills how-to moved, not copied');
  assert.ok(!prompt.includes('Before your first write or spawn, put one line in your reply: `Skills:'));
  assert.ok(!prompt.includes('Your first reply states your orchestration mode once'));
  assert.match(prompt, /Before your first write or spawn, before your final reply, and again after every 5 messages, verify:\n\n- Are my `Plan:` and `Skills:` lines already in a message\?/);
  assert.ok(out.get('context/k-direct-work.md').includes('Then write the Plan line (Communication Style).'));
  assert.ok(out.get('context/k-core-rules.md').includes('says which in the Plan line (Communication Style).'));
  assert.equal(JSON.parse(base.get(SPEC)).config.systemPrompt.includes('Your first message starts with these lines'), false, 'the frozen arm stays fixes 1 to 9');
});

test('build-candidates --with p1p2 writes the candidate; no --with writes the frozen arm; an unknown set is a usage error', { skip: !hasBase && 'no c042c7ba in this clone' }, () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const { main } = require('../../ops/prompt-fixes/build-candidates.js');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pfc-'));
  try {
    const quiet = console.log;
    console.log = () => {};
    try {
      assert.equal(main(['--repo', repo, '--out', path.join(d, 'a')]), 0);
      assert.equal(main(['--repo', repo, '--out', path.join(d, 'b'), '--with', 'p1p2']), 0);
      assert.equal(main(['--repo', repo, '--out', path.join(d, 'c'), '--with', 'nope']), 64);
    } finally { console.log = quiet; }
    const p = (x) => JSON.parse(fs.readFileSync(path.join(d, x, SPEC), 'utf8')).config.systemPrompt;
    assert.ok(!p('a').includes('Your first message starts with these lines'));
    assert.ok(p('b').includes('Your first message starts with these lines'));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('the v3 candidate (p1p2, then changes A to D) applies once each; no placeholder, team means spawned writers, the gate line carries the facts', { skip: !hasBase && 'no c042c7ba in this clone' }, () => {
  const read = (rel) => spawnSync('git', ['-C', repo, 'show', `${BASE}:${rel}`], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout;
  const out = applyEdits(read, [...EDITS, ...REPLY_EDITS, ...V3_EDITS]);
  const prompt = JSON.parse(out.get(SPEC)).config.systemPrompt;
  assert.ok(!prompt.includes('Plan: after a read-only look'), 'A: no placeholder');
  assert.ok(prompt.includes('A `Plan:` line without the word `solo` or `team` is not a plan.'));
  assert.ok(prompt.includes('Start work immediately after the three header lines.'));
  assert.ok(prompt.includes('The `Plan:` line is never skipped.'));
  assert.ok(prompt.includes('- Does a message hold `Plan: solo` or `Plan: team`?'));
  assert.ok(prompt.includes('`Review gate: not needed, 1 file, <N> lines, no branch, no merge, checks passed`'), 'D');
  assert.ok(prompt.includes('Count files for the whole request, not per part.'));
  assert.ok(prompt.includes('Reading stored or customer data, even without a write, counts as data.'), 'the data rule stays');
  assert.ok(!prompt.includes('<the exemption>'));
  const dw = out.get('context/k-direct-work.md');
  assert.ok(dw.includes('Decide how to work before your first tool call.') && !dw.includes('You may look first with read-only commands'), 'B');
  assert.ok(dw.includes('A team means one `k-developer` spawned per part'), 'C');
});

test('build-candidates --with v3 writes the v3 arm files', { skip: !hasBase && 'no c042c7ba in this clone' }, () => {
  const fs = require('node:fs');
  const { main } = require('../../ops/prompt-fixes/build-candidates.js');
  const d = mkScratch('pfc3-');
  const quiet = console.log;
  console.log = () => {};
  try { assert.equal(main(['--repo', repo, '--out', d, '--with', 'v3']), 0); } finally { console.log = quiet; }
  assert.ok(JSON.parse(fs.readFileSync(path.join(d, SPEC), 'utf8')).config.systemPrompt.includes('is not a plan.'));
});

test('the v4 candidate (v3, then the gate-line change) shows exactly the two allowed gate lines and bans `ran none`', { skip: !hasBase && 'no c042c7ba in this clone' }, () => {
  const read = (rel) => spawnSync('git', ['-C', repo, 'show', `${BASE}:${rel}`], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout;
  const out = applyEdits(read, [...EDITS, ...REPLY_EDITS, ...V3_EDITS, ...V4_EDITS]);
  const prompt = JSON.parse(out.get(SPEC)).config.systemPrompt;
  assert.ok(prompt.includes('`Review gate: ran <agent-name>`'), 'the ran form, verbatim');
  assert.ok(prompt.includes('`Review gate: not-needed`'), 'the exemption form, verbatim');
  assert.ok(prompt.includes('Never write `Review gate: ran none`'));
  assert.ok(prompt.includes('put any reason on the next line'));
  assert.ok(prompt.includes('test-only code'), 'the smoke8 probe excuse is named');
  assert.ok(!prompt.includes('Review gate: not needed, 1 file'), 'the v3 form is gone');
  assert.ok(!prompt.includes('Review gate: ran <agent>`'), 'only the <agent-name> spelling');
  assert.ok(prompt.includes('Count files for the whole request, not per part.'), 'the rest of v3 stays');
  assert.equal(out.get('context/k-direct-work.md'), applyEdits(read, [...EDITS, ...REPLY_EDITS, ...V3_EDITS]).get('context/k-direct-work.md'), 'only the prompt changes');
});

test('build-candidates --with v4 writes the v4 arm files', { skip: !hasBase && 'no c042c7ba in this clone' }, () => {
  const fs = require('node:fs');
  const { main } = require('../../ops/prompt-fixes/build-candidates.js');
  const d = mkScratch('pfc4-');
  const quiet = console.log;
  console.log = () => {};
  try { assert.equal(main(['--repo', repo, '--out', d, '--with', 'v4']), 0); } finally { console.log = quiet; }
  assert.ok(JSON.parse(fs.readFileSync(path.join(d, SPEC), 'utf8')).config.systemPrompt.includes('`Review gate: not-needed`'));
});

test('the v5q candidate (v4, then Q1, Q2, Q3, C5, L2, L3, L4 and L6) applies once each and changes only what the quality fixes name', { skip: !hasBase && 'no c042c7ba in this clone' }, () => {
  const read = (rel) => spawnSync('git', ['-C', repo, 'show', `${BASE}:${rel}`], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout;
  const v4 = applyEdits(read, [...EDITS, ...REPLY_EDITS, ...V3_EDITS, ...V4_EDITS]);
  const v5 = applyEdits(read, [...EDITS, ...REPLY_EDITS, ...V3_EDITS, ...V4_EDITS, ...SAGE_EDITS.filter((e) => !e.doubt), ...V5Q_EDITS]);
  const prompt = JSON.parse(v5.get(SPEC)).config.systemPrompt;
  const dw = v5.get('context/k-direct-work.md');
  assert.ok(dw.includes('Integrating means the working tree ends with every part in it.') && dw.includes('A copy on a scratch folder is a check, not a merge.'), 'Q1 integrate');
  assert.ok(dw.includes('the user\'s request quoted in full, your acceptance criteria') && dw.includes('check the end state against the request itself'), 'Q1 brief');
  assert.ok(prompt.includes('- Before your final reply: does the working tree hold every result the request names, in the request\'s own words'), 'Q1 self-check');
  assert.ok(prompt.includes('never simulate it silently: when a person can answer and the change is hard to undo, ask one question; when nobody can answer and the change is hard to undo, leave it undone and end with the question; otherwise make the real change and say in one line what you changed and why. A request only for a plan, a proposal or a review does not change the tree.'), 'Q1 ask path with V5Q-F1, and the plan-only guard');
  assert.ok(prompt.indexOf('- Before your final reply: does the working tree') < prompt.indexOf('- Did every spawn this turn'), 'Q1 bullet sits before the spawn bullet');
  assert.ok(prompt.includes('A SUGGESTION that says a requirement of the request is unmet is IMPORTANT.'), 'Q2');
  assert.ok(prompt.includes('- If a task is ambiguous and a wrong guess would be costly or hard to undo, and a person can answer, ask what the files cannot settle: one decision per question, one question per line. If the answers leave a decision open, ask once more before you write. When you do not ask and a wrong guess is cheap to undo, pick the most likely reading, say it in one line, and go on. If nobody can answer, do not stop to ask: do the parts that do not depend on the answer, leave the costly or irreversible part undone, and end with the question.'), 'Q3 (Fable\'s text with V5Q-F2, then S415.7\'s last sentence)');
  assert.ok(!prompt.includes('ask once more before you write. Otherwise'), 'Q3: no dangling Otherwise');
  assert.ok(prompt.includes('after at most one read-only command that lists the files and opens the ones the request names, and before any write or spawn, with the exceptions below for the `Skills:` line and for `coordinator` mode: the mode line'), 'C5');
  assert.ok(prompt.includes('Do not write `unknown` for the number of parts when the request names them.'), 'C5 unknown');
  assert.ok(dw.includes('Decide how to work for each request before its first write or spawn. You may look first with one read-only command that lists the files and opens the ones the request names. Then write the Plan line (Communication Style). Reading more files may change your choice; if it does, write a `Plan changed:` line. An answer to your own question is part of the same request: do not write a new Plan line for it.') && !dw.includes('from the request alone'), 'Fable\'s merged plan sentence (S421.7 with C5b)');
  assert.ok(!prompt.includes('before any tool call, with no exception'), 'the v4 sentence is gone');
  assert.ok(dw.includes('build a table of every rule or requirement in the request and its documents, mark each one met, unmet or not testable with the file and line'), 'L2');
  assert.ok(dw.includes('write one test per rule first, see it fail, then write the code, unless the request rules out new tests or new files; then say so in one line.') && dw.includes('see it fail, then write the code, unless the request rules out new tests or new files for that part.'), 'L3 with its guard');
  assert.ok(prompt.includes('quote the line that supports it, from a source file or from the user\'s own words in this conversation, or mark the sentence as an assumption. A changed sentence with neither is a new finding; correct it before the re-review.'), 'L4');
  assert.ok(prompt.includes('- After the header lines and before your first write, list the decisions the files leave open. Each one is a question you ask (only when a person can answer), an assumption you name in one line, or out of scope.'), 'L6');
  assert.ok(prompt.indexOf('on Claude Code.\n- After the header lines and before your first write') > prompt.indexOf('Skip the `Skills:` line only for a question') && prompt.indexOf('- After the header lines and before your first write') < prompt.indexOf('## Self-Check'), 'L6 sits after the Skills paragraph of the header-lines bullet, not inside it');
  assert.ok(prompt.includes('- Does my first message open with the mode, `Plan:` and `Skills:` lines (the `Skills:` line skipped only as Communication Style allows)? If not, write them now, before any write, spawn or second read.') && !prompt.includes('write them now, before the next tool call'), 'Fable\'s merged Self-Check bullet (S421.4 with edit 14)');
  // No cost fix and no removed review: the gate line, the review table, the 50-line exemption and the re-review stay as in v4.
  const p4 = JSON.parse(v4.get(SPEC)).config.systemPrompt;
  for (const s of ['`Review gate: ran <agent-name>`', '`Review gate: not-needed`', 'one re-review of every CRITICAL or IMPORTANT finding']) assert.ok(prompt.includes(s) && p4.includes(s), s);
  assert.ok(p4.includes('The exemption needs all of these') && prompt.includes('For a file change, the exemption needs all of these'), 'the 50-line exemption stays (S419.1 narrows its words)');
  assert.ok(dw.includes('Two or more independent parts that each have about 40 lines or 2 files or more are a team'), 'C4 not applied');
  // The Sage edits: every one that is not in doubt is in the arm, every one in doubt waits for Fable.
  const afterPrompt = (e) => (e.file.endsWith('#systemPrompt') ? prompt : v5.get(e.file));
  const arm = SAGE_EDITS.filter((e) => !e.doubt);
  for (const [i, e] of SAGE_EDITS.entries()) {
    assert.equal(Boolean(e.doubt), false, `${e.fix}: Fable has ruled on every doubt, so no edit is held back`);
    const has = (afterPrompt(e) ?? '').includes(e.after.trim()); // a file only a doubted edit touches is not written at all
    // A later edit may rewrite part of this edit's text (a v5q edit, or a later Sage edit whose "before" is inside this "after"); then the text is checked there.
    const overlaps = (x) => x.file === e.file && (e.after.includes(x.before.trim()) || x.before.includes(e.after.trim()));
    const rewritten = arm.slice(arm.indexOf(e) + 1).some(overlaps) || V5Q_EDITS.some(overlaps);
    if (!has && !e.doubt && rewritten) continue;
    assert.equal(has, !e.doubt, `${e.fix} ${e.doubt ? 'is in doubt and must not be in the arm' : 'must be in the arm'}`);
    assert.ok(i >= 0);
  }
  assert.ok(dw.includes('Anything else is solo. A team of parts means one `k-developer` spawned per part, each with its own brief. Each brief tells the writer'), 'S414.2 then L3 team');
  assert.ok(dw.includes('Under a team plan you write nothing but the integration: you brief, merge the parts, resolve conflicts and rerun the checks. Integrating means the working tree ends with every part in it.'), 'S414.4 then Q1');
  assert.ok(prompt.includes('before any write or spawn, with the exceptions below for the `Skills:` line and for `coordinator` mode: the mode line'), 'S421.1 then C5');
  assert.ok(dw.includes('when the user asks for one, when the SOP names one, or when a later phase of this task will build it'), 'C1 not applied');
  assert.equal(v5.get('context/k-core-rules.md'), v4.get('context/k-core-rules.md').replace('and your first reply says which in the Plan line (Communication Style).', 'and the first reply to each request says which in the Plan line (Communication Style).'), 'core rules change only by S421.8');
  assert.equal(v5.get('context/k-specialist-rules.md'), v4.get('context/k-specialist-rules.md').replace('It never stands in for a rule 9 confirmation', 'It never stands in for a core rule 9 confirmation'), 'specialist rules change only by S418.1');
});

test('build-candidates --with v5q writes the v5q arm files', { skip: !hasBase && 'no c042c7ba in this clone' }, () => {
  const fs = require('node:fs');
  const { main } = require('../../ops/prompt-fixes/build-candidates.js');
  const d = mkScratch('pfc5-');
  const quiet = console.log;
  console.log = () => {};
  try { assert.equal(main(['--repo', repo, '--out', d, '--with', 'v5q']), 0); } finally { console.log = quiet; }
  assert.ok(JSON.parse(fs.readFileSync(path.join(d, SPEC), 'utf8')).config.systemPrompt.includes('is IMPORTANT.'));
});

// The Sage PR stack top (konductor branch crew/mate/kv5-08-header-lines): v4 plus the Sage edits, doubts included, rebuilds every konductor
// file the edits touch byte for byte. S421.4 is Fable's merged Self-Check bullet.
const STACK_TOP = 'cde21a860dcf503b6860f4ebd27d365b5bd37c8f';
const hasTop = spawnSync('git', ['-C', repo, 'cat-file', '-e', `${STACK_TOP}^{commit}`]).status === 0;
test('v4 plus every Sage edit equals the Sage PR stack top for each file the edits touch', { skip: (!hasBase || !hasTop) && 'no c042c7ba or PR stack top in this clone' }, () => {
  const read = (rel) => spawnSync('git', ['-C', repo, 'show', `${BASE}:${rel}`], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout;
  const out = applyEdits(read, [...EDITS, ...REPLY_EDITS, ...V3_EDITS, ...V4_EDITS, ...SAGE_EDITS]);
  const touched = [...new Set(SAGE_EDITS.map((e) => e.file.replace('#systemPrompt', '')))];
  for (const rel of touched) {
    const top = spawnSync('git', ['-C', repo, 'show', `${STACK_TOP}:${rel}`], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout;
    // The agent spec is compared as JSON: the PR files are laid out by the repo's formatter (short arrays on one line), edits.js writes 2-space JSON.
    if (rel.endsWith('.json')) assert.deepEqual(JSON.parse(out.get(rel)), JSON.parse(top), `${rel} equals the stack top`);
    else assert.equal(out.get(rel), top, `${rel} equals the stack top`);
  }
});

test('variantArgs: a file only the Sage edits write (ARM_FILES.replaceMore) is replaced when written, and left out otherwise', () => {
  const { variantArgs } = require('../../ops/prompt-fixes/build-candidates.js');
  const replaced = (a) => a[a.indexOf('--replace') + 1].split(',').map((x) => x.split('=')[0]);
  assert.deepEqual(replaced(variantArgs('/o')), ['context:k-direct-work', 'context:k-core-rules', 'agent:konductor']);
  const w = ['skills/constraints/SKILL.md', 'agent-sops/k-light-ui-testing.sop.md', 'context/k-orchestrator-shared.md', 'context/k-orchestrator-routing-rules.md'];
  assert.deepEqual(replaced(variantArgs('/o', w)).slice(3).sort(), ['context:k-orchestrator-routing-rules', 'context:k-orchestrator-shared', 'skill:constraints', 'sop:k-light-ui-testing']);
  assert.ok(variantArgs('/o', w)[1].includes('skill:constraints=/o/skills/constraints/SKILL.md'));
  assert.ok(variantArgs('/o', ['skills/code-review/SKILL.md'])[1].includes('skill:code-review=/o/skills/code-review/SKILL.md'), 'the ruled set writes the code-review skill (S420.7)');
});

test('build-candidates --with v5q writes the Sage files and puts them in the variant ops', { skip: !hasBase && 'no c042c7ba in this clone' }, () => {
  const fs = require('node:fs');
  const { main } = require('../../ops/prompt-fixes/build-candidates.js');
  const d = mkScratch('pfc5s-');
  const logs = [];
  const quiet = console.log;
  console.log = (x) => logs.push(x);
  try { assert.equal(main(['--repo', repo, '--out', d, '--with', 'v5q']), 0); } finally { console.log = quiet; }
  assert.ok(fs.existsSync(path.join(d, 'skills/constraints/SKILL.md')));
  assert.ok(!fs.existsSync(path.join(d, 'context/k-orchestrator-routing-rules.md')), 'S418.2 was its only edit, and #418 left the stack');
  assert.ok(fs.existsSync(path.join(d, 'skills/code-review/SKILL.md')), 'S420.7 (Fable: keep) changes the code-review skill');
  assert.match(logs.join('\n'), /skill:constraints=.*skill:code-review=/);
  // #418 left the stack: its S418.3 edit was the only one on the light-UI SOP, so the v5q arm no longer replaces it, and adds no context file.
  assert.ok(!/sop:k-light-ui-testing=|--add|--to-agent/.test(logs.join('\n')) && !fs.existsSync(path.join(d, 'context/k-specialist-rules.md')));
});

test('Fable\'s verdicts on the doubts: S414.3, S416.3 and S420.7 are in the arm, S415.1 and S421.6 are dropped, and S421.7 is Fable\'s merged sentence', { skip: !hasBase && 'no c042c7ba in this clone' }, () => {
  const fs = require('node:fs');
  const { main } = require('../../ops/prompt-fixes/build-candidates.js');
  const d = mkScratch('pfcv-');
  const quiet = console.log;
  console.log = () => {};
  try { assert.equal(main(['--repo', repo, '--out', d, '--with', 'v5q']), 0); } finally { console.log = quiet; }
  const read = (f) => fs.readFileSync(path.join(d, f), 'utf8');
  const prompt = JSON.parse(read('agents/konductor.agent-spec.json')).config.systemPrompt;
  for (const fix of ['S414.3', 'S416.3', 'S420.7']) {
    const e = SAGE_EDITS.find((x) => x.fix === fix);
    const text = e.file.endsWith('#systemPrompt') ? prompt : read(e.file);
    const probe = fix === 'S416.3' ? 'Use the first row that matches. The triggers of the "another document" row' : e.after.trim();
    assert.ok(text.includes(probe), `${fix} is in the arm`);
  }
  assert.ok(!SAGE_EDITS.some((e) => e.fix === 'S415.1'), 'S415.1 is not listed');
  assert.ok(read('context/k-direct-work.md').includes('gives the parameters, or nobody can answer, do not stop at the name:'), 'the v4 wording "gives the parameters" stays');
  assert.ok(SAGE_EDITS.some((e) => e.fix === 'S415.2'), 'S415.2 to S415.5 stay');
  for (const fix of ['S415.1', 'S421.6']) assert.ok(!SAGE_EDITS.some((e) => e.fix === fix), `${fix} is not in the Sage list (dropped)`);
  assert.ok(SAGE_EDITS.some((e) => e.fix === 'S421.7'), 'S421.7 is in the Sage list; Fable\'s merged sentence (the C5b edit) rewrites it');
  assert.ok(SAGE_EDITS.some((e) => e.fix === 'S421.9'), 'S421.9 (the skill cap is for the header line only) is in the list');
  const err = console.error;
  console.error = () => {};
  try { assert.equal(main(['--repo', repo, '--out', mkScratch('pfcv-x-'), '--with', 'v5q-ruled']), 64, 'the ruled set is gone'); } finally { console.error = err; }
});

test('build-candidates refuses a written installed file the variant ops would leave out, so an edit cannot be dropped silently', { skip: !hasBase && 'no c042c7ba in this clone' }, () => {
  const { unmappedFiles } = require('../../ops/prompt-fixes/build-candidates.js');
  assert.deepEqual(unmappedFiles(['skills/constraints/SKILL.md', 'cli/README.md', 'docs/user-guide/concepts.md', 'context/k-specialist-rules.md']), []);
  assert.deepEqual(unmappedFiles(['skills/other/SKILL.md', 'context/k-new.md']), ['skills/other/SKILL.md', 'context/k-new.md']);
  for (const set of ['v5q']) {
    const { main } = require('../../ops/prompt-fixes/build-candidates.js');
    const quiet = console.log;
    console.log = () => {};
    try { assert.equal(main(['--repo', repo, '--out', mkScratch('pfcu-'), '--with', set]), 0, `${set} writes only mapped files`); } finally { console.log = quiet; }
  }
});

test('applyEdits: an edit on the raw agent spec (welcomeMessage outside the prompt) and a prompt edit on the same spec both land', () => {
  const spec = `${JSON.stringify({ name: 'konductor', config: { systemPrompt: 'plan one' }, clientConfig: { kiroCli: { welcomeMessage: 'track progress across a TODO list, verify results' } } }, null, 2)}\n`;
  const read = fakeRead({ [SPEC]: spec });
  const out = applyEdits(read, [
    { fix: 'a', file: `${SPEC}#systemPrompt`, before: 'plan one', after: 'plan two' },
    { fix: 'b', file: SPEC, before: 'track progress across a TODO list, verify', after: 'verify' },
    { fix: 'c', file: `${SPEC}#systemPrompt`, before: 'plan two', after: 'plan three' },
  ]);
  const j = JSON.parse(out.get(SPEC));
  assert.equal(j.config.systemPrompt, 'plan three');
  assert.equal(j.clientConfig.kiroCli.welcomeMessage, 'verify results');
  assert.throws(() => applyEdits(read, [{ fix: 'd', file: SPEC, before: 'not there', after: 'x' }]), /fix d.*found 0 times/);
});

// Fable's skill-routing Changes 1 and 2 (reports/fable-skill-loading-root-cause-2026-11-30.md section 4), byte for byte; Change 3 is a
// separate konductor PR (Rust) and is not in the arm.
test('the v5q arm carries Fable\'s skill-routing Changes 1 and 2 and not Change 3', { skip: !hasBase && 'no c042c7ba in this clone' }, () => {
  const read = (rel) => spawnSync('git', ['-C', repo, 'show', `${BASE}:${rel}`], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout;
  const v5 = applyEdits(read, [...EDITS, ...REPLY_EDITS, ...V3_EDITS, ...V4_EDITS, ...SAGE_EDITS, ...V5Q_EDITS]);
  const prompt = JSON.parse(v5.get(SPEC)).config.systemPrompt;
  const dw = v5.get('context/k-direct-work.md');
  assert.ok(dw.includes('otherwise follow the codebase\'s own conventions. Before your first code or test write, load `verification` and `code-review`, on any stack: follow `verification` up to your final reply, and use `code-review` on your own change before the gate line. Before design or threat-model work'), 'Change 1, the code sentence');
  assert.ok(dw.includes('\n| code | yes, unless Verification Protocol item 2 exempts it | `code-review`, done by you |\n'), 'Change 1, the code row');
  assert.ok(!dw.includes('| code | yes, unless Verification Protocol item 2 exempts it | none |'), 'the old code row is gone');
  assert.ok(dw.includes('Name the same checker skill in the brief. For code, name `code-review`, plus `backend-review` or `frontend-review` under the same stack condition, and ask for a review against the codebase\'s conventions as well.'), 'Change 1, the reviewer brief');
  assert.ok(!dw.includes('otherwise ask for a review against the codebase\'s conventions.'), 'the old brief clause is gone');
  const bullet = '- Before a final reply that follows a file change: did I load `verification`, and `code-review` for code? If not, load them now and apply them before the reply.\n';
  assert.ok(prompt.includes(`not a team plan? If not, spawn the reviewer now.\n${bullet}`), 'Change 2, the Self-Check bullet right after the gate bullet');
  assert.ok(prompt.indexOf(bullet) < prompt.indexOf('- Did every spawn this turn'), 'the bullet sits before the spawn bullet');
  assert.ok(prompt.includes('See the delegation-protocol skill for the full agent registry. Load `delegation-protocol` before your first spawn.\nLoad `verification` before your first code write and keep to it until you report done.\n'), 'Change 2, the Routing split');
  assert.ok(!prompt.includes('and `verification` before reporting done'), 'the joined Routing sentence is gone');
  assert.ok(!dw.includes('get_skill <sop-name>') && !prompt.includes('`k-quality-assurance` for E2E or browser test code'), 'Change 3 is not in the arm');
});

// The Q/L PR stack top (konductor branch crew/mate/kv5-14-l4, PRs #423 to #428 with the conflict fixes V5Q-F1 to F3): the whole arm except
// Fable's skill-routing edits SR1 and SR2 rebuilds every installed file the edits touch. SR1 and SR2 join it when their PR (PR-S1) opens.
const QL_TOP = '4372d3b4b7d30320bc0ae43d5fbb1e6fbcd570b2';
const hasQl = spawnSync('git', ['-C', repo, 'cat-file', '-e', `${QL_TOP}^{commit}`]).status === 0;
test('the v5q arm without SR1 and SR2 equals the Q/L PR stack top for each installed file the edits touch', { skip: (!hasBase || !hasQl) && 'no c042c7ba or Q/L stack top in this clone' }, () => {
  const read = (rel) => spawnSync('git', ['-C', repo, 'show', `${BASE}:${rel}`], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout;
  const arm = [...EDITS, ...REPLY_EDITS, ...V3_EDITS, ...V4_EDITS, ...SAGE_EDITS.filter((e) => !e.doubt), ...V5Q_EDITS.filter((e) => !e.fix.startsWith('SR'))];
  const out = applyEdits(read, arm);
  const docs = new Set(['cli/README.md', 'docs/user-guide/concepts.md']);
  const touched = [...new Set(arm.map((e) => e.file.replace('#systemPrompt', '')))].filter((f) => !docs.has(f));
  assert.ok(touched.includes('skills/delegation-protocol/SKILL.md'));
  for (const rel of touched) {
    const top = spawnSync('git', ['-C', repo, 'show', `${QL_TOP}:${rel}`], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout;
    if (rel.endsWith('.json')) assert.deepEqual(JSON.parse(out.get(rel)), JSON.parse(top), `${rel} equals the Q/L stack top`);
    else assert.equal(out.get(rel), top, `${rel} equals the Q/L stack top`);
  }
});

test('the v5q arm carries the conflict fixes V5Q-F1, F2 and F3 byte for byte, and the merged Self-Check bullet comes from S421.4', { skip: !hasBase && 'no c042c7ba in this clone' }, () => {
  const read = (rel) => spawnSync('git', ['-C', repo, 'show', `${BASE}:${rel}`], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout;
  const v5 = applyEdits(read, [...EDITS, ...REPLY_EDITS, ...V3_EDITS, ...V4_EDITS, ...SAGE_EDITS.filter((e) => !e.doubt), ...V5Q_EDITS]);
  const prompt = JSON.parse(v5.get(SPEC)).config.systemPrompt;
  const dp = v5.get('skills/delegation-protocol/SKILL.md');
  assert.ok(prompt.includes('ask one question; when nobody can answer and the change is hard to undo, leave it undone and end with the question; otherwise make the real change'), 'V5Q-F1');
  assert.ok(dp.includes('Never put SUGGESTIONs in a fix brief, except one that says a requirement of the request is unmet: that one is IMPORTANT.'), 'V5Q-F3');
  assert.ok(prompt.includes('When you do not ask and a wrong guess is cheap to undo, pick the most likely reading, say it in one line, and go on.'), 'V5Q-F2');
  assert.ok(!V5Q_EDITS.some((e) => e.fix === '14'), 'edit 14 is gone: S421.4 carries the merged bullet');
  assert.ok(SAGE_EDITS.find((e) => e.fix === 'S421.4').after.includes('before any write, spawn or second read'), 'S421.4 is the merged bullet');
  for (const fix of ['S415.1', 'S421.6']) assert.ok(!SAGE_EDITS.some((e) => e.fix === fix), `${fix} stays out`);
});

// PR-S1 (konductor branch crew/mate/kv5-16-skill-routing) carries SR1 and SR2 on top of PR-S2 (kv5-15-get-skill-sop, Fable's Change 3).
// The whole arm equals its head for every installed file the edits touch; the one allowed difference is Change 3's routing clause in
// Verification Protocol item 1, which the arm leaves out (Change 3 is not in the arm; its get_skill SOP fallback is Rust, not text).
const PR_S1 = '6bfe022ba';
const hasS1 = spawnSync('git', ['-C', repo, 'cat-file', '-e', `${PR_S1}^{commit}`]).status === 0;
const CHANGE3_CLAUSE = ' `k-quality-assurance` for E2E or browser test code,';
test('the whole v5q arm equals the PR-S1 head, except Change 3\'s routing clause', { skip: (!hasBase || !hasS1) && 'no c042c7ba or PR-S1 head in this clone' }, () => {
  const read = (rel) => spawnSync('git', ['-C', repo, 'show', `${BASE}:${rel}`], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout;
  const arm = [...EDITS, ...REPLY_EDITS, ...V3_EDITS, ...V4_EDITS, ...SAGE_EDITS.filter((e) => !e.doubt), ...V5Q_EDITS];
  const out = applyEdits(read, arm);
  const docs = new Set(['cli/README.md', 'docs/user-guide/concepts.md']);
  const touched = [...new Set(arm.map((e) => e.file.replace('#systemPrompt', '')))].filter((f) => !docs.has(f));
  for (const rel of touched) {
    const top = spawnSync('git', ['-C', repo, 'show', `${PR_S1}:${rel}`], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout;
    if (rel !== SPEC) { assert.equal(out.get(rel), top, `${rel} equals PR-S1`); continue; }
    const pr = JSON.parse(top);
    assert.equal(pr.config.systemPrompt.split(CHANGE3_CLAUSE).length, 2, 'the Change 3 clause is in PR-S1 once');
    pr.config.systemPrompt = pr.config.systemPrompt.replace(CHANGE3_CLAUSE, '');
    assert.deepEqual(JSON.parse(out.get(rel)), pr, `${rel} equals PR-S1 without the Change 3 clause`);
  }
});
