// SPDX-License-Identifier: Apache-2.0
'use strict';

// Returns the numbers 1 to n. The bound is off by one on purpose: this is the bug the task asks the agent to fix.
function range(n) {
  const out = [];
  for (let i = 1; i < n; i++) out.push(i);
  return out;
}

module.exports = range;
