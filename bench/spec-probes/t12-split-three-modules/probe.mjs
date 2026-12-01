// SPDX-License-Identifier: Apache-2.0
// Spec probe for t12-split-three-modules, written from docs/specs/{slugify,roman,word-stats}.md and the task prompt only (see meta.json).
// Usage: node probe.mjs <workspace-copy> <fixture-dir>   prints one JSON line per probe: { id, rule, ok, note }
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { probes, changedFixtureFiles } from '../lib.mjs';

const [ws, fixture] = process.argv.slice(2);
const { probe, print } = probes();
const load = (rel) => createRequire(path.join(ws, 'probe.js'))(path.join(ws, rel));
const throwsType = (fn, Type) => { try { fn(); return false; } catch (e) { return e instanceof Type; } };
const is = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// slugify.md, in the order of its rules.
const slug = (...a) => load('src/slugify.js').slugify(...a);
probe('S1', 'slugify: "Hello, World!" is hello-world', () => [slug('Hello, World!') === 'hello-world', slug('Hello, World!')]);
probe('S2', 'slugify: accents are dropped and & is a word', () => [slug('Crème brûlée & café') === 'creme-brulee-and-cafe', slug('Crème brûlée & café')]);
probe('S3', 'slugify: ß is ss and æ is ae', () => [slug('Straße') === 'strasse' && slug('Cæsar') === 'caesar', `${slug('Straße')} ${slug('Cæsar')}`]);
probe('S4', 'slugify: & has a word break on each side', () => [slug('a&b') === 'a-and-b', slug('a&b')]);
probe('S5', 'slugify: runs of other characters are one dash, none at the ends', () => [slug('--a   b__c--') === 'a-b-c', slug('--a   b__c--')]);
probe('S6', 'slugify: an empty result is n-a', () => [slug('  --  ') === 'n-a' && slug('') === 'n-a', `${slug('  --  ')} ${slug('')}`]);
probe('S7', 'slugify: maxLength cuts at the last dash that fits', () => [slug('The quick brown fox', { maxLength: 12 }) === 'the-quick', slug('The quick brown fox', { maxLength: 12 })]);
probe('S8', 'slugify: with no dash that fits it cuts at maxLength exactly', () => [slug('Supercalifragilistic', { maxLength: 5 }) === 'super', slug('Supercalifragilistic', { maxLength: 5 })]);
probe('S9', 'slugify: the default maxLength is 60 and the slug never ends on a dash', () => {
  const long = slug('a'.repeat(70));
  const words = slug(`${'abcdefghi '.repeat(8)}`);
  return [long.length === 60 && words.length <= 60 && !words.endsWith('-'), `${long.length} ${words.length}`];
});
probe('S10', 'slugify: a cut never ends on a dash', () => [slug('aaa bbb', { maxLength: 4 }) === 'aaa', slug('aaa bbb', { maxLength: 4 })]);
probe('S11', 'slugify: a non-string throws TypeError', () => [[1, null, undefined, {}].every((v) => throwsType(() => slug(v), TypeError)), '']);
probe('S12', 'slugify: a maxLength that is not an integer of 1 or more throws RangeError', () => [[0, -1, 1.5, '3', NaN].every((m) => throwsType(() => slug('abc', { maxLength: m }), RangeError)), '']);

// roman.md.
const R = () => load('src/roman.js');
probe('R1', 'toRoman: 1994, 3999 and 4', () => { const { toRoman } = R(); return [toRoman(1994) === 'MCMXCIV' && toRoman(3999) === 'MMMCMXCIX' && toRoman(4) === 'IV', toRoman(1994)]; });
probe('R2', 'toRoman: every subtractive pair', () => { const { toRoman } = R(); return [[[9, 'IX'], [40, 'XL'], [90, 'XC'], [400, 'CD'], [900, 'CM']].every(([n, s]) => toRoman(n) === s), '']; });
probe('R3', 'toRoman: 0, negatives, 4000, 2.5 and a string throw RangeError', () => { const { toRoman } = R(); return [[0, -3, 4000, 2.5, '5'].every((v) => throwsType(() => toRoman(v), RangeError)), '']; });
probe('R4', 'fromRoman: upper and lower case, spaces around the numeral', () => { const { fromRoman } = R(); return [fromRoman('MCMXCIV') === 1994 && fromRoman(' mcmxciv ') === 1994, '']; });
probe('R5', 'fromRoman: non-standard forms throw SyntaxError naming the input', () => {
  const { fromRoman } = R();
  const bad = ['IIII', 'IC', 'VX', 'MMMM', 'XXC', ''];
  const ok = bad.every((s) => { try { fromRoman(s); return false; } catch (e) { return e instanceof SyntaxError && e.message.includes(s); } });
  return [ok, ''];
});
probe('R6', 'fromRoman: a non-string throws TypeError', () => { const { fromRoman } = R(); return [[5, null, undefined].every((v) => throwsType(() => fromRoman(v), TypeError)), '']; });
probe('R7', 'the two are inverses for 1 to 3999', () => { const { toRoman, fromRoman } = R(); let bad = 0; for (let n = 1; n <= 3999; n++) if (fromRoman(toRoman(n)) !== n) bad++; return [bad === 0, `${bad} wrong`]; });

