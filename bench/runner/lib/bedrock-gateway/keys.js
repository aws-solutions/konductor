// SPDX-License-Identifier: Apache-2.0
'use strict';

// The gateway's keys: assume-role-shaped JSON ({"Credentials": {AccessKeyId, SecretAccessKey, SessionToken, Expiration}}), as
// `aws sts assume-role` and the Claude Code auth helper print it. Only a temporary key set (ASIA...) is accepted. Values are held in
// memory and never appear in an error message or a log line.

/** The credentials of one JSON text; throws a message that names no value when it is not a temporary key set. */
function parseKeys(text) {
  let c;
  try { c = JSON.parse(text).Credentials; } catch { c = null; }
  if (!c || !/^ASIA/.test(c.AccessKeyId || '') || !c.SecretAccessKey || !c.SessionToken || !Number.isFinite(Date.parse(c.Expiration))) {
    throw new Error('not a temporary key set (Credentials with an ASIA access key, secret, session token and expiry)');
  }
  return { accessKeyId: c.AccessKeyId, secretAccessKey: c.SecretAccessKey, sessionToken: c.SessionToken, expiresAt: Date.parse(c.Expiration) };
}

/** A store the latest valid key set replaces; `current()` throws while there is none or the set has expired. */
function createKeyStore({ now = Date.now } = {}) {
  let keys = null;
  return {
    set(text) { keys = parseKeys(text); },
    current() {
      if (!keys) throw new Error('no keys yet');
      if (keys.expiresAt <= now()) throw new Error('the keys have expired');
      return keys;
    },
  };
}

module.exports = { parseKeys, createKeyStore };
