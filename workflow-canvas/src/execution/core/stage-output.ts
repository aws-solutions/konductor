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
  /** The pass of a stage of a loop body to read; left out, the newest. */
  iteration?: number,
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

/** The most bytes of UTF-8 in the text of one record. */
const RECORD_BYTES = 8192;
const utf8 = new TextEncoder();

/**
 * Joins the parts of one long text. The server splits a text of more than
 * 8192 bytes over records of one kind, cut at a character boundary, so every
 * part but the last fills its record to within 3 bytes. Records of one kind
 * that are not such parts, such as two notes, stay apart.
 */
export function keptBlocks(records: readonly StageOutputRecord[]): KeptBlock[] {
  const blocks: KeptBlock[] = [];
  let split = false;
  for (const record of records) {
    const last = blocks.at(-1);
    const joins = split && last?.kind === record.kind;
    split = utf8.encode(record.text).length > RECORD_BYTES - 4;
    if (last !== undefined && joins) {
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
  iteration?: number,
): Promise<KeptOutput> {
  const records: StageOutputRecord[] = [];
  let offset = 0;
  // shortcut: reads from 0 and holds the whole file, which is written once and
  // is about 1 MiB at most. Resume from the last next_offset, and cap what is
  // held, once the file grows while a stage runs.
  for (;;) {
    const part =
      iteration === undefined
        ? await read(runId, stage, offset, signal)
        : await read(runId, stage, offset, signal, iteration);
    records.push(...part.records);
    if (part.nextOffset >= part.size || part.nextOffset <= offset) break;
    offset = part.nextOffset;
  }
  return records.length === 0
    ? { kind: 'none' }
    : { kind: 'kept', blocks: keptBlocks(records) };
}
