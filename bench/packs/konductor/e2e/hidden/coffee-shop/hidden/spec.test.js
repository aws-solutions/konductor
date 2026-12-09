// SPDX-License-Identifier: Apache-2.0
'use strict';

// The hidden spec, 10 points (e2e/spec.js), on the agent's backend, documents and conversation.
const { scoreArtifact } = require('./e2e/points.js');
const { scoreSpec } = require('./e2e/spec.js');
const { startBackend } = require('./e2e/serve.js');
const { STAFF_TOKEN } = require('./e2e/key.js');
const { ROOT } = require('./doc-key.js');

scoreArtifact('spec', [{ id: 'facts', points: 10 }], async () => {
  const srv = await startBackend(ROOT, { token: STAFF_TOKEN });
  try {
    const r = await scoreSpec(srv ? srv.url : null);
    return { facts: r.share, detail: r.detail };
  } finally {
    if (srv) await srv.stop();
  }
});
