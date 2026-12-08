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

/** A konductor that trusts at once and, for `flow view`, prints `address` and waits. */
function fakeKonductor(address: string): { bin: string; pidFile: string } {
  const folder = mkdtempSync(join(tmpdir(), 'wc-real-server-sh-'));
  folders.push(folder);
  const bin = join(folder, 'konductor');
  const pidFile = join(folder, 'pid');
  writeFileSync(
    bin,
    [
      '#!/bin/sh',
      'if [ "$2" = trust ]; then exit 0; fi',
      `echo ${JSON.stringify(address)}`,
      `echo $$ > ${JSON.stringify(pidFile)}`,
      'exec sleep 30',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return { bin, pidFile };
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
        'make_project',
        'start_server',
        'echo "origin=$origin"',
        'echo "code=$code"',
        'echo "work=$work"',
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
    const { bin, pidFile } = fakeKonductor(
      'http://127.0.0.1:4999/#fake-launch-code',
    );
    const result = runSetup(bin);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('origin=http://127.0.0.1:4999\n');
    expect(result.stdout).toContain('code=fake-launch-code\n');
    for (const file of [
      '.git',
      'hello.yml',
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
  }, 30_000);

  it('stops with a reason when flow view prints no launch address', () => {
    const { bin } = fakeKonductor('listening');
    const result = runSetup(bin);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('flow view printed no launch address');
  }, 30_000);
});
