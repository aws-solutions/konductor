// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-279: the kiro judge call runs with auto compaction off, so a long bundle is never summarized mid-call.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const { mkScratch } = require('./scratch.js');
const path = require('node:path');
const { makeKiroCaller } = require('../../judge/model.js');

test('the kiro judge scratch home turns chat auto compaction off', async () => {
  const root = mkScratch('kbench-judge-settings-');
  try {
    const probe = path.join(root, 'seen-settings.json');
    const bin = path.join(root, 'kiro-cli');
    fs.writeFileSync(bin, `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const file = path.join(process.env.HOME, '.kiro/settings/cli.json');
fs.writeFileSync(${JSON.stringify(probe)}, fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : 'missing');
process.exit(1);
`, { mode: 0o755 });
    const authDb = path.join(root, 'data.sqlite3');
    fs.writeFileSync(authDb, '');
    const call = makeKiroCaller({ authDb, timeoutMs: 20000, scratchRoot: root, kiroBin: bin });
    const out = await call({ model: 'stub', prompt: 'hi' });
    assert.match(out.error, /kiro-cli exit 1/);
    // The auth copy adds app.disableAutoupdates to every scratch HOME (D-305) and keeps the judge's own setting.
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(probe, 'utf8')), { 'chat.disableAutoCompaction': true, 'app.warnOnElevatedPrivileges': false, 'app.disableAutoupdates': true });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const BANNER = 'Warning: Kiro CLI is running as root. Tools and commands can create root-owned files or change permissions. Restart without sudo unless elevated access is intentional.\nHide this warning: kiro-cli settings app.warnOnElevatedPrivileges false\n';
const finished = (finalText) => `process.stdout.write(JSON.stringify({ type: 'runFinished', data: { status: 'success', stopReason: 'end_turn', finalText: ${JSON.stringify(finalText)} } }) + '\\n');`;

// 2026-12-09: the unshare judge runs as uid 0, so every call printed the root banner on stderr. A turn that ended with no reply (Ergo, 6.92
// credits) showed only that banner as its error, which hid the real cause.
async function callWith(script) {
  const root = mkScratch('kbench-judge-banner-');
  try {
    const bin = path.join(root, 'kiro-cli');
    fs.writeFileSync(bin, `#!/usr/bin/env node\n${script}\n`, { mode: 0o755 });
    const authDb = path.join(root, 'data.sqlite3');
    fs.writeFileSync(authDb, '');
    return await makeKiroCaller({ authDb, timeoutMs: 20000, scratchRoot: root, kiroBin: bin })({ model: 'stub', prompt: 'hi' });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('an empty final reply is named as such, and the root banner on stderr is not the error', async () => {
  const out = await callWith(`process.stderr.write(${JSON.stringify(BANNER)}); ${finished('')}`);
  assert.match(out.error, /empty reply/);
  assert.ok(!/root|Hide this warning/.test(out.error), out.error);
});

test('banner lines in the reply are dropped before it is parsed; a real stderr message still shows on failure', async () => {
  const ok = await callWith(`${finished(`${BANNER}{"criteria": []}`)}`);
  assert.equal(ok.text, '{"criteria": []}');
  const bad = await callWith(`process.stderr.write(${JSON.stringify(`${BANNER}boom: no model`)}); process.exit(2);`);
  assert.match(bad.error, /boom: no model/);
  assert.ok(!/Hide this warning/.test(bad.error));
});

// Ergo is judged on kiro-cli (owner, 2026-12-04): one headless call, the model passed by its kiro id, no tool trusted, a scratch HOME
// that is not the real one, and the prompt as the one message (the same prompt and schema as every other judge).
test('the kiro judge call for amazon-ergo is headless, trusts no tool, and runs in a scratch HOME', async () => {
  const root = mkScratch('kbench-judge-ergo-');
  try {
    const probe = path.join(root, 'seen.json');
    const bin = path.join(root, 'kiro-cli');
    fs.writeFileSync(bin, `#!/usr/bin/env node
require('fs').writeFileSync(${JSON.stringify(probe)}, JSON.stringify({ args: process.argv.slice(2), home: process.env.HOME }));
process.exit(1);
`, { mode: 0o755 });
    const authDb = path.join(root, 'data.sqlite3');
    fs.writeFileSync(authDb, '');
    const call = makeKiroCaller({ authDb, timeoutMs: 20000, scratchRoot: root, kiroBin: bin });
    await call({ model: 'amazon-ergo', prompt: 'JUDGE PROMPT' });
    const seen = JSON.parse(fs.readFileSync(probe, 'utf8'));
    assert.deepStrictEqual(seen.args, ['chat', '--no-interactive', '--model', 'amazon-ergo', '--trust-tools=', '--output-format', 'stream-json', 'JUDGE PROMPT']);
    assert.ok(seen.home.startsWith(root) && seen.home !== require('node:os').homedir(), `HOME ${seen.home} is not a scratch HOME`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
