// SPDX-License-Identifier: Apache-2.0
import type { StageOutput, StageOutputRecord } from '../../api/types';
import type { FollowedStage } from './run-follow';

/**
 * Reads whole records of a stage's kept output from the byte `offset`, as
 * `GET /api/runs/{id}/stages/{stage}/output` gives them. It rejects with an
 * `ApiError` of code `no_output` when the stage kept none, and when its signal
 * aborts, as `fetch` does.
 */
export type ReadStageOutput = (
  runId: string,
  stage: string,
  offset: number,
  signal: AbortSignal,
) => Promise<StageOutput>;

/** What the Agent view knows of the output a stage kept. */
export type KeptOutput =
  | { readonly kind: 'reading' }
  | { readonly kind: 'none' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'kept'; readonly blocks: readonly KeptBlock[] };

/** Records of one kind in a row, joined into one text. */
export interface KeptBlock {
  readonly kind: string;
  readonly text: string;
}

const LABELS: Readonly<Record<string, string>> = {
  final: 'Final message',
  stderr: 'Error output',
  note: 'Note',
  cut: 'Left out',
};

/** The label of a kind of record, or `undefined` for a kind this page does not know. */
export function keptKindLabel(kind: string): string | undefined {
  return Object.hasOwn(LABELS, kind) ? LABELS[kind] : undefined;
}

/**
 * Whether the stage's session has ended, so the server has written all it
 * keeps of it. A stage still pending when the run ended never had a session.
 */
export function stageOutputReady(stage: FollowedStage): boolean {
  return stage.status === 'passed' || stage.status === 'blocked';
}

/**
 * Joins records of one kind in a row. The server splits a long text over
 * several records of one kind, cut at any byte, so they join with nothing
 * between them.
 */
export function keptBlocks(records: readonly StageOutputRecord[]): KeptBlock[] {
  const blocks: KeptBlock[] = [];
  for (const record of records) {
    const last = blocks.at(-1);
    if (last?.kind === record.kind) {
      blocks[blocks.length - 1] = {
        kind: last.kind,
        text: last.text + record.text,
      };
    } else {
      blocks.push({ kind: record.kind, text: record.text });
    }
  }
  return blocks;
}

/**
 * Reads the whole kept output of a stage from its start, one part after the
 * next, until the file is read to its size. A read that moves no further, or a
 * file read to its size while the stage has not ended, stops with what it has:
 * the next `stage_state` event of the stage is what tells the page to read
 * again. It rejects as `read` does, the abort of `signal` included.
 */
export async function readKeptOutput(
  read: ReadStageOutput,
  runId: string,
  stage: string,
  signal: AbortSignal,
): Promise<KeptOutput> {
  const records: StageOutputRecord[] = [];
  let offset = 0;
  for (;;) {
    const part = await read(runId, stage, offset, signal);
    records.push(...part.records);
    if (part.nextOffset >= part.size || part.nextOffset <= offset) break;
    offset = part.nextOffset;
  }
  return records.length === 0
    ? { kind: 'none' }
    : { kind: 'kept', blocks: keptBlocks(records) };
}
