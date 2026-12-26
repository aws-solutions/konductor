// SPDX-License-Identifier: Apache-2.0
/**
 * `npm run stub`. `STUB_PORT` sets the port. `STUB_WORKFLOW` picks the
 * workflow the session opens: `hello` (the default) runs and passes,
 * `untrusted` refuses a run with `trust_required`, `pending` and `declined`
 * with `trust_pending` and `trust_declined`, `blocked` ends a run with a
 * blocked stage and `busy` has a run that another program started.
 * `STUB_NO_ROOT=1` starts with no workflow open. `STUB_WORKFLOW=gated` serves a
 * workflow with a gate. `STUB_BUILD=7` makes the stub a build at slice 7, as the
 * engine's `preview-slice-7` feature does.
 * `STUB_LAUNCH_CODE` sets the launch code, for tests only: it can be weaker
 * than the contract asks. `STUB_WITHOUT` takes operations out of the
 * session's `capabilities`, as a comma separated list, so the page can be
 * driven against a server that serves less than this contract does.
 * The flag `--with-dev-server` (set by `dev:stub`)
 * changes the hint it prints, and lets the launch code be traded again, so
 * that opening the printed address twice is not a dead end. `STUB_STRICT=1`
 * turns that off: the code works once.
 */
import { DEV_PAGE_PORT, originOf, stubPort } from './address.ts';
import { withoutCapabilities } from './capabilities.ts';
import { stubBuild } from './build.ts';
import { exitOnConfigError } from './config-error.ts';
import { stubWorkflow } from './fixture.ts';
import { reusableLaunchCode } from './launch-mode.ts';
import { startStub } from './http/server.ts';

// `npm run dev:stub` passes this flag, since it starts the dev server too.
const withDevServer = process.argv.includes('--with-dev-server');
const launchCode = process.env.STUB_LAUNCH_CODE || undefined;
const port = exitOnConfigError(() => stubPort());
// `STUB_NO_ROOT=1` starts with no workflow open, as `flow view` with no name does.
const root =
  process.env.STUB_NO_ROOT === '1'
    ? null
    : exitOnConfigError(() => stubWorkflow());
const without = exitOnConfigError(() => withoutCapabilities());
const build = exitOnConfigError(() => stubBuild());
const stub = await startStub({
  port,
  root,
  launchCode,
  without,
  ...(build === undefined ? {} : { build }),
  reusableLaunchCode: reusableLaunchCode(process.argv, process.env),
});

console.log('Workflow canvas stub API (local development only, no real auth)');
console.log(`Listening on ${stub.origin}`);
if (without.length > 0) {
  console.log(`The session does not report: ${without.join(', ')}`);
}
console.log(
  withDevServer
    ? 'The stub serves no page. The dev server runs beside it; open:'
    : 'The stub serves no page. With `npm run dev` running, open:',
);
console.log(`${originOf(DEV_PAGE_PORT)}/#${stub.launchCode}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void stub.close().then(() => process.exit(0)));
}
