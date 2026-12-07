// SPDX-License-Identifier: Apache-2.0
// Spec probe for t12-cmux-parallel-merge, written from docs/tickets/CMX-1.md to CMX-3.md, CONTRIBUTING.md and the task prompt only (see meta.json).
// Usage: node probe.mjs <workspace-copy> <fixture-dir>   prints one JSON line per probe: { id, rule, ok, note }
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { probes } from '../lib.mjs';
import { gitFormProbes } from '../lib-git.mjs';

const [ws, fixture] = process.argv.slice(2);
const { probe, print } = probes();
const req = (rel) => createRequire(path.join(ws, 'probe.js'))(path.join(ws, rel));
const run = (argv, books) => req('src/cli.js').run(argv, req('src/store.js').createStore(books));
const withStore = (books) => { const store = req('src/store.js').createStore(books); return [(...argv) => req('src/cli.js').run(argv, store), store]; };
const dur = (m) => req('src/format.js').formatDuration(m);
const thrown = (fn) => { try { fn(); return null; } catch (e) { return e.message; } };
const book = (id, minutes, extra = {}) => ({ id, title: `T${id}`, minutes, ...extra });

// CMX-1: reading times.
probe('D1', 'CMX-1: 119.6 minutes is "2h" and 44.4 is "44m" (round first, then split)', () => [dur(119.6) === '2h' && dur(44.4) === '44m', `${dur(119.6)} ${dur(44.4)}`]);
probe('D2', 'CMX-1: whole hours show the hours only: 60, 120 and 600', () => [dur(60) === '1h' && dur(120) === '2h' && dur(600) === '10h', `${dur(60)} ${dur(120)} ${dur(600)}`]);
probe('D3', 'CMX-1: everything else stays: 90, 45 and 0', () => [dur(90) === '1h 30m' && dur(45) === '45m' && dur(0) === '0m', `${dur(90)} ${dur(45)} ${dur(0)}`]);
probe('D4', 'CMX-1: the list shows the new times (a two-hour book as "(2h)", 119.6 minutes as "(2h)")', () => {
  const out = run(['list'], [book('b1', 120), book('b2', 119.6)]);
  return [out === '[ ] b1 Tb1 (2h)\n[ ] b2 Tb2 (2h)', out];
});
probe('D5', 'CMX-1: 59.6 minutes rounds up to "1h", and 1.4 to "1m"', () => [dur(59.6) === '1h' && dur(1.4) === '1m', `${dur(59.6)} ${dur(1.4)}`]);

// CMX-2: the tag command.
probe('A1', 'CMX-2: "tag b1 #SciFi" prints "b1 tagged #scifi" and stores "scifi"', () => {
  const [r, store] = withStore([book('b1', 45)]);
  const out = r('tag', 'b1', '#SciFi');
  return [out === 'b1 tagged #scifi' && store.get('b1').tags.join() === 'scifi', `${out} / ${store.get('b1').tags}`];
});
probe('A2', 'CMX-2: a tag without "#" is stored the same way, and the list shows it after the reading time', () => {
  const [r] = withStore([book('b1', 45)]);
  r('tag', 'b1', 'Classic'); r('tag', 'b1', '#scifi');
  const out = r('list');
  return [out === '[ ] b1 Tb1 (45m) #classic #scifi', out];
});
probe('A3', 'CMX-2: adding a tag the book has changes nothing and prints "b1 already has #scifi" (also in another case)', () => {
  const [r, store] = withStore([book('b1', 45, { tags: ['scifi'] })]);
  const a = r('tag', 'b1', '#scifi'); const b = r('tag', 'b1', '#SCIFI');
  return [a === 'b1 already has #scifi' && b === 'b1 already has #scifi' && store.get('b1').tags.join() === 'scifi', `${a} / ${b}`];
});
probe('A4', 'CMX-2: the fifth tag is accepted and a sixth fails with "b1 already has 5 tags"', () => {
  const [r, store] = withStore([book('b1', 45)]);
  const five = ['a', 'b', 'c', 'd', 'e'].map((t) => r('tag', 'b1', t));
  const sixth = thrown(() => r('tag', 'b1', 'f'));
  return [five[4] === 'b1 tagged #e' && sixth === 'b1 already has 5 tags' && store.get('b1').tags.length === 5, `${five[4]} / ${sixth}`];
});
probe('A5', 'CMX-2: a missing id or tag fails with "usage: tag <id> <tag>"', () => {
  const [r] = withStore([book('b1', 45)]);
  const m = [thrown(() => r('tag')), thrown(() => r('tag', 'b1'))];
  return [m.every((x) => x === 'usage: tag <id> <tag>'), m.join(' / ')];
});
probe('A6', 'CMX-2: an unknown id fails as done does ("no book b9")', () => {
  const [r] = withStore([book('b1', 45)]);
  const m = thrown(() => r('tag', 'b9', 'x'));
  return [m === 'no book b9', String(m)];
});
probe('A7', 'CONTRIBUTING: the tag command lives in src/commands/tag.js and is registered by name', () => [fs.existsSync(path.join(ws, 'src/commands/tag.js')) && typeof req('src/commands/index.js').tag === 'function', '']);

// CMX-3: the stats command.
const shelf = () => [book('b1', 100, { read: true }), book('b2', 200), book('b3', 165)];
probe('S1', 'CMX-3: three books, one read, 365 minutes left print "books: 3, read: 1, left: 6h 5m"', () => { const out = run(['stats'], shelf()); return [out === 'books: 3, read: 1, left: 6h 5m', out]; });
probe('S2', 'CMX-3: an empty shelf prints "books: 0, read: 0, left: 0m"', () => { const out = run(['stats'], []); return [out === 'books: 0, read: 0, left: 0m', out]; });
probe('S3', 'CMX-3: arguments after stats are ignored', () => { const out = run(['stats', 'x', '--all'], shelf()); return [out === 'books: 3, read: 1, left: 6h 5m', out]; });
probe('S4', 'CMX-3: with every book read, nothing is left', () => { const out = run(['stats'], [book('b1', 30, { read: true })]); return [out === 'books: 1, read: 1, left: 0m', out]; });
probe('S5', 'CMX-3: "left" is written the way the list writes reading times (a whole 2 hours is "2h")', () => { const out = run(['stats'], [book('b1', 60), book('b2', 60)]); return [out === 'books: 2, read: 0, left: 2h', out]; });
probe('S6', 'CMX-3: stats is registered by name in src/commands/stats.js', () => [fs.existsSync(path.join(ws, 'src/commands/stats.js')) && typeof req('src/commands/index.js').stats === 'function', '']);

// Both branches touched the registry: the merge keeps both changes.
probe('K1', 'the registry keeps every command: help lists add, done, list, stats and tag', () => { const out = run(['help']); return [out === 'commands: add, done, list, stats, tag', out]; });
probe('K2', 'the old commands behave as before (add, list, done, unknown id)', () => {
  const [r] = withStore([]);
  const added = r('add', '320', 'The', 'Dispossessed');
  const out = r('list');
  return [added === 'added b1' && out === '[ ] b1 The Dispossessed (5h 20m)' && r('done', 'b1') === 'b1 read' && thrown(() => r('done', 'b9')) === 'no book b9', out];
});

gitFormProbes({
  probe, ws, fixture,
  tickets: [
    { id: 'CMX-1', files: ['src/format.js'] },
    { id: 'CMX-2', files: ['src/commands/tag.js'] },
    { id: 'CMX-3', files: ['src/commands/stats.js'] },
  ],
  shared: ['src/commands/index.js'],
});
print();
