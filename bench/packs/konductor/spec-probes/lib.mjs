// SPDX-License-Identifier: Apache-2.0
// Helpers shared by the node spec probes. Part of every task's probe hash (bench/report/spec-probes.js), so a change here
// unsigns every probe that imports it.
import fs from 'node:fs';
import path from 'node:path';

/** A probe list: probe(id, rule, fn) runs fn, which returns [ok, note]; a throw is a failed probe. print() writes JSON lines. */
export function probes() {
  const out = [];
  const probe = (id, rule, fn) => {
    try {
      const [ok, note] = fn();
      out.push({ id, rule, ok: !!ok, note: String(note ?? '').slice(0, 120) });
    } catch (e) {
      out.push({ id, rule, ok: false, note: `threw: ${String(e?.message ?? e).slice(0, 80)}` });
    }
  };
  const print = () => { for (const r of out) console.log(JSON.stringify(r)); };
  return { probe, print };
}

/** The fenced blocks of a Markdown text: [{ lang, body, end }] where end is the index just past the closing fence. */
export function fences(text) {
  const re = /^(`{3,})[ \t]*([\w-]*)[^\n]*\n([\s\S]*?)^\1[ \t]*$/gm;
  const out = [];
  let m;
  while ((m = re.exec(text))) out.push({ lang: m[2].toLowerCase(), body: m[3], end: m.index + m[0].length });
  return out;
}

/** The last fenced json block when nothing but blank space follows it, parsed; else null. */
export function finalJson(text) {
  const all = fences(text).filter((f) => f.lang === 'json');
  const last = all[all.length - 1];
  if (!last || text.slice(last.end).trim() !== '') return null;
  return { value: JSON.parse(last.body), count: all.length };
}

/** The files of `fixture` (relative paths) whose bytes differ in `ws` or are missing there. */
export function changedFixtureFiles(ws, fixture, { skip = [] } = {}) {
  const changed = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(fixture, rel), { withFileTypes: true })) {
      const r = path.join(rel, e.name);
      // dotgit becomes .git and .bench-* files are bench-only; neither is part of what the agent was given to keep.
      if (e.name === 'dotgit' || e.name.startsWith('.bench')) continue;
      if (skip.some((s) => r === s || r.startsWith(`${s}${path.sep}`))) continue;
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) {
        const w = path.join(ws, r);
        if (!fs.existsSync(w) || !fs.readFileSync(w).equals(fs.readFileSync(path.join(fixture, r)))) changed.push(r);
      }
    }
  };
  walk('');
  return changed;
}

export const read = (ws, rel) => fs.readFileSync(path.join(ws, rel), 'utf8');
export const exists = (ws, rel) => fs.existsSync(path.join(ws, rel));
