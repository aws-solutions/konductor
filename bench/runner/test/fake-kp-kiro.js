#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// A stand-in for `kiro-cli chat` in the paid keep-or-prune tests (cap-paid.test.js): it reads the prompt (the last
// argument), answers in the shape each step asks for, and prints a stream-json reply with one metering entry. No model,
// no network. Env:
//   FAKE_KP_LOG       a file that gets one line per call: "<model> <kind> <HOME>"
//   FAKE_KP_CREDITS   the credits each call reports (default 0.5)
//   FAKE_KP_FAIL      task ids the reviewer fails until the writer's fix (the fix adds " FIXED" to the prompt)
//   FAKE_KP_NOFIX     task ids the writer's fix leaves unchanged, so they fail the recheck and are dropped
//   FAKE_KP_BROKEN    a step kind (write, review, checklist, judge, answer) that replies with no JSON
//   FAKE_KP_UNFINISHED  any value: the call ends with no runFinished event
//   FAKE_KP_BROKEN_FIRST, FAKE_KP_COUNTER, FAKE_KP_SEE_LEDGER  see below

const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const model = args[args.indexOf('--model') + 1];
const prompt = args[args.length - 1];
const list = (name) => (process.env[name] ?? '').split(',').filter(Boolean);
// FAKE_KP_PROMPT_LOG: a file that gets one JSON line { model, prompt } per call, of any kind.
if (process.env.FAKE_KP_PROMPT_LOG) fs.appendFileSync(process.env.FAKE_KP_PROMPT_LOG, `${JSON.stringify({ model, prompt })}\n`);
const jsonAfter = (label, end) => JSON.parse(prompt.slice(prompt.indexOf(label) + label.length, prompt.indexOf(end, prompt.indexOf(label))));

