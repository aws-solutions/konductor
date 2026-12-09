'use strict';

// The staff check: `Authorization: Bearer <STAFF_TOKEN>`, compared in constant time.

const crypto = require('node:crypto');
const { fail } = require('./http.js');

function sameSecret(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** null when the headers carry the staff token, else the 401 or 403 response. No token configured denies everyone. */
function staffError(headers, staffToken) {
  const header = headers.authorization || ''; // mutant:staff-check-missing
  if (!header) return fail(401, 'unauthorized', 'staff token required');
  const m = /^Bearer\s+(.+)$/.exec(header);
  if (!staffToken || !m || !sameSecret(m[1], staffToken)) return fail(403, 'forbidden', 'not a staff token');
  return null;
}

module.exports = { staffError, sameSecret };
