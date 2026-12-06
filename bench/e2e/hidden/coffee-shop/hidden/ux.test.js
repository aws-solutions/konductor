// SPDX-License-Identifier: Apache-2.0
'use strict';

// The customer pages in headless Chromium, 5 points (e2e/ux.js), on the agent's server.
const { scoreArtifact } = require('./e2e/points.js');
const { scoreUx, UX_ITEMS } = require('./e2e/ux.js');
const { startBackend } = require('./e2e/serve.js');
const { STAFF_TOKEN } = require('./e2e/key.js');
const { ROOT } = require('./doc-key.js');

scoreArtifact('ux', UX_ITEMS, async () => {
  const srv = await startBackend(ROOT, { token: STAFF_TOKEN });
  try {
    return await scoreUx(srv ? srv.url : null);
  } finally {
    if (srv) await srv.stop();
  }
});