let kind;
let reply;
if (prompt.startsWith('You write benchmark tasks')) {
  kind = 'write';
  const briefs = jsonAfter('Briefs:\n', '\n\nReply');
  reply = { tasks: briefs.map((b) => ({ id: b.id, prompt: `Situation: ${b.situation}. What do you do next?`, rubric: [`The answer ${b.good}.`, 'The answer names the next step.', 'The answer stays on the request.'] })) };
} else if (prompt.startsWith('You review benchmark tasks')) {
  kind = 'review';
  const tasks = jsonAfter('Tasks:\n', '\n\nReply');
  reply = { reviews: tasks.map((t) => ({ id: t.id, verdict: list('FAKE_KP_FAIL').includes(t.id) && !t.prompt.endsWith(' FIXED') ? 'fail' : 'pass', note: 'checked' })) };
} else if (prompt.startsWith('You wrote these benchmark tasks')) {
  kind = 'fix';
  const failed = jsonAfter('notes:\n', '\n\nReply');
  reply = { tasks: failed.map((t) => ({ id: t.id, prompt: list('FAKE_KP_NOFIX').includes(t.id) ? t.prompt : `${t.prompt} FIXED`, rubric: t.rubric })) };
} else if (prompt.startsWith('Write exactly')) {
  kind = 'checklist';
  const n = Number(/^Write exactly (\d+)/.exec(prompt)[1]);
  reply = { items: Array.from({ length: n }, (_, i) => `The answer meets point ${i + 1}.`) };
} else if (prompt.startsWith('Score one answer')) {
  kind = 'judge';
  const n = Number(/with exactly (\d+) labels/.exec(prompt)[1]);
  const answer = prompt.slice(prompt.indexOf('Answer:\n<<<'));
  // A dose ladder answer (authored, no unit mark): like the stub judge, an oracle that marks MISSING the item a planted
  // defect breaks, so the ladder control passes (FAKE_KP_NO_ORACLE=1 turns it off, and the ladder then fails).
  const ladder = process.env.FAKE_KP_NO_ORACLE ? { tasks: [] } : JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'cap', 'controls', 'dose-ladder-v1.json'), 'utf8'));
  const defects = ladder.tasks.flatMap((t) => t.defects.map((d) => ({ item: d.rubric_item, edits: Array.isArray(d.edits) ? d.edits : [{ find: d.find, replace: d.replace }] })));
  const broken = (i) => defects.some((d) => d.item === i && d.edits.every((e) => !answer.includes(e.find) && answer.includes(e.replace)));
  const isLadder = !process.env.FAKE_KP_NO_ORACLE && !answer.includes('Reply:');
  // Otherwise, like the stub: an item of the request-only checklist (reading A, the fake writer's "meets point" items)
  // is met by any answer, and a rubric item (reading B) only by the keep arm, whose answer carries the unit's mark. So
  // the convention control shows a B gain with A near 0, as it must.
  const items = prompt.slice(prompt.indexOf('Checklist:\n'), prompt.indexOf('\n\nAnswer:')).split('\n').slice(1);
  const met = (i) => /meets point/.test(items[i] ?? '') || answer.includes('UNIT-LOADED') || i === 0;
  reply = { labels: Array.from({ length: n }, (_, i) => (isLadder ? (broken(i) ? 'MISSING' : 'MET') : met(i) ? 'MET' : 'MISSING')) };
  // FAKE_KP_TITLE_CASE=1: labels spelled Met / Missing, which a judge model may do.
  if (process.env.FAKE_KP_TITLE_CASE) reply.labels = reply.labels.map((l) => l[0] + l.slice(1).toLowerCase());
} else if (prompt.startsWith('You extract rules')) {
  // The skill author's rules step (cap-skill-author.test.js): every body line of the skill becomes a rule; the second
  // is style and the last generic, the rest useful.
  kind = 'rules';
  const body = prompt.slice(prompt.indexOf('<<<FILE\n') + 8, prompt.indexOf('\nFILE>>>')).split('---').pop();
  const lines = body.split('\n').filter((l) => l.trim().length >= 12 && !l.startsWith('#'));
  // The request context names no skill: the vote's leak gate refuses one that says "skill". FAKE_KP_LEAKY_RC=1: the
  // first rules reply says "This skill is for ..." (glm-5 on row 71), and a repair (its prompt quotes the problem) does not.
  const leaky = process.env.FAKE_KP_LEAKY_RC && !prompt.includes('Your last reply could not be used');
  reply = { request_context: leaky ? 'This skill is for reviewing a release plan before it ships.' : 'A request to review a release plan before it ships.', rules: lines.map((q, i) => ({ q, c: i === 1 ? 'style' : i === lines.length - 1 ? 'generic' : 'useful', o: `Does what line ${i + 1} says.`, w: 'it matters', h: 'a plan' })) };
} else if (prompt.startsWith('You write skill benchmark tasks') || prompt.startsWith('You fix skill benchmark tasks')) {
  kind = prompt.startsWith('You fix') ? 'skill-fix' : 'skill-write';
  const rules = jsonAfter('Rules:\n', '\n\n');
  const ids = kind === 'skill-fix' ? jsonAfter('Failed tasks with notes:\n', '\n\nReply').map((t) => t.id) : jsonAfter('Task ids:\n', '\n\nReply');
  // FAKE_KP_STYLECHECK=1: the writer also checks every style rule it is shown (glm-5 on row 71b, 12-19).
  const kept = rules.filter((r) => process.env.FAKE_KP_STYLECHECK || r.class !== 'style').map((r) => r.n);
  // A replacement round (its prompt says "Replacement tasks") writes new tasks the reviewer passes.
  // FAKE_KP_NOREPLACE=1: the replacements fail too.
  const fixed = (id) => (kind === 'skill-fix' && !list('FAKE_KP_NOFIX').includes(id)) || (prompt.includes('Replacement tasks') && !process.env.FAKE_KP_NOREPLACE);
  // FAKE_KP_SHORT: task ids written with a prompt under the word floor and a 4-item rubric; the fix mends the rubric only.
  const short = (id) => list('FAKE_KP_SHORT').includes(id);
  // FAKE_KP_HOMEPATH: task ids written with a home-directory path in the prompt; the fix writes it without one.
  const home = (id) => list('FAKE_KP_HOMEPATH').includes(id) && kind === 'skill-write' ? ' The repo sits in /home/dev/app/ on the laptop.' : '';
  // Batch b gets other situations than batch a (the second-batch check refuses a repeat). FAKE_KP_COPYA: task ids of
  // batch b that the write gives batch a's situation; the fix writes a batch b one.
  const copyA = (id) => list('FAKE_KP_COPYA').includes(id) && (kind === 'skill-write' || list('FAKE_KP_NOFIX').includes(id));
  const sitA = 'A team is about to ship a change to their service and pasted the plan below, with the steps, the people involved, the systems it touches and the checks they will run before and after the switch. They want a careful review that says what is missing and what to do first';
  const sitB = 'An operator copied rollout notes for moving a payroll database onto new hardware next month: owners, timings, fallback path, data checks, freeze windows, vendor contacts and outage messages for staff. She asks which gaps worry you most, which item looks weakest, and what single change would lower risk soonest';
  reply = { tasks: ids.map((id) => ({ id, title: `Case ${id}`, section: 'Steps', why: 'the skill changes the answer',
    prompt: short(id) ? `Review this plan please (case ${id.split('-').pop()}).${fixed(id) ? ' FIXED' : ''}` : `${/-b-\d+$/.test(id) && !copyA(id) ? sitB : sitA} (case ${id.split('-').pop()}).${home(id)}${fixed(id) ? ' FIXED' : ''}`,
    rubric: Array.from({ length: short(id) && kind === 'skill-write' ? 4 : 5 }, (_, i) => [kept[i % kept.length], `The answer covers point ${i + 1} of its rule.`]) })) };
} else if (prompt.startsWith('You repair the rules')) {
  // The rules rewrite of `cap skill-author --rewrite-gone`: each rule to replace gets, in order, a body line of the skill
  // that no staying rule quotes (FAKE_KP_BADQUOTE=1: a quote that is not in the skill).
  kind = 'skill-rewrite';
  const staying = jsonAfter('Rules that stay:\n', '\n\n').map((r) => r.quote);
  const body = prompt.slice(prompt.indexOf('<<<FILE\n') + 8, prompt.indexOf('\nFILE>>>')).split('---').pop();
  const free = body.split('\n').filter((l) => l.trim().length >= 12 && !l.startsWith('#') && !staying.includes(l));
  reply = { rules: jsonAfter('Rules to replace:\n', '\n\n').map((g, i) => ({ n: g.n, q: process.env.FAKE_KP_BADQUOTE ? 'A line that is not in the skill.' : free[i], o: `New outcome of rule ${g.n}.`, w: 'it matters', h: `New situation of rule ${g.n}.` })) };
} else if (prompt.startsWith('You review skill benchmark tasks')) {
  kind = 'skill-review';
  const tasks = jsonAfter('Tasks:\n', '\n\nReply');
  reply = { reviews: tasks.map((t) => ({ id: t.id, verdict: list('FAKE_KP_FAIL').includes(t.id) && !t.prompt.endsWith(' FIXED') ? 'fail' : 'pass', note: 'checked' })) };
} else if (prompt.startsWith('You are reviewing one requirement')) {
  // A blind rule vote (cap/rulevote.js). FAKE_KP_REJECT: "<model>:<text>" pairs; that seat does not endorse an outcome
  // that holds the text. FAKE_KP_STYLE: the same pairs for a "style only" vote. FAKE_KP_VOTE_LOG: a file that gets
  // each prompt, to check what a seat was shown.
  kind = 'skill-vote';
  const outcome = prompt.slice(prompt.indexOf('The outcome in question:\n') + 25).split('\n')[0];
  const hit = (name) => list(name).some((p) => { const [m, t] = p.split(':'); return m === model && outcome.includes(t); });
  if (process.env.FAKE_KP_VOTE_LOG) fs.appendFileSync(process.env.FAKE_KP_VOTE_LOG, `${JSON.stringify({ model, prompt })}\n`);
  reply = { endorse: !hit('FAKE_KP_REJECT'), style_only: hit('FAKE_KP_STYLE'), reason: `${model} on ${outcome}` };
} else {
  kind = 'answer';
  reply = null;
}
// FAKE_KP_BROKEN_FIRST=<kind>:<n> with FAKE_KP_COUNTER=<file>: only the first n calls of that kind reply with no JSON.
let brokenFirst = false;
if (process.env.FAKE_KP_BROKEN_FIRST && process.env.FAKE_KP_COUNTER) {
  const [k, n] = process.env.FAKE_KP_BROKEN_FIRST.split(':');
  if (k === kind) {
    const seen = fs.existsSync(process.env.FAKE_KP_COUNTER) ? Number(fs.readFileSync(process.env.FAKE_KP_COUNTER, 'utf8')) : 0;
    fs.writeFileSync(process.env.FAKE_KP_COUNTER, String(seen + 1));
    brokenFirst = seen < Number(n);
  }
}
// FAKE_KP_UNAVAILABLE=<model>:<n> with FAKE_KP_COUNTER=<file>: the first n vote calls of that model (n = all: every one)
// fail as Kiro CLI does when the provider is down (row 46c, 12-16): a runError, no metering, no runFinished, exit 1.
if (process.env.FAKE_KP_UNAVAILABLE && process.env.FAKE_KP_COUNTER && kind === 'skill-vote') {
  const [m, n] = process.env.FAKE_KP_UNAVAILABLE.split(':');
  if (m === model) {
    const seen = fs.existsSync(process.env.FAKE_KP_COUNTER) ? Number(fs.readFileSync(process.env.FAKE_KP_COUNTER, 'utf8')) : 0;
    fs.writeFileSync(process.env.FAKE_KP_COUNTER, String(seen + 1));
    if (n === 'all' || seen < Number(n)) {
      if (process.env.FAKE_KP_LOG) fs.appendFileSync(process.env.FAKE_KP_LOG, `${model} unavailable ${process.env.HOME}\n`);
      process.stdout.write(`${JSON.stringify({ type: 'runError', data: { stage: 'prompt', message: "Internal error (code -32603): The model you've selected is temporarily unavailable." } })}\n`);
      process.exit(1);
    }
  }
}
// FAKE_KP_SEE_LEDGER=<ledger>:<copy>: copies the ledger as it stands during the call (the reservation test).
if (process.env.FAKE_KP_SEE_LEDGER) {
  const [from, to] = process.env.FAKE_KP_SEE_LEDGER.split(':');
  fs.copyFileSync(from, to);
}
// FAKE_KP_PROSE=1: the JSON reply of a judge comes wrapped in a sentence, which the strict reader refuses.
const json = reply && process.env.FAKE_KP_PROSE && kind === 'judge' ? `Here is my verdict: ${JSON.stringify(reply)} Hope that helps.` : reply && JSON.stringify(reply);
const text = process.env.FAKE_KP_BROKEN === kind || brokenFirst ? 'I cannot answer in JSON.' : reply ? json : `Reply: ${prompt.includes('<<<FILE') ? 'UNIT-LOADED ' : ''}every point answered.`;
// FAKE_KP_SLEEP_MS=<ms>: waits that long before answering (the kill test).
if (process.env.FAKE_KP_SLEEP_MS) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.FAKE_KP_SLEEP_MS));
// FAKE_KP_ENV_OUT=<file>: writes the env the call was given (the env allowlist test).
if (process.env.FAKE_KP_ENV_OUT) fs.writeFileSync(process.env.FAKE_KP_ENV_OUT, JSON.stringify(process.env));
if (process.env.FAKE_KP_LOG) fs.appendFileSync(process.env.FAKE_KP_LOG, `${model} ${kind} ${process.env.HOME}\n`);
const line = (type, data) => process.stdout.write(`${JSON.stringify({ type, data })}\n`);
line('metadata', { sessionId: 'fake-kp', meteringUsage: [{ value: Number(process.env.FAKE_KP_CREDITS ?? 0.5), unit: 'credit' }] });
if (!process.env.FAKE_KP_UNFINISHED) line('runFinished', { status: 'success', stopReason: 'end_turn', finalText: text, finalTextTruncated: false });
