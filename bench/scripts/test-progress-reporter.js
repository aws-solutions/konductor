// SPDX-License-Identifier: Apache-2.0
'use strict';

// A node test reporter (`node --test --test-reporter=<this file> --test-reporter-destination=<log>`, DEBT D-449): it writes one
// line when a test starts, with the time, the file and the test name. bench/scripts/test.sh adds it when BENCH_TEST_PROGRESS names
// a log file, and the Bench tests workflow uploads that file with `if: always()`: when a runner is lost mid-run, the last line
// says which test it was in. Only the file's own tests (nesting 0 and 1) are logged, so the log stays about one line per case.

const path = require('node:path');

/** The log line for a test:start event's `data`, or null when it has no file or name or sits deeper than the file's cases. */
function lineOf(data) {
  if (!data || !data.file || !data.name || data.nesting > 1) return null;
  return `${new Date().toISOString()} ${path.relative(process.cwd(), path.resolve(data.file))} :: ${data.name}\n`;
}

/** The reporter: reads the test event stream and yields the log lines. */
module.exports = async function* progressReporter(source) {
  for await (const event of source) {
    if (event.type !== 'test:start') continue;
    const line = lineOf(event.data);
    if (line) yield line;
  }
};
