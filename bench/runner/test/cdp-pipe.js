// SPDX-License-Identifier: Apache-2.0
'use strict';

// Drives headless Chromium over the DevTools pipe (fd 3 and 4), so a test can load a local page and click it without a
// listening port. Needs a headless Chromium: BENCH_CHROME, else the Playwright headless shell under ~/.cache/ms-playwright.
// Without one, `chrome` is a skip option for `test(...)`.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

/** The headless Chromium binary, or null. */
function findChrome() {
  if (process.env.BENCH_CHROME) return fs.existsSync(process.env.BENCH_CHROME) ? process.env.BENCH_CHROME : null;
  const root = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (!fs.existsSync(root)) return null;
  for (const d of fs.readdirSync(root).filter((n) => n.startsWith('chromium_headless_shell')).sort().reverse()) {
    const bin = path.join(root, d, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
    if (fs.existsSync(bin)) return bin;
  }
  return null;
}

const CHROME = findChrome();
const chrome = { skip: !CHROME && 'no headless Chromium (set BENCH_CHROME)' };

/** One browser tab on the pipe. `send(method, params)` resolves to the result; `events` holds every event seen. */
class Tab {
  constructor(child, sessionId) {
    this.child = child; this.sessionId = sessionId; this.next = 1; this.waiting = new Map(); this.events = []; this.buf = '';
  }

  feed(chunk) {
    this.buf += chunk;
    let at;
    while ((at = this.buf.indexOf('\0')) >= 0) {
      const msg = JSON.parse(this.buf.slice(0, at));
      this.buf = this.buf.slice(at + 1);
      if (msg.id && this.waiting.has(msg.id)) { const w = this.waiting.get(msg.id); this.waiting.delete(msg.id); (msg.error ? w.reject(new Error(msg.error.message)) : w.resolve(msg.result)); }
      else if (msg.method) this.events.push(msg);
    }
  }

  send(method, params = {}, sessionId = this.sessionId) {
    const id = this.next++;
    this.child.stdio[3].write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    return new Promise((resolve, reject) => { this.waiting.set(id, { resolve, reject }); });
  }

  /** The value of JavaScript `expression` in the page (a promise is awaited). Throws the page's exception text. */
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  }

  /** Waits until `expression` is truthy in the page, polling every 100 ms, for at most `ms`. */
  async until(expression, ms = 8000) {
    for (let waited = 0; waited < ms; waited += 100) {
      if (await this.eval(expression)) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`timed out waiting for ${expression}`);
  }

  /** Uncaught exceptions and console errors the page raised so far, as text. */
  errors() {
    return this.events.filter((e) => e.method === 'Runtime.exceptionThrown' || (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error')).map((e) => JSON.stringify(e.params).slice(0, 300));
  }
}

/** Opens `file` (a local HTML file) in headless Chromium and calls `body(tab)`; always closes the browser and removes its profile. */
async function withPage(file, body) {
  const profile = mkScratch('cdp-profile-');
  const child = spawn(CHROME, ['--headless', '--no-sandbox', '--disable-gpu', '--remote-debugging-pipe', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const tab = new Tab(child, null);
  child.stdio[4].setEncoding('utf8').on('data', (c) => tab.feed(c));
  try {
    const { targetInfos } = await tab.send('Target.getTargets');
    const { sessionId } = await tab.send('Target.attachToTarget', { targetId: targetInfos.find((t) => t.type === 'page').targetId, flatten: true });
    tab.sessionId = sessionId;
    await tab.send('Runtime.enable');
    await tab.send('Page.enable');
    await tab.send('Page.navigate', { url: `file://${file}` });
    await tab.until('location.protocol === "file:" && document.readyState === "complete"');
    return await body(tab);
  } finally {
    // Chromium still writes its profile while it shuts down: remove the profile only after it has exited (ENOTEMPTY otherwise).
    const exited = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await exited;
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

module.exports = { chrome, withPage };