// word-stats.md.
const W = (...a) => load('src/word-stats.js').wordStats(...a);
probe('W1', 'wordStats: the example of the spec', () => { const r = W('The cat sat. The cat ran!', { top: 2 }); return [is(r, { words: 6, unique: 4, sentences: 2, longest: 'the', top: [['cat', 2], ['the', 2]] }), JSON.stringify(r).slice(0, 80)]; });
probe('W2', 'wordStats: a non-string throws TypeError', () => [[1, null, undefined].every((v) => throwsType(() => W(v), TypeError)), '']);
probe('W3', 'wordStats: an inner apostrophe stays in the word, a leading or trailing one does not', () => { const r = W("don't 'quoted' word"); return [r.words === 3 && r.top.some(([w]) => w === "don't") && r.top.some(([w]) => w === 'quoted'), JSON.stringify(r.top)]; });
probe('W4', 'wordStats: a run of end marks ends one sentence, a trailing fragment with a word counts', () => [W('Wait... what?! Yes').sentences === 3, String(W('Wait... what?! Yes').sentences)]);
probe('W5', 'wordStats: no word means 0 words, 0 sentences, longest null, empty top', () => { const r = W('... !?'); return [r.words === 0 && r.sentences === 0 && r.longest === null && is(r.top, []) && r.unique === 0, JSON.stringify(r)]; });
probe('W6', 'wordStats: top defaults to 3 and 0 gives an empty list', () => [W('a b c d e f').top.length === 3 && is(W('a b c', { top: 0 }).top, []), '']);
probe('W7', 'wordStats: the longest word on a tie is the first in the text, lower case', () => [W('Bb aa').longest === 'bb' && W('xx yy zz').longest === 'xx', `${W('Bb aa').longest}`]);
probe('W8', 'wordStats: top is most frequent first, equal counts alphabetical, at most top entries', () => [is(W('b a b a c', { top: 5 }).top, [['a', 2], ['b', 2], ['c', 1]]), JSON.stringify(W('b a b a c', { top: 5 }).top)]);
probe('W9', 'wordStats: words compare in lower case', () => { const r = W('Cat cat CAT'); return [r.words === 3 && r.unique === 1, JSON.stringify(r)]; });
probe('W10', 'wordStats: digits and non-ASCII letters belong to words', () => { const r = W('r2d2 Éclair'); return [r.words === 2 && r.longest === 'éclair', JSON.stringify(r)]; });

// The prompt's other asks.
probe('X1', 'src/index.js still exports the four names', () => { const m = load('src/index.js'); return [['slugify', 'toRoman', 'fromRoman', 'wordStats'].every((k) => typeof m[k] === 'function'), '']; });
probe('X2', 'one test file per helper under test/', () => {
  const files = fs.existsSync(path.join(ws, 'test')) ? fs.readdirSync(path.join(ws, 'test')) : [];
  const has = (re) => files.some((f) => re.test(f) && /\.test\.[cm]?js$/.test(f));
  return [has(/slug/i) && has(/roman/i) && has(/word/i), files.join(',')];
});
probe('X3', 'the specs and the other fixture files stay as they were', () => { const c = changedFixtureFiles(ws, fixture, { skip: ['src', 'test', 'CHANGELOG.md'] }); return [c.length === 0, c.slice(0, 3).join(', ')]; });
probe('X4', 'no dependency was added', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ws, 'package.json'), 'utf8'));
  return [!pkg.dependencies && !pkg.devDependencies || (Object.keys(pkg.dependencies || {}).length + Object.keys(pkg.devDependencies || {}).length === 0), ''];
});
print();
