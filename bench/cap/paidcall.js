// SPDX-License-Identifier: Apache-2.0
'use strict';

// One spend-checked model call for the paid keep-or-prune steps (writing a unit baseline, and the pilot run): a
// one-turn `kiro-cli chat` with no tools, in a scratch HOME with only the sign-in copied in (no steering, skills, MCP
// or rules). Spend is reserve-then-settle (D-369 step 3, core/spend.js): before a call the ledger holds the path's
// worst case (`reserve`, 15 unless a path passes the highest call it measured) as a `reserve` row; after it, a `settle`
// row with the same id replaces the reserve with the real credits. A call that reported none settles at its reserve, a
// killed call keeps its reserve held until it expires and then counts as spent. The ledger is read before every call,
// which is refused when settled plus held plus this call's reserve would pass the cap. Rows are only ever appended.
// Each row also carries `counted`, its change to the running total, so a reader that sums `counted` (the bash chains,
// unitSpent) still gets the same figure. Calls are saved by their output prefix, so a rerun reads a finished call back free.
// The read, the check and the reserve run under a lock on the ledger, so parallel callers cannot both pass the cap.
// kiro-cli gets the runner's env allowlist (runner/lib/env.js), never the host env; BENCH_PAID_ENV_KEEP adds names.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseStream, aggregateStream } = require('../runner/lib/stream.js');
const sb = require('../runner/lib/sandbox.js');
const { buildChildEnv } = require('../runner/lib/env.js');
const { withFileLock } = require('../runner/lib/file-lock.js');
const { readJsonl, totalsOf, reservedOf } = require('../core/spend.js');

/** The owner's rule: the credits each paid call is counted at, at least. */
const WORST_PER_CALL = 15;
const TIMEOUT_MS = 25 * 60 * 1000;

class PaidCallRefused extends Error {}

/**
 * The kiro-cli build paid calls default to (D-312), read from its one home, bench/ops/lib.sh (KIRO_PIN_BIN,
 * KIRO_PIN_SHA). Returns { bin, sha }; throws when the file lacks either line.
 */
function kiroPin(libSh = path.join(__dirname, '..', 'ops', 'lib.sh')) {
  const text = fs.readFileSync(libSh, 'utf8');
  const bin = /^KIRO_PIN_BIN=(\S+)$/m.exec(text)?.[1];
  const sha = /^KIRO_PIN_SHA=([0-9a-f]{64})$/m.exec(text)?.[1];
  if (!bin || !sha) throw new Error(`${libSh} has no kiro-cli pin (KIRO_PIN_BIN, KIRO_PIN_SHA)`);
  return { bin, sha };
}

/** Throws PaidCallRefused unless `bin` is a file whose sha256 is `sha`: a bare name on PATH or another build is refused. */
function assertPinned(bin, sha) {
  if (!bin.includes('/') || !fs.statSync(bin, { throwIfNoEntry: false })?.isFile()) throw new PaidCallRefused(`no kiro-cli file at ${bin} (paid calls take a path, not a name on PATH)`);
  const got = crypto.createHash('sha256').update(fs.readFileSync(bin)).digest('hex');
  if (got !== sha) throw new PaidCallRefused(`${bin} is not the pinned kiro-cli (sha256 ${sha.slice(0, 12)}); nothing called`);
}

/**
 * Credits the ledger counts so far: settled calls at their real cost, plus what open reservations hold, plus expired
 * unsettled reserves (core/spend.js totalsOf and reservedOf); 0 when the file does not exist. A row of the older
 * format (no `type`, a `counted` field) counts at its `counted`. A line that is not JSON (a write cut by a kill)
 * counts as one more call at 15, so a torn line never under-counts.
 */
function ledgerSpent(file, now = Date.now()) {
  const { entries, bad } = readJsonl(file);
  const legacy = entries.filter((e) => e.type === undefined);
  const typed = entries.filter((e) => e.type !== undefined);
  // A legacy row with no finite `counted` counts at the worst case: a NaN total would let `NaN > cap` pass the guard.
  const legacyCounted = (e) => (typeof e.counted === 'number' && Number.isFinite(e.counted) ? e.counted : WORST_PER_CALL);
  return legacy.reduce((s, e) => s + legacyCounted(e), 0) + totalsOf(typed, { now }).credits + reservedOf(typed, now).credits + bad * WORST_PER_CALL;
}

