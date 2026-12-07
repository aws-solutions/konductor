// SPDX-License-Identifier: Apache-2.0
'use strict';

// `--json` mode of `run`, `report` and `plant-report` (BACKLOG B-039): stdout holds exactly one JSON object that
// docs/verdict-schema.json describes, and the lines for people go to stderr. When a command fails, stdout stays empty and
// the exit code and the message on stderr say why.

/** The function a command prints its human lines with: stdout normally, stderr in `--json` mode. */
const sayFor = (opts) => (opts.json ? console.error : console.log);

/** Prints `obj` as the one JSON document of the command, on stdout. */
function emitJson(obj) {
  process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
}

module.exports = { sayFor, emitJson };
