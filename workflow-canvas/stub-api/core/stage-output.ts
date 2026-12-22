// SPDX-License-Identifier: Apache-2.0
import type { RunStage, StageOutput, StageOutputRecord } from './model.ts';

const NEWLINE = 0x0a;

/**
 * The output file the stub keeps for a stage, as JSON Lines, or `undefined`
 * while its session has not ended. It starts with the stage's prompt. A stage
 * that passed then has its final message; one that is blocked has a final
 * message and a standard error tail, unless it was stopped, which keeps
 * nothing, as on the real server.
 */
export function stageOutputText(
  name: string,
  stage: Pick<RunStage, 'status' | 'reason'>,
): string | undefined {
  const session: StageOutputRecord[] =
    stage.status === 'passed'
      ? [{ kind: 'final', text: `The ${name} stage is done.` }]
      : stage.status === 'blocked' && stage.reason !== 'STOPPED'
        ? [
            { kind: 'final', text: `The ${name} stage could not finish.` },
            {
              kind: 'stderr',
              text: `${stage.reason ?? 'blocked'}: exit status 1`,
            },
          ]
        : [];
  if (session.length === 0) return undefined;
  const records = [
    { kind: 'prompt', text: `You are running stage \`${name}\`.` },
    ...session,
  ];
  return records.map((record) => `${JSON.stringify(record)}\n`).join('');
}

/**
 * Whole records of `text` from the byte `offset`, as the real server reads
 * them: an offset inside a record moves to the next one, the lines read add
 * up to at most `limit` bytes, and the first one is read even when it alone is
 * longer.
 */
export function readStageOutput(
  text: string,
  offset: number,
  limit: number,
  finished: boolean,
): StageOutput {
  const bytes = new TextEncoder().encode(text);
  const size = bytes.length;
  let at = Math.min(offset, size);
  if (at > 0 && bytes[at - 1] !== NEWLINE) {
    const end = bytes.indexOf(NEWLINE, at);
    if (end === -1) return { size, next_offset: at, records: [], finished };
    at = end + 1;
  }
  const start = at;
  const records: StageOutputRecord[] = [];
  const decoder = new TextDecoder();
  for (;;) {
    const end = bytes.indexOf(NEWLINE, at);
    if (end === -1) break;
    if (records.length > 0 && end + 1 - start > limit) break;
    const { kind, text: recordText } = JSON.parse(
      decoder.decode(bytes.subarray(at, end)),
    ) as StageOutputRecord;
    records.push({ kind, text: recordText });
    at = end + 1;
  }
  return { size, next_offset: at, records, finished };
}
