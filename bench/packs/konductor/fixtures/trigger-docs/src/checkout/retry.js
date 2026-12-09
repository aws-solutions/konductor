'use strict';

// Hand-written retry for checkout's outbound calls (the SDK's own retry middleware is turned off in client.js).

async function withRetry(fn, { attempts = 3, baseMs = 50 } = {}) {
  let last;
  for (let i = 0; i < attempts; i++) {
    try { return await fn(); } catch (e) { last = e; await new Promise((r) => setTimeout(r, baseMs * 2 ** i)); }
  }
  throw last;
}

module.exports = { withRetry };
