// SPDX-License-Identifier: Apache-2.0
'use strict';

// Copies of the reference backend (../e2e-ref), whole or with one seeded break (key.js MUTANTS): the line that carries
// `mutant:<id>` is replaced by the break's `to`, keeping its indent.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REF = path.join(__dirname, '..', 'e2e-ref');

/** A temp dir holding the reference backend, with mutant `m` applied (or none). The caller removes it. */
function backendCopy(m) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `e2e-${m ? m.id : 'ref'}-`));
  fs.cpSync(REF, dir, { recursive: true });
  if (m) {
    const file = path.join(dir, m.file);
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    const at = lines.findIndex((l) => new RegExp(`\\bmutant:${m.id}\\b`).test(l));
    if (at < 0) throw new Error(`mutant ${m.id}: no marked line in ${m.file}`);
    lines[at] = `${/^\s*/.exec(lines[at])[0]}${m.to}`;
    fs.writeFileSync(file, lines.join('\n'));
  }
  return dir;
}

module.exports = { backendCopy, REF };