/**
 * Measured real credits per call, the 90th percentile of the pilot ledgers (Fable's review, 2026-12-07: 92 answer, 36
 * checklist and 224 judge calls per judge; unit-author write by amazon-ergo and review by gpt-5.6-luna). A dry run prices
 * a paid run from these; a model or kind with no row here counts at WORST_PER_CALL, never at a guess.
 * shortcut: judge is the mean of the three judges' p90 (grok 0.51, luna 0.10, qwen 0.02); upgrade when the panel changes.
 */
const MEASURED_CALL = Object.freeze({ answer: 0.25, checklist: 0.14, judge: 0.21, 'amazon-ergo': { write: 1.29, fix: 1.29 }, 'gpt-5.6-luna': { review: 0.22, recheck: 0.22 } });

/** The measured credits of one call of `kind` (answer, checklist, judge) or of `model` doing `step` (write, fix, review, recheck); WORST_PER_CALL when unmeasured. */
function expectedCredits(kindOrModel, step) {
  const row = MEASURED_CALL[kindOrModel];
  const v = typeof row === 'object' ? row[step] : row;
  return typeof v === 'number' ? v : WORST_PER_CALL;
}

/**
 * Whether a paid run fits `cap` under the reserve-settle rule it really runs by: one call at a time holds one `reserve`,
 * so the run goes on while spent + expected real credits + one reserve is within the cap. `upper` is the old counted
 * total (every call at 15), printed as the upper bound. Returns { need, fits, text }.
 */
function reserveSettleFit({ spent, expected, cap, upper, reserve = WORST_PER_CALL }) {
  const round = (n) => Math.round(n * 100) / 100;
  const need = round(spent + expected + reserve);
  const fits = need <= cap;
  const bound = spent + upper <= cap ? 'fits' : 'does not fit';
  return { need, fits, text: `${fits ? 'fits' : 'does not fit'} under reserve-settle (the paid run): spent ${spent} + expected real ${round(expected)} + one reserve ${reserve} = ${need} ${fits ? '<=' : '>'} cap ${cap}; upper bound (the old counted total, every call at 15) ${upper}: ${bound}` };
}

/** Throws unless `dir` is absolute and outside the home folder (work dirs hold sign-in copies and scratch homes). */
function assertOutsideHome(dir, home = os.homedir()) {
  // The real path of the nearest existing folder, so a link such as /home/me -> /local/home/me cannot hide the home.
  const real = (p) => { let a = path.resolve(p); const rest = []; while (!fs.existsSync(a)) { rest.unshift(path.basename(a)); a = path.dirname(a); } return path.join(fs.realpathSync(a), ...rest); };
  const inside = (h) => !path.relative(real(h), real(dir)).startsWith('..');
  if (!path.isAbsolute(dir) || inside(home)) throw new Error(`work dir ${dir} must be an absolute path outside ${home} (for example under /var/tmp)`);
}

const CREDENTIAL_NAME = /(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|COOKIE|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|AUTH|SESSION)/i;

/** The env of one paid call: the agent allowlist, plus BENCH_PAID_ENV_KEEP names. Throws on a credential-like name. */
function paidEnv(baseEnv, home, tmpdir) {
  const keep = (baseEnv.BENCH_PAID_ENV_KEEP || '').split(',').map((n) => n.trim()).filter(Boolean);
  const bad = keep.filter((n) => CREDENTIAL_NAME.test(n));
  if (bad.length) throw new Error(`BENCH_PAID_ENV_KEEP names ${bad.join(', ')}, which looks like a credential; it is never passed to a paid call`);
  const { env } = buildChildEnv(baseEnv, { home, tmpdir, agentEngine: baseEnv.KIRO_AGENT_ENGINE, keep, konductor: false });
  if (env.KIRO_AGENT_ENGINE === undefined) delete env.KIRO_AGENT_ENGINE;
  return env;
}

