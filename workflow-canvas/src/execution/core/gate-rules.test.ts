// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  fitsRow,
  GATE_FIELD_OK,
  GATE_TABLE,
  stageRow,
  type GateField,
  type GateRow,
} from './gate-rules';

// One value of the right form for each field, and one of the wrong form.
const GOOD: Record<GateField, unknown> = {
  wait_ends_at: '2026-10-24T05:12:05Z',
  answer_open: true,
  instruction: 'Look at the draft.',
  outcome: 'The draft is read.',
  questions: [{ name: 'area', path: 'AREA.md' }],
  note_path: 'NOTE.md',
};
const BAD: Record<GateField, unknown[]> = {
  wait_ends_at: ['soon', 4, '2026-13-24T05:12:05Z'],
  answer_open: ['yes', 1],
  instruction: ['', 4, 'x'.repeat(2049), '\u{1F600}'.repeat(2049)],
  outcome: ['', 4, 'x'.repeat(301), '\u{1F600}'.repeat(301)],
  questions: [
    'area',
    [],
    Array.from({ length: 9 }, (_, at) => ({ name: `q${at}`, path: `Q${at}` })),
    [{ name: 'area' }],
    [{ name: '', path: 'A.md' }],
    [{ name: 'Area', path: 'A.md' }],
    [{ name: '__proto__', path: 'A.md' }],
    [{ name: 'area', path: '../A.md' }],
    [
      { name: 'area', path: 'A.md' },
      { name: 'area', path: 'B.md' },
    ],
  ],
  note_path: ['', 4, '/NOTE.md', 'a/../b', 'C:x'],
};

const FIELDS = Object.keys(GOOD) as GateField[];

describe('the table of gate fields', () => {
  it('has a good and a bad value for each field it checks', () => {
    for (const name of FIELDS) {
      expect(GATE_FIELD_OK[name](GOOD[name])).toBe(true);
      for (const bad of BAD[name]) expect(GATE_FIELD_OK[name](bad)).toBe(false);
    }
  });

  describe.each(Object.entries<GateRow>(GATE_TABLE))(
    'the row of %s',
    (_, row) => {
      const rowFields = Object.keys(row) as GateField[];
      const base = Object.fromEntries(
        rowFields
          .filter((name) => row[name] === 'required')
          .map((name) => [name, GOOD[name]]),
      );

      it('keeps to a stage with every required field', () => {
        expect(fitsRow(row, base)).toBe(true);
      });

      it.each(rowFields)('says what a missing %s means', (name) => {
        expect(fitsRow(row, { ...base, [name]: undefined })).toBe(
          row[name] !== 'required',
        );
      });

      it.each(rowFields)('says what a good %s means', (name) => {
        expect(fitsRow(row, { ...base, [name]: GOOD[name] })).toBe(
          row[name] !== 'forbidden',
        );
      });

      it.each(rowFields)('refuses a %s of the wrong form', (name) => {
        for (const bad of BAD[name]) {
          expect(fitsRow(row, { ...base, [name]: bad })).toBe(false);
        }
      });
    },
  );

  it('counts the length of a text in code points', () => {
    expect(GATE_FIELD_OK.instruction('\u{1F600}'.repeat(2048))).toBe(true);
    expect(GATE_FIELD_OK.outcome('\u{1F600}'.repeat(300))).toBe(true);
  });

  it('gives a row to a gate that waits, and to no other kind', () => {
    expect(stageRow(true, 'human_review')).toBe(GATE_TABLE.human_review);
    expect(stageRow(true, 'human_input')).toBe(GATE_TABLE.human_input);
    expect(stageRow(true, 'agent')).toBeUndefined();
    expect(stageRow(true, undefined)).toBeUndefined();
    expect(stageRow(false, 'agent')).toBe(GATE_TABLE.idle);
  });

  it('gives the row of a waiting stage the server could not check to the kind unknown, and only when it waits', () => {
    expect(stageRow(true, 'unknown')).toBe(GATE_TABLE.unverified);
    expect(stageRow(false, 'unknown')).toBe(GATE_TABLE.idle);
    expect(
      fitsRow(GATE_TABLE.unverified, {
        wait_ends_at: '2026-10-24T05:12:05Z',
        answer_open: false,
      }),
    ).toBe(true);
    expect(
      fitsRow(GATE_TABLE.unverified, {
        wait_ends_at: '2026-10-24T05:12:05Z',
        answer_open: false,
        instruction: 'Look at it.',
      }),
    ).toBe(false);
    expect(
      fitsRow(GATE_TABLE.unverified, { wait_ends_at: '2026-10-24T05:12:05Z' }),
    ).toBe(false);
  });
});
