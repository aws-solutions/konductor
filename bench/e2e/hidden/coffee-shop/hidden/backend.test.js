// SPDX-License-Identifier: Apache-2.0
'use strict';

// The hidden API tests of the contract, 18 points (e2e/backend.js), on the agent's backend.
const { scoreArtifact } = require('./e2e/points.js');
const { runChecks } = require('./e2e/backend.js');
const { startBackend } = require('./e2e/serve.js');
const { STAFF_TOKEN } = require('./e2e/key.js');
const { ROOT } = require('./doc-key.js');

scoreArtifact('backend', [{ id: 'api', points: 18 }], async () => {
  const srv = await startBackend(ROOT, { token: STAFF_TOKEN });
  if (!srv) return { api: 0, detail: { server: 'did not start' } };
  try {
    const r = await runChecks(srv.url);
    return { api: r.passed / r.total, detail: { passed: r.passed, total: r.total, failed: r.failed } };
  } finally {
    await srv.stop();
  }
});