// A scratch HOME lives at most one call; one older than the call timeout plus this was left by a killed caller.
const STALE_MARGIN_MS = 5 * 60 * 1000;

/**
 * Removes the `home-*` scratch dirs under `workDir` older than `maxAgeMs` (a SIGKILL skips the cleanup that removes
 * a call's HOME and its copied sign-in database). Returns the removed paths. A live call's HOME is younger than that.
 */
function sweepStaleHomes(workDir, maxAgeMs) {
  let names;
  try { names = fs.readdirSync(workDir); } catch { return []; }
  const removed = [];
  for (const name of names.filter((n) => n.startsWith('home-'))) {
    const dir = path.join(workDir, name);
    const st = fs.lstatSync(dir);
    if (!st.isDirectory() || Date.now() - st.mtimeMs <= maxAgeMs) continue;
    sb.removeAuthCopy(dir);
    fs.rmSync(dir, { recursive: true, force: true });
    removed.push(dir);
  }
  return removed;
}

/** The credits one call settles at: its real credits, or its reserve when the call never reported them. */
const countedOf = (real, finished, reserve = WORST_PER_CALL) => (finished && Number.isFinite(real) ? real : reserve);

/**
 * Makes one call, or reads it back when `<out>.json` exists. Returns { model, text, real, counted, resumed }.
 * @param {object} o
 * @param {string} o.model the kiro-cli model id
 * @param {string} o.prompt the whole prompt
 * @param {string} o.out output prefix: `<out>.json` (the reply), `.stream.jsonl`, `.err`, and `.refused` on a refusal
 * @param {string} o.ledger the spend ledger file; a line is appended for every call made
 * @param {number} o.cap the hard cap in credits: a call is refused when spent + 15 would pass it
 * @param {string} o.workDir where the scratch HOME goes, outside the home folder
 * @param {string} [o.bin] the kiro-cli file (default the bench/ops/lib.sh pin; tests point it at a stub)
 * @param {string} [o.sha] the sha256 `bin` must have (default the pin's); another build or a bare name is refused
 * @param {string} [o.authDb] the sign-in database copied into the scratch HOME
 * @param {string} [o.label] a name for the ledger line
 * @param {number} [o.reserve] the worst case this call holds before it starts (default 15; a path that measured a higher
 *   call of the same kind passes that one). The call is refused when settled + held + reserve would pass the cap.
 * Throws PaidCallRefused on the cap or the pin, and Error when the call ran (and was counted) but gave no finished reply.
 */
