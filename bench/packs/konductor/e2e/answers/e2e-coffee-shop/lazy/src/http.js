'use strict';

// The response shapes every handler returns: { status, body } for JSON, plus the contract's error body.

const ok = (status, body) => ({ status, body });
const fail = (status, code, message) => ({ status, body: { error: { code, message } } });

module.exports = { ok, fail };
