#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * bench/bench.js - the bench's top entry (DEBT D-342). It runs every command of runner/bench.js, plus the report-side
 * commands, whose code lives in report/. A file in runner/ may not require report/ (runner/test/import-layers.test.js),
 * so those commands are wired here, one layer above both.
 *
 *   node bench/bench.js <command> [flags]   (same flags as node bench/runner/bench.js; see its usage)
 */
'use strict';

const runner = require('./runner/bench.js');

// Report-side commands: name to function. Each module loads only when its command runs.
const REPORT_DISPATCH = {
  'refs-report': (opts) => require('./report/refs.js').cmdRefsReport(opts),
  'probe-report': (opts) => require('./report/probes.js').cmdProbeReport(opts),
  'canary-report': (opts) => require('./report/canary-layers.js').cmdCanaryReport(opts),
  'plant-report': (opts) => require('./report/plant.js').cmdPlantReport(opts),
  'plant-trace': (opts) => require('./report/plant-trace/index.js').cmdPlantTrace(opts),
  sim: (opts) => require('./report/plant-sim/index.js').cmdSim(opts),
  'spec-probe-check': (opts) => require('./report/spec-probes.js').cmdSpecProbeCheck(opts),
  'spec-probe-sign': (opts) => require('./report/spec-probes.js').cmdSpecProbeSign(opts),
  'measures-report': (opts) => require('./report/measures.js').cmdMeasuresReport(opts),
};

const DISPATCH = { ...runner.DISPATCH, ...REPORT_DISPATCH };

if (require.main === module) {
  runner.main(process.argv.slice(2), DISPATCH).catch((e) => {
    console.error(`bench: ${e.message}`);
    process.exit(1);
  });
}

module.exports = { DISPATCH, REPORT_DISPATCH };