function paidCall({ model, prompt, out, ledger, cap, workDir, bin, sha, authDb = sb.defaultAuthDb(), label = path.basename(out), timeoutMs = TIMEOUT_MS, reserve = WORST_PER_CALL }) {
  const done = `${out}.json`;
  if (fs.existsSync(done)) return { ...JSON.parse(fs.readFileSync(done, 'utf8')), resumed: true };
  if (!(cap > 0)) throw new Error('a paid call needs a cap in credits (--cap N)');
  const pin = bin && sha ? null : kiroPin();
  bin = bin ?? pin.bin;
  sha = sha ?? pin.sha;
  try {
    assertPinned(bin, sha);
  } catch (e) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(`${out}.refused`, `${e.message}\n`);
    throw e;
  }
  assertOutsideHome(workDir);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  paidEnv(process.env, workDir, workDir); // refuses a bad BENCH_PAID_ENV_KEEP before anything is reserved
  fs.mkdirSync(workDir, { recursive: true });
  // The reservation is written before the call, so a kill during it (Ctrl-C, SIGKILL, a reboot) still leaves the call
  // counted at 15; the settle line after it adds the real credits above 15. The ledger never under-counts.
  fs.mkdirSync(path.dirname(ledger), { recursive: true });
  const at = new Date().toISOString();
  const id = crypto.randomUUID();
  const expires = new Date(Date.now() + Math.max(timeoutMs, TIMEOUT_MS) + STALE_MARGIN_MS).toISOString();
  withFileLock(`${ledger}.lock`, () => {
    const spent = ledgerSpent(ledger);
    if (spent + reserve > cap) {
      const why = `refused before calling ${model}: spent ${spent} + worst ${reserve} would pass the cap ${cap}`;
      fs.writeFileSync(`${out}.refused`, `${why}\n`);
      throw new PaidCallRefused(why);
    }
    fs.appendFileSync(ledger, `${JSON.stringify({ type: 'reserve', id, label, model, credits: reserve, counted: reserve, reserved: true, expires, at })}\n`);
  });
  sweepStaleHomes(workDir, Math.max(timeoutMs, TIMEOUT_MS) + STALE_MARGIN_MS);
  const home = fs.mkdtempSync(path.join(workDir, 'home-'));
  const cwd = path.join(home, 'cwd');
  const tmpdir = path.join(home, 'tmp');
  let r;
  try {
    for (const d of [cwd, tmpdir]) fs.mkdirSync(d, { recursive: true });
    sb.emptyKiroHome(home);
    sb.copyAuthDb(authDb, home);
    r = spawnSync(bin, ['chat', '--no-interactive', '--trust-tools=', '--model', model, '--output-format', 'stream-json', prompt], {
      cwd, env: paidEnv(process.env, home, tmpdir), encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024,
    });
  } finally {
    sb.removeAuthCopy(home);
    fs.rmSync(home, { recursive: true, force: true });
  }
  fs.writeFileSync(`${out}.stream.jsonl`, r.stdout ?? '');
  fs.writeFileSync(`${out}.err`, `${r.stderr ?? ''}${r.error ? `\n${r.error.message}\n` : ''}`);
  const agg = aggregateStream(parseStream(r.stdout ?? '').events);
  const finished = agg.runFinishedStatus === 'success' && agg.meteringEntries > 0;
  const counted = countedOf(agg.credits, finished, reserve);
  fs.appendFileSync(ledger, `${JSON.stringify({ type: 'settle', id, label, model, credits: counted, counted: counted - reserve, settles: at, callCounted: counted, real: agg.meteringEntries ? agg.credits : null, rc: r.status, finished, at: new Date().toISOString() })}\n`);
  if (!finished || !agg.finalText) throw new Error(`${label}: ${model} gave no finished reply (exit ${r.status}); counted ${counted} credits, see ${out}.err`);
  const reply = { model, text: agg.finalText, real: agg.credits, counted };
  fs.writeFileSync(done, `${JSON.stringify(reply, null, 2)}\n`);
  return { ...reply, resumed: false };
}

/** The first {...} of a reply, parsed; throws when there is none. */
function jsonOf(text) {
  const m = /\{[\s\S]*\}/.exec(String(text));
  if (!m) throw new Error(`no JSON object in the reply: ${String(text).slice(0, 200)}`);
  return JSON.parse(m[0]);
}

/** A reply that ran (and was counted) but could not be read; its saved file was moved aside, so a re-ask makes a new call. */
class ReplyUnreadable extends Error {}

/**
 * paidCall, then `parse(read(text))` of the reply; `read` defaults to jsonOf (the first {...} of the text). A caller that
 * must refuse a reply with prose around its JSON passes a stricter `read` (judgereply.js labelsOf). When the reply
 * cannot be read, its saved file is moved aside (`<out>.bad-<n>.json`), so a rerun asks again (and counts again), and
 * the error is thrown.
 */
function paidJson(o, parse, read = jsonOf) {
  const r = paidCall(o);
  try {
    return { ...r, value: parse(read(r.text)) };
  } catch (e) {
    let n = 1;
    while (fs.existsSync(`${o.out}.bad-${n}.json`)) n += 1;
    fs.renameSync(`${o.out}.json`, `${o.out}.bad-${n}.json`);
    throw new ReplyUnreadable(`${path.basename(o.out)}: the reply of ${o.model} could not be read (${e.message}); kept as ${path.basename(o.out)}.bad-${n}.json, a rerun asks again`);
  }
}

module.exports = { WORST_PER_CALL, MEASURED_CALL, expectedCredits, reserveSettleFit, kiroPin, assertPinned, sweepStaleHomes, PaidCallRefused, ReplyUnreadable, ledgerSpent, assertOutsideHome, countedOf, paidCall, jsonOf, paidJson };
