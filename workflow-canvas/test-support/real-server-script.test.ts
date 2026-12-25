// SPDX-License-Identifier: Apache-2.0
/**
 * Runs scripts/real-server.sh, the setup that e2e-real.sh and dev-real.sh
 * share, with a stand-in for the konductor binary, so no Rust build is needed.
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const HERE = fileURLToPath(new URL('..', import.meta.url));

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});

/**
 * A konductor that logs each call to `callsFile`, trusts and checks at once (`flow check` fails for a build that does
 * not read the gate keys, when `readsGates` is false) and, for `flow view`, prints `address` and waits.
 */
function fakeKonductor(
  address: string,
  readsGates = true,
): {
  bin: string;
  pidFile: string;
  callsFile: string;
} {
  const folder = mkdtempSync(join(tmpdir(), 'wc-real-server-sh-'));
  folders.push(folder);
  const bin = join(folder, 'konductor');
  const pidFile = join(folder, 'pid');
  const callsFile = join(folder, 'calls');
  writeFileSync(
    bin,
    [
      '#!/bin/sh',
      `echo "$(command -v kiro-cli) $PWD $*" >> ${JSON.stringify(callsFile)}`,
      readsGates
        ? 'if [ "$2" = check ]; then exit 0; fi'
        : 'if [ "$2" = check ]; then echo "the gate keys are not read" >&2; exit 1; fi',
      'if [ "$2" = trust ]; then exit 0; fi',
      `echo $$ > ${JSON.stringify(pidFile)}`,
      `echo ${JSON.stringify(address)}`,
      'exec sleep 30',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return { bin, pidFile, callsFile };
}

function runSetup(bin: string) {
  return spawnSync(
    'bash',
    [
      '-c',
      [
        'set -euo pipefail',
        `bin=${JSON.stringify(bin)}`,
        `here=${JSON.stringify(HERE)}`,
        '. "$here/scripts/real-server.sh"',
        'echo "work=$work"',
        'make_project',
        'echo "gates_ready=$gates_ready"',
        'start_server',
        'echo "origin=$origin"',
        'echo "code=$code"',
        'ls -A "$work/project" "$work/project/.konductor/workflows" "$work/project/.kiro/agents"',
      ].join('\n'),
    ],
    { encoding: 'utf8', timeout: 20_000 },
  );
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('scripts/real-server.sh', () => {
  it('makes the project, reads the launch address, and cleans up on exit', () => {
    const { bin, pidFile, callsFile } = fakeKonductor(
      'http://127.0.0.1:4999/#fake-launch-code',
    );
    const result = runSetup(bin);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('origin=http://127.0.0.1:4999\n');
    expect(result.stdout).toContain('code=fake-launch-code\n');
    expect(result.stdout).toContain('gates_ready=1\n');
    for (const file of [
      '.git',
      'hello.yml',
      'gates.yml',
      'review.md',
      'k-developer.json',
      'k-quality-assurance.json',
    ]) {
      expect(result.stdout).toContain(`${file}\n`);
    }
    const work = /^work=(.+)$/m.exec(result.stdout)?.[1] ?? '';
    expect(work).not.toBe('');
    expect(existsSync(work)).toBe(false);
    expect(alive(Number(readFileSync(pidFile, 'utf8')))).toBe(false);
    const project = `${work}/project`;
    const kiroCli = `${work}/fake-bin/kiro-cli`;
    expect(readFileSync(callsFile, 'utf8')).toBe(
      `${kiroCli} ${project} flow trust hello --yes\n` +
        `${kiroCli} ${project} flow check gates\n` +
        `${kiroCli} ${project} flow trust gates --yes\n` +
        `${kiroCli} ${project} flow view hello --harness kiro-cli\n`,
    );
  }, 30_000);

  it('leaves the gates workflow untrusted and the gate cases off for a build that does not read the gate keys', () => {
    const { bin, callsFile } = fakeKonductor(
      'http://127.0.0.1:4999/#fake-launch-code',
      false,
    );
    const result = runSetup(bin);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('gates_ready=0\n');
    const calls = readFileSync(callsFile, 'utf8');
    expect(calls).toContain('flow check gates\n');
    expect(calls).not.toContain('flow trust gates');
    // The server refuses the file, so the project does not list it.
    expect(result.stdout).not.toContain('gates.yml\n');
  }, 30_000);

  it('stops with a reason when flow view prints no launch address, and cleans up', () => {
    const { bin, pidFile } = fakeKonductor('listening');
    const result = runSetup(bin);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('flow view printed no launch address');
    const work = /^work=(.+)$/m.exec(result.stdout)?.[1] ?? '';
    expect(work).not.toBe('');
    expect(existsSync(work)).toBe(false);
    expect(alive(Number(readFileSync(pidFile, 'utf8')))).toBe(false);
  }, 30_000);

  it('stops a job that expects the gate cases when the build does not take the gates workflow, and shows what the check said', () => {
    const { bin } = fakeKonductor(
      'http://127.0.0.1:4999/#fake-launch-code',
      false,
    );
    const run = (required: string) =>
      spawnSync(
        'bash',
        [
          '-c',
          [
            'set -uo pipefail',
            `bin=${JSON.stringify(bin)}`,
            `here=${JSON.stringify(HERE)}`,
            '. "$here/scripts/real-server.sh"',
            'make_project',
            'require_gates',
            'echo "status=$?"',
          ].join('\n'),
        ],
        {
          encoding: 'utf8',
          timeout: 20_000,
          env: { ...process.env, WC_REQUIRE_GATES: required },
        },
      );

    const required = run('1');
    expect(required.stdout).toContain('status=1\n');
    expect(required.stderr).toContain(
      'WC_REQUIRE_GATES is 1, but `flow check gates` did not take e2e/real/gates.yml',
    );
    // What the check said follows, so that a job can show why the gate cases are off.
    expect(required.stderr).toContain('the gate keys are not read');

    // A build that takes the workflow is not stopped, with the variable set or not.
    const takes = spawnSync(
      'bash',
      [
        '-c',
        [
          'set -uo pipefail',
          `bin=${JSON.stringify(fakeKonductor('http://127.0.0.1:4999/#fake-launch-code').bin)}`,
          `here=${JSON.stringify(HERE)}`,
          '. "$here/scripts/real-server.sh"',
          'make_project',
          'require_gates',
          'echo "status=$?"',
        ].join('\n'),
      ],
      {
        encoding: 'utf8',
        timeout: 20_000,
        env: { ...process.env, WC_REQUIRE_GATES: '1' },
      },
    );
    expect(takes.stdout).toContain('status=0\n');
    expect(takes.stderr).toBe('');

    const left = run('');
    expect(left.stdout).toContain('status=0\n');
    expect(left.stderr).toContain('the gate cases are left out');
  }, 30_000);
});
