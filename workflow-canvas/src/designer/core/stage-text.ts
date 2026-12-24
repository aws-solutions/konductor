// SPDX-License-Identifier: Apache-2.0
import { gateKindOf, instructionOf, type StageKeys } from '../../api/types';
import { withPrompts, type Written } from './prompt-text';
import { scalar } from './scalar-text';
import {
  linesOf,
  scalarSpan as sourceScalarSpan,
  type SourceLine,
} from './source-lines';

/** The stages of a view: all the writer reads of it. */
export interface ViewStages {
  readonly stages: readonly StageKeys[];
}

export type { Written };

/** A stage to write: its name and agent, and the stage of the file it was. */
export interface StageToWrite extends StageKeys {
  /**
   * The place of the stage in the view that the text was read as. It is left
   * out for a stage that the file does not have yet.
   */
  from?: number;
  /**
   * The prompt the stage is to have, as typed: the empty text for none. It is
   * left out to keep the prompt the file has.
   */
  prompt?: string;
}

/** One line of a file and the line break that ends it. */
type Line = SourceLine;

const BOM = '\uFEFF';
// The `stages:` key of the top level, quoted or not, with an optional comment.
const STAGES_KEY = /^(?:stages|"stages"|'stages'):[ \t]*(?:#.*)?$/;
// A line that starts the next top-level key or a document marker, which
// ends the block of stages. A `-` at the start is an item of the block.
const NEXT_KEY = /^(?:[^\s#-]|---|\.\.\.)/;
const BLANK = /^[ \t]*$/;
const COMMENT = /^[ \t]*#/;
const ITEM_START = /^[ \t]*-(?:[ \t]|$)/;
// The header of a block scalar that keeps its trailing blank lines (`|+`,
// `>2+`), whose blank lines at the end of the item are part of the value.
const KEEP_CHOMPING = /:[ \t]+[|>](?:[1-9]?\+|\+[1-9])[ \t]*(?:#.*)?$/;
// Where the dashes go in a list that has no item yet.
const DEFAULT_DASH = '  ';

const isFiller = (line: Line) =>
  BLANK.test(line.text) || COMMENT.test(line.text);
const indentOf = (line: Line) => /^[ \t]*/.exec(line.text)![0];

/** Why the writer leaves a file or a stage as it is. */
const CANNOT_EDIT = {
  notABlock:
    'The stages of this file are written in brackets, as in `stages: [...]`, or not under a top-level `stages:` key, so the editor cannot change them in place. Make the change in a text editor.',
  unmatched:
    'The editor cannot tell where each stage of this file starts, so it cannot change the stages in place. Make the change in a text editor.',
  stage: (name: string) =>
    `The stage \`${name}\` is not written with one key to a line under its dash, so the editor cannot change it in place. Make the change in a text editor.`,
  kind: (name: string) =>
    `The stage \`${name}\` is not written in the plain form that a change of kind reads: known keys, one value to a line, no comments. Change it in the YAML tab.`,
  missing: (key: string, name: string) =>
    `The stage \`${name}\` has no \`${key}\` key, so the editor cannot change its kind. Add the key in the YAML tab.`,
  value: (key: string, name: string) =>
    `The \`${key}\` of the stage \`${name}\` is not one value on the line of its key, so the editor cannot change it in place. Make the change in a text editor.`,
} as const;

// A stage as the file wrote it: the lines of its item, with the comments and
// blank lines in front of it. `lead` counts those, so the dash is at `lead`.
interface Item {
  lines: Line[];
  lead: number;
}

// How the file lays out its list: the comments and blank lines between the
// `stages:` line and the first dash, the lines where the items start, and the
// indent of their dashes. When the list has an item, those lines go with the
// first item like the lines in front of any other; `head` stays in place only
// for a list with no item. An item
// is a line at the shortest dash indent; a dash further in belongs to the
// item above it, as in a list of tags.
interface Layout {
  head: Line[];
  starts: number[];
  dash: string;
}

// The layout of `block`, or `undefined` when something other than comments
// stands in front of the first item, such as a list in the flow form on the
// line below `stages:`. Such a list cannot take items next to it.
function layoutOf(block: Line[]): Layout | undefined {
  const dashes = block.flatMap((line, i) =>
    ITEM_START.test(line.text) ? [{ i, indent: indentOf(line) }] : [],
  );
  const dash = dashes.reduce(
    (least, { indent }) => (indent.length < least.length ? indent : least),
    dashes[0]?.indent ?? DEFAULT_DASH,
  );
  const starts = dashes.filter((d) => d.indent === dash).map((d) => d.i);
  const head = block.slice(0, starts[0] ?? block.length);
  return head.every(isFiller) ? { head, starts, dash } : undefined;
}

// Whether a line at the end of an item belongs in front of the next one: a
// blank line, or a comment no further in than the dashes. A comment further
// in, or a line of a block scalar that starts with `#`, stays with its item,
// and so do the blank lines of an item whose block scalar keeps them.
function movesOn(line: Line, dash: string, keepsBlanks: boolean): boolean {
  if (BLANK.test(line.text)) return !keepsBlanks;
  return COMMENT.test(line.text) && indentOf(line).length <= dash.length;
}

// Splits the block at the start of each item. Comments and blank lines
// between two items go with the one after them, and so do those in front of
// the first item. Those after the last item are the `rest`, which stays in
// place.
function itemsOf(
  block: Line[],
  { head, starts, dash }: Layout,
): { items: Item[]; rest: Line[] } {
  let lead: Line[] = starts.length > 0 ? head : [];
  const items = starts.map((start, n) => {
    const body = block.slice(start, starts[n + 1] ?? block.length);
    const keepsBlanks = body.some((line) => KEEP_CHOMPING.test(line.text));
    let cut = body.length;
    while (cut > 1 && movesOn(body[cut - 1]!, dash, keepsBlanks)) cut -= 1;
    const item = { lines: [...lead, ...body.slice(0, cut)], lead: lead.length };
    lead = body.slice(cut);
    return item;
  });
  return { items, rest: lead };
}

// A new item in the layout of the list: its dashes where the others have
// them, and the agent in line with the name.
function generated(stage: StageKeys, eol: string, dash: string): Line[] {
  const gate = gateKindOf(stage);
  // A gate has the key that names its kind and holds its instruction, where an agent stage has its agent.
  const second =
    gate === undefined
      ? `agent: ${scalar(stage.agent)}`
      : `${gate}: ${scalar(instructionOf(stage) ?? '')}`;
  return [
    { text: `${dash}- name: ${scalar(stage.name)}`, eol, made: true },
    { text: `${dash}  ${second}`, eol, made: true },
  ];
}

const sameStage = (a: StageKeys, b: StageKeys) =>
  a.name === b.name &&
  a.agent === b.agent &&
  gateKindOf(a) === gateKindOf(b) &&
  instructionOf(a) === instructionOf(b);

// A key of a block mapping at the start of `text`, plain or quoted, followed
// by its colon. The name of the key is in one of the three groups.
const KEY =
  /^(?:([A-Za-z_][A-Za-z0-9_-]*)|"([^"\\]*)"|'([^']*)')[ \t]*:(?=[ \t]|$)/;
// A dash with a key after it, and a dash with nothing but a comment.
const DASH_WITH_KEY = /^[ \t]*- +(?=[^\s#])/;
const DASH_ALONE = /^[ \t]*-[ \t]*(?:#.*)?$/;

// The column where the keys of the item's mapping start, or `undefined` when
// the item is not a block mapping, such as `- {name: a, agent: b}`.
function columnOf(item: Item): number | undefined {
  const dashLine = item.lines[item.lead]!.text;
  const withKey = DASH_WITH_KEY.exec(dashLine);
  if (withKey) {
    return KEY.test(dashLine.slice(withKey[0].length))
      ? withKey[0].length
      : undefined;
  }
  if (!DASH_ALONE.test(dashLine)) return undefined;
  const first = item.lines.slice(item.lead + 1).find((line) => !isFiller(line));
  const column = first && indentOf(first);
  return column && column.length > indentOf(item.lines[item.lead]!).length
    ? column.length
    : undefined;
}

const STAGE_SCALAR_RULE = {
  forbiddenFirst: /[#|>&*!{}[\]%@`,?]/,
};

const scalarSpan = (text: string, from: number) =>
  sourceScalarSpan(text, from, STAGE_SCALAR_RULE);

// What YAML reads the scalar text as, or `undefined` for a double-quoted text
// with an escape that JSON does not share; such a value is left alone.
function valueOfScalar(raw: string): string | undefined {
  if (raw.startsWith("'")) return raw.slice(1, -1).replaceAll("''", "'");
  if (!raw.startsWith('"')) return raw;
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Where the value of a key is in the lines of an item. */
interface Field {
  line: number;
  start: number;
  end: number;
}

// The value of `key` in the item, if the file has it as one scalar on the line
// of its key and it reads as `value`, so the writer knows it has the right
// bytes. A line further in after it would be part of the value, or of a
// mapping under the key, so such a value is not one the writer edits.
function fieldOf(
  item: Item,
  column: number,
  key: string,
  value: string,
): Field | undefined {
  const { lines, lead } = item;
  for (let i = lead; i < lines.length; i += 1) {
    const line = lines[i]!;
    const atColumn =
      i === lead || (!isFiller(line) && indentOf(line).length === column);
    const found = atColumn ? KEY.exec(line.text.slice(column)) : null;
    if (!found || (found[1] ?? found[2] ?? found[3]) !== key) continue;
    const span = scalarSpan(line.text, column + found[0].length);
    const next = lines.slice(i + 1).find((other) => !isFiller(other));
    const continues = next && indentOf(next).length > column;
    if (!span || continues) return undefined;
    const raw = line.text.slice(span.start, span.end);
    return valueOfScalar(raw) === value ? { line: i, ...span } : undefined;
  }
  return undefined;
}

/** The keys that only an agent stage takes: a stage that waits for a person loses them when its kind changes. */
const AGENT_ONLY_KEYS = ['prompt', 'prompt_file', 'done_when', 'typed_input'];

/** The keys that a change of kind clears: the outputs of one kind are not the outputs of another. */
const CLEARED_KEYS = ['outputs'];

/** One key of an item with the lines it takes up, from the line of the key to the end of what is under it. */
interface KeyBlock {
  key: string;
  from: number;
  to: number;
}

// The keys of the item's mapping, each with the lines under it.
function keyBlocks(item: Item, column: number): KeyBlock[] {
  const { lines, lead } = item;
  const blocks: KeyBlock[] = [];
  for (let i = lead; i < lines.length; i += 1) {
    const line = lines[i]!;
    const atColumn =
      i === lead ||
      (!isFiller(line) &&
        indentOf(line).length === column &&
        !ITEM_START.test(line.text));
    const found = atColumn ? KEY.exec(line.text.slice(column)) : null;
    if (!found) continue;
    let to = i + 1;
    // A line under the block scalar of a prompt is text of it, whatever it starts with.
    const block = /^prompt:[ \t]*[|>][-+0-9]*[ \t]*$/.test(
      line.text.slice(column),
    );
    for (let j = i + 1; j < lines.length; j += 1) {
      const next = lines[j]!;
      if (isFiller(next)) {
        if (block && !BLANK.test(next.text) && indentOf(next).length > column) {
          to = j + 1;
        }
        continue;
      }
      if (indentOf(next).length <= column) break;
      to = j + 1;
    }
    // The blank lines that follow a block scalar that keeps them are part of its value.
    if (block && /[|>][0-9]?\+[0-9]?/.test(line.text)) {
      while (lines[to] && BLANK.test(lines[to]!.text)) to += 1;
    }
    blocks.push({ key: found[1] ?? found[2] ?? found[3] ?? '', from: i, to });
  }
  return blocks;
}

// What a change of kind reads: the keys of a stage, with a plain or a simply quoted value on one line, and under
// `outputs` and `done_when` the simple map and list that the Designer writes. Any other line (a comment, an anchor, an
// alias, a tag, a flow value, a block scalar, a value over lines, a key that is not known) is not understood.
const STAGE_KEYS = [
  'name',
  'agent',
  'prompt',
  'prompt_file',
  'done_when',
  'typed_input',
  'outputs',
  'outcome',
  'on_fail',
  'max_iterations',
  'on_exhausted',
  'human_review',
  'human_input',
];
const PLAIN_VALUE = /^[^\s#&*!|>[{"'%@`-][^#]*$/;
const QUOTED_VALUE = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')$/;
const EMPTY_FLOW = /^(?:\{\}|\[\])$/;
// The list of check ids that the Designer writes for a `done_when` it adds.
const ID_ITEM = String.raw`(?:[\w.-]+|"(?:[^"\\]|\\.)*")`;
const ID_LIST = new RegExp(String.raw`^\[(?:${ID_ITEM}(?:, ${ID_ITEM})*)?\]$`);
// The one-line map that the Designer writes for the outputs of a stage: `{a: A.md, b: "B #1.md"}`.
const PAIR = String.raw`(?:[\w.-]+|"(?:[^"\\]|\\.)*"): (?:[^\s#&*!|>[{"'%@\`,}-][^,}#]*|"(?:[^"\\]|\\.)*")`;
const FLOW_MAP = new RegExp(String.raw`^\{(?:${PAIR}(?:, ${PAIR})*)?\}$`);
// A row under `outputs`: the name, quoted when plain text cannot hold it, and its colon.
const OUTPUT_ROW = /^(?:[\w.-]+|"(?:[^"\\]|\\.)*"):[ \t]+/;
const simpleValue = (value: string, flow = false) =>
  (PLAIN_VALUE.test(value) && !value.includes(': ')) ||
  QUOTED_VALUE.test(value) ||
  (flow &&
    (EMPTY_FLOW.test(value) || FLOW_MAP.test(value) || ID_LIST.test(value)));

function understood(item: Item, column: number): boolean {
  let under: string | undefined;
  let promptIndent: number | undefined;
  let digit = 0;
  for (let i = item.lead; i < item.lines.length; i += 1) {
    const text = item.lines[i]!.text;
    if (BLANK.test(text)) continue;
    if (COMMENT.test(text) && under !== 'prompt') return false;
    if (i > item.lead && indentOf(item.lines[i]!).length > column) {
      if (under === 'prompt') {
        // The text of a block scalar sits at one indent: a line less deep ends the block, so it is no text of it.
        const indent = indentOf(item.lines[i]!).length;
        promptIndent ??= digit ? column + digit : indent;
        if (indent < promptIndent) return false;
        continue;
      }
      const row = text.trim();
      const fits =
        ((under === 'outputs' || under === 'done_when') &&
          EMPTY_FLOW.test(row)) ||
        (under === 'outputs' && FLOW_MAP.test(row)) ||
        (under === 'outputs' &&
          OUTPUT_ROW.test(row) &&
          simpleValue(row.replace(OUTPUT_ROW, '').trimEnd())) ||
        (under === 'done_when' &&
          /^-[ \t]+/.test(row) &&
          simpleValue(row.replace(/^-[ \t]+/, '').trimEnd()));
      if (!fits) return false;
      continue;
    }
    const found = /^([A-Za-z_][\w-]*):(?:[ \t]+(.*?))?[ \t]*$/.exec(
      text.slice(column),
    );
    if (!found || !STAGE_KEYS.includes(found[1]!)) return false;
    // The prompt may be a block scalar, which the Designer writes for a prompt of several lines.
    if (found[1] === 'prompt' && /^[|>][-+0-9]*$/.test(found[2] ?? '')) {
      under = 'prompt';
      promptIndent = undefined;
      digit = Number(/[0-9]/.exec(found[2]!)?.[0] ?? 0);
      continue;
    }
    const structured = ['outputs', 'done_when'].includes(found[1]!);
    if (found[2] !== undefined && !simpleValue(found[2], structured)) {
      return false;
    }
    under =
      found[2] === undefined && ['outputs', 'done_when'].includes(found[1]!)
        ? found[1]
        : undefined;
  }
  return true;
}

// The lines of an item written for another kind of stage: the key that names the old kind gives way to the one that
// names the new kind, and the keys that the new kind does not take go, with everything under them. Every other line
// stays as it was. An agent stage becomes a gate with the default instruction it was given, a gate becomes an agent
// stage with the agent it was given, and a review and an input swap the name of their key and keep the instruction. A
// stage that is not written in the form `understood` reads is not changed.
function switched(
  item: Item,
  column: number,
  before: StageKeys,
  after: StageKeys,
): Line[] | string {
  const was = gateKindOf(before);
  const will = gateKindOf(after);
  const blocks = keyBlocks(item, column);
  const own = blocks.find((block) => block.key === (was ?? 'agent'));
  if (!own) return CANNOT_EDIT.missing(was ?? 'agent', before.name);
  // A key that the change adds is already in the stage: two of it would be written.
  const doubled = blocks.some(
    (block) =>
      block !== own &&
      (block.key === 'agent' ||
        block.key === 'human_review' ||
        block.key === 'human_input'),
  );
  if (doubled || own.from === item.lead || !understood(item, column)) {
    return CANNOT_EDIT.kind(before.name);
  }
  const dropped = new Set<number>();
  const drop = (block: KeyBlock) => {
    for (let i = block.from; i < block.to; i += 1) dropped.add(i);
  };
  const lines = [...item.lines];
  const first = lines[own.from]!;
  const prefix = first.text.slice(0, column);
  if (was === undefined && will !== undefined) {
    lines[own.from] = {
      ...first,
      text: `${prefix}${will}: ${scalar(instructionOf(after) ?? '')}`,
    };
    for (const block of blocks) {
      if (AGENT_ONLY_KEYS.includes(block.key)) drop(block);
    }
  } else if (was !== undefined && will === undefined) {
    lines[own.from] = {
      ...first,
      text: `${prefix}agent: ${scalar(after.agent)}`,
    };
  } else if (was !== undefined && will !== undefined) {
    const found = KEY.exec(first.text.slice(column));
    if (!found) return CANNOT_EDIT.stage(before.name);
    const rest = first.text.slice(column + found[0].length);
    lines[own.from] = { ...first, text: `${prefix}${will}:${rest}` };
    const was_ = instructionOf(before);
    const later = instructionOf(after);
    if (was_ !== undefined && later !== undefined && was_ !== later) {
      lines[own.from] = {
        ...first,
        text: `${prefix}${will}: ${scalar(later)}`,
      };
    }
  }
  for (const block of blocks) {
    if (CLEARED_KEYS.includes(block.key)) drop(block);
  }
  if (dropped.has(item.lead)) return CANNOT_EDIT.kind(before.name);
  return lines.filter((_, i) => !dropped.has(i));
}

// The lines of an item with the values of the keys that changed replaced, and
// every other byte as it was. The reason when one of them is not in a form
// that the writer edits in place.
function edited(
  item: Item,
  before: StageKeys,
  after: StageKeys,
): Line[] | string {
  const lines = editedLines(item, before, after);
  // A change of kind that is refused always points to the YAML tab.
  return typeof lines === 'string' &&
    gateKindOf(before) !== gateKindOf(after) &&
    !lines.includes('YAML tab')
    ? CANNOT_EDIT.kind(before.name)
    : lines;
}

function editedLines(
  item: Item,
  before: StageKeys,
  after: StageKeys,
): Line[] | string {
  if (sameStage(before, after)) return item.lines;
  const column = columnOf(item);
  if (column === undefined) return CANNOT_EDIT.stage(before.name);
  const lines = [...item.lines];
  const kindChanged = gateKindOf(before) !== gateKindOf(after);
  // The values that changed: the name, the agent, and the instruction of a gate, which is under the key that names its
  // kind. A change of kind is written below, as a whole.
  const changes: [string, string, string][] = [];
  if (before.name !== after.name) {
    changes.push(['name', before.name, after.name]);
  }
  if (!kindChanged) {
    if (before.agent !== after.agent) {
      changes.push(['agent', before.agent, after.agent]);
    }
    const was = instructionOf(before);
    const later = instructionOf(after);
    const kind = gateKindOf(before);
    if (kind !== undefined && later !== undefined && was !== later) {
      // A file with no instruction has no value to write over, so the writer says so instead of dropping the edit.
      if (was === undefined) return CANNOT_EDIT.value(kind, before.name);
      changes.push([kind, was, later]);
    }
  }
  for (const [key, from, to] of changes) {
    const field = fieldOf({ lines, lead: item.lead }, column, key, from);
    if (!field) return CANNOT_EDIT.value(key, before.name);
    const line = lines[field.line]!;
    const text = `${line.text.slice(0, field.start)}${scalar(to)}${line.text.slice(field.end)}`;
    lines[field.line] = { ...line, text };
  }
  return kindChanged
    ? switched({ lines, lead: item.lead }, column, before, after)
    : lines;
}

// Where the block of stages is in `lines`, or `undefined` when the file has no
// `stages:` key of the block form at the top level. `next` is the line of the
// next top-level key, or the end of the file.
function blockIn(lines: Line[]): { key: number; next: number } | undefined {
  const key = lines.findIndex((line, i) =>
    STAGES_KEY.test(i === 0 ? line.text.replace(BOM, '') : line.text),
  );
  if (key < 0) return undefined;
  const next = lines.findIndex(
    (line, i) => i > key && NEXT_KEY.test(line.text),
  );
  return { key, next: next < 0 ? lines.length : next };
}

// The block of stages of a file, as far as the writer can edit it in place.
interface Plan {
  lines: Line[];
  key: number;
  next: number;
  layout: Layout;
  items: Item[];
  rest: Line[];
}

// The plan for a file whose view has `count` stages, or the reason the writer
// cannot change its stages in place.
function planFor(text: string, count: number): Plan | string {
  const lines = linesOf(text);
  const found = blockIn(lines);
  if (!found) return CANNOT_EDIT.notABlock;
  const block = lines.slice(found.key + 1, found.next);
  const layout = layoutOf(block);
  if (!layout) return CANNOT_EDIT.notABlock;
  if (layout.starts.length !== count) return CANNOT_EDIT.unmatched;
  return { lines, ...found, layout, ...itemsOf(block, layout) };
}

// The line break a line ends with. A new line takes the one of the `stages:`
// line, or the first one of the file when that line has none. The last line
// of a block that ends the file ends it as the file did.
function breakOf(line: Line, last: boolean, eol: string, fileEnd?: string) {
  if (last && fileEnd !== undefined) return fileEnd;
  return line.made ? eol : line.eol || eol;
}

// Whether `stages` are the stages of the view, each where the view has it.
function unchanged(
  view: readonly StageKeys[],
  stages: readonly StageToWrite[],
): boolean {
  return (
    view.length === stages.length &&
    stages.every(
      (stage, i) =>
        (stage.from === i ||
          (stage.from === undefined && stage.kind === undefined)) &&
        sameStage(stage, view[i]!),
    )
  );
}

// The lines of each stage in order: the file's own for a stage it has, with
// the values that changed replaced; the item of a deleted stage that matches
// a new one exactly, so deleting and adding back a stage changes nothing; and
// new lines for a stage the file does not have.
function bodyOf(
  plan: Plan,
  view: ViewStages,
  stages: readonly StageToWrite[],
  eol: string,
): Line[] | string {
  const claimed = new Set(stages.map((stage) => stage.from));
  const unused = plan.items.flatMap((_, i) => (claimed.has(i) ? [] : [i]));
  const body: Line[] = [];
  for (const stage of stages) {
    if (stage.from !== undefined) {
      const item = plan.items[stage.from];
      const before = view.stages[stage.from];
      if (!item || !before) return CANNOT_EDIT.unmatched;
      const lines = edited(item, before, stage);
      if (typeof lines === 'string') return lines;
      body.push(...lines);
      continue;
    }
    // A gate is written new: the outputs that the page asks for are written with it, and not found in an item of the file.
    const at =
      stage.kind === undefined
        ? unused.findIndex((i) => sameStage(view.stages[i]!, stage))
        : -1;
    if (at < 0) {
      body.push(...generated(stage, eol, plan.layout.dash));
    } else {
      body.push(...plan.items[unused.splice(at, 1)[0]!]!.lines);
    }
  }
  return body;
}

/**
 * The text of the workflow with the names, agents and order of `stages` in
 * place of its own, or the reason the change cannot be written in place. A
 * stage keeps every byte of its item but the values of the keys that changed,
 * so its other keys, such as `prompt` and `prompt_file`, and its comments
 * stay. A deleted stage takes
 * its item and the comments in front of it; a new stage is written with its
 * dashes where the file's own have them. Every byte outside the block of
 * stages stays: `format`, `version`, `params`, the comments and the line
 * endings. A file whose stages are not a list of items under a top-level key,
 * such as a list in the flow form, is never rewritten whole: the result says
 * why. The same goes for a stage or a value written in a form that cannot be
 * edited in place, when that stage or value changes.
 */
function withNames(
  text: string,
  view: ViewStages,
  stages: readonly StageToWrite[],
): Written {
  if (unchanged(view.stages, stages)) return { ok: true, text };
  const plan = planFor(text, view.stages.length);
  if (typeof plan === 'string') return { ok: false, reason: plan };
  const { lines, key, next, layout, rest } = plan;
  const keyLine = lines[key]!;
  const eol = keyLine.eol || lines.find((line) => line.eol)?.eol || '\n';
  const body = bodyOf(plan, view, stages, eol);
  if (typeof body === 'string') return { ok: false, reason: body };
  const tail = [...rest, ...lines.slice(next)];
  const fileEnd = tail.length === 0 ? (lines.at(-1)?.eol ?? '') : undefined;
  const written = [...(plan.items.length > 0 ? [] : layout.head), ...body].map(
    (line, i, all) => ({
      ...line,
      eol: breakOf(line, i === all.length - 1, eol, fileEnd),
    }),
  );
  // A `stages:` key on the last line of a file has no line break, and the
  // lines written after it need one.
  const head = [
    ...lines.slice(0, key),
    written.length > 0 ? { ...keyLine, eol: keyLine.eol || eol } : keyLine,
  ];
  return {
    ok: true,
    text: [...head, ...written, ...tail]
      .map((line) => line.text + line.eol)
      .join(''),
  };
}

/**
 * The text of the workflow with `stages` in place of its own and their
 * prompts as asked, or the reason the change cannot be written in place. The
 * names and agents are written line by line (see `withNames`), and then the
 * prompts are set with the `yaml` parser (see `withPrompts`), so a stage that
 * has no `prompt` in `stages` keeps the one it has.
 */
export function withStages(
  text: string,
  view: ViewStages,
  stages: readonly StageToWrite[],
): Written {
  const named = withNames(text, view, stages);
  if (!named.ok) return named;
  return withPrompts(
    named.text,
    stages.map(({ name, prompt }) => ({ name, prompt })),
  );
}

/**
 * Why no change to the stages of `text` can be written in place, or
 * `undefined` when the file lays out its stages so that a change can be. A
 * single stage can still refuse a change of its own; see `withStages`.
 */
export function inPlaceBlocker(
  text: string,
  view: ViewStages,
): string | undefined {
  const plan = planFor(text, view.stages.length);
  return typeof plan === 'string' ? plan : undefined;
}
