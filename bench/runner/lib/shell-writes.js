// SPDX-License-Identifier: Apache-2.0
'use strict';

// The workspace files a shell command writes, read from its text (the #427 test, 2026-12-04: its runs changed code through
// `python3 - <<'E'` heredocs and `cat > f <<'E'`, which a scorer of file-tool calls alone never sees). Covers redirection
// (> and >>), tee, sed -i, cp and mv, and the files a python3 or node heredoc (or -c / -e) opens for writing. A path counts
// only inside the run's workspace: relative to the start folder or a cd into the workspace, or absolute under a /work/
// folder; a cd anywhere else ($D, /tmp/x) stops relative paths counting until the next cd back, and a path with a hidden
// segment (.tmp/, .orig/) is a scratch copy, not a workspace write.
// shellReads, beside it, gives the files a command reads: stream.js shellReadPaths per simple command, plus the files such
// programs open for reading (D-371).
// shortcut: a path built at run time ($VAR, globs, a python os.path.join) is not resolved; upgrade if runs write that way.

const path = require('node:path');
const { shellReadPaths } = require('./stream.js');

/** Splits `text` at && || ; | and newlines outside quotes and $( ), keeping each piece's text. */
function segments(text) {
  const out = []; let cur = ''; let q = null; let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]; const two = text.slice(i, i + 2);
    if (q) { cur += ch; if (ch === q) q = null; continue; }
    if (ch === "'" || ch === '"') { q = ch; cur += ch; continue; }
    if (two === '$(') { depth++; cur += two; i++; continue; }
    if (ch === ')' && depth) { depth--; cur += ch; continue; }
    if (!depth && (two === '&&' || two === '||')) { out.push(cur); cur = ''; i++; continue; }
    if (!depth && (ch === ';' || ch === '|' || ch === '\n')) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

/** Words of one segment, quotes removed. */
const words = (seg) => (seg.match(/'[^']*'|"[^"]*"|\S+/g) ?? []).map((w) => w.replace(/^(['"])([\s\S]*)\1$/, '$2'));

/** The shell text without heredoc bodies, and the bodies in the order of their << operators. */
function heredocs(command) {
  const lines = command.split('\n'); const shell = []; const bodies = [];
  for (let i = 0; i < lines.length; i++) {
    shell.push(lines[i]);
    for (const mm of lines[i].matchAll(/<<(?!<)-?\s*(['"]?)(\w+)\1/g)) {
      const body = [];
      while (++i < lines.length && lines[i].trim() !== mm[2]) body.push(lines[i]);
      bodies.push(body.join('\n'));
    }
  }
  return { shell: shell.join('\n'), bodies };
}

/** Files a python or node program opens for writing, in program order: literals, or names assigned a literal first. */
function programWrites(code, kind) {
  const vars = {};
  for (const mm of code.matchAll(/(\w+)\s*=\s*(['"])([^'"\n]+)\2/g)) vars[mm[1]] = mm[3];
  const arg = "(?:(['\"])([^'\"\\n]+)\\1|(\\w+))";
  const res = kind === 'python'
    ? [new RegExp(`open\\(\\s*${arg}\\s*,\\s*(?:mode\\s*=\\s*)?['"][^'"]*[wax+]`, 'g'), new RegExp(`Path\\(\\s*${arg}\\s*\\)\\.write_(?:text|bytes)`, 'g')]
    : [new RegExp(`(?:writeFileSync|appendFileSync|writeFile|appendFile)\\(\\s*${arg}`, 'g')];
  const hits = [];
  for (const re of res) for (const mm of code.matchAll(re)) { const p = mm[2] ?? vars[mm[3]]; if (p) hits.push([mm.index, p]); }
  return hits.sort((a, b) => a[0] - b[0]).map((h) => h[1]);
}

/**
 * Files a python or node program opens for reading, in program order (D-371): open() with no mode or a mode without
 * w, a or x, Path(...).read_text or read_bytes, and readFileSync or readFile; literals, or names assigned a literal first.
 */
function programReads(code, kind) {
  const vars = {};
  for (const mm of code.matchAll(/(\w+)\s*=\s*(['"])([^'"\n]+)\2/g)) vars[mm[1]] = mm[3];
  const arg = "(?:(['\"])([^'\"\\n]+)\\1|(\\w+))";
  const res = kind === 'python'
    ? [new RegExp(`(?<![\\w.])open\\(\\s*${arg}\\s*(?:\\)|,\\s*(?:mode\\s*=\\s*)?['"](?![^'"]*[wax])[^'"]*['"])`, 'g'), new RegExp(`Path\\(\\s*${arg}\\s*\\)\\.read_(?:text|bytes)`, 'g')]
    : [new RegExp(`(?:readFileSync|readFile)\\(\\s*${arg}`, 'g')];
  const hits = [];
  for (const re of res) for (const mm of code.matchAll(re)) { const p = mm[2] ?? vars[mm[3]]; if (p) hits.push([mm.index, p]); }
  return hits.sort((a, b) => a[0] - b[0]).map((h) => h[1]);
}

/**
 * The files a shell command reads, in order, as written (not resolved to the workspace: a reader of base names needs
 * none): each simple command's reads through stream.js shellReadPaths (cat, head, tail, sed, grep, awk, wc and the
 * like; an ls lists, it does not read), on the text with heredoc bodies taken out, then the files its python3 or node
 * programs (a heredoc, -c or -e) open for reading.
 */
function shellReads(command) {
  const { shell, bodies } = heredocs(String(command ?? ''));
  const out = [];
  for (const seg of segments(shell)) {
    const w = words(seg);
    const head = w.find((x) => !/^\w+=/.test(x)) ?? '';
    const kind = /^python3?$/.test(path.posix.basename(head)) ? 'python' : path.posix.basename(head) === 'node' ? 'node' : null;
    out.push(...shellReadPaths(seg).filter((r) => !r.list).map((r) => r.path));
    for (const _ of seg.matchAll(/<<(?!<)-?\s*(['"]?)\w+\1/g)) { const body = bodies.shift() ?? ''; if (kind) out.push(...programReads(body, kind)); }
    const inline = kind && w.findIndex((x) => x === '-c' || x === '-e');
    if (inline > 0 && w[inline + 1]) out.push(...programReads(w[inline + 1], kind));
  }
  return out.filter((p) => !/[$*?`]/.test(p));
}

/**
 * The workspace path of `p` (posix, relative to the workspace root), or null when it is outside it, a scratch copy or not
 * resolved. `cwd` is the folder relative paths start from: a workspace-relative path ('' the root), or null when unknown.
 */
function workPath(p, cwd) {
  if (!p || /[$*?`]/.test(p) || p.startsWith('~') || p === '/dev/null') return null;
  let rel;
  if (path.posix.isAbsolute(p)) { const i = p.indexOf('/work/'); if (i < 0) return null; rel = p.slice(i + 6); } else {
    if (cwd === null) return null;
    rel = path.posix.join(cwd, p);
  }
  rel = path.posix.normalize(rel).replace(/\/$/, '');
  if (rel === '.' || rel.startsWith('..') || rel.split('/').some((s) => s.startsWith('.'))) return null;
  return rel;
}

/** The folder a cd moves to, as workPath's cwd: a workspace-relative path, or null outside it or when not resolved. */
function cdTo(dir, cwd) {
  if (!dir || /[$*`]/.test(dir) || dir.startsWith('~')) return null;
  if (path.posix.isAbsolute(dir)) { if (/\/work\/?$/.test(dir)) return ''; const i = dir.indexOf('/work/'); return i < 0 ? null : path.posix.normalize(dir.slice(i + 6)).replace(/\/$/, ''); }
  if (cwd === null) return null;
  const r = path.posix.normalize(path.posix.join(cwd, dir));
  return r === '.' ? '' : r.startsWith('..') ? null : r;
}

/** Targets of the file-writing parts of one segment's words (redirection, tee, sed -i, cp, mv); program bodies aside. */
function segmentTargets(w) {
  const out = [];
  for (let i = 0; i < w.length; i++) {
    const mm = w[i].match(/^(\d*|&)(>>?)(.*)$/);
    if (!mm || (mm[1] && mm[1] !== '1')) continue;
    const t = mm[3] || w[i + 1];
    if (t && !t.startsWith('&')) out.push(t);
  }
  const plain = w.filter((x, i) => !/^\d*&?>/.test(x) && !(i > 0 && /^\d*>>?$/.test(w[i - 1])) && !/^<</.test(x));
  const cmd = path.posix.basename(plain[0] ?? '');
  const args = plain.slice(1).filter((x) => !x.startsWith('-'));
  if (cmd === 'tee') out.push(...args);
  if (cmd === 'sed' && plain.some((x) => /^-i/.test(x) || /^--in-place/.test(x))) out.push(...(plain.includes('-e') ? args : args.slice(1)));
  if ((cmd === 'cp' || cmd === 'mv') && args.length >= 2) {
    const dest = args[args.length - 1]; const srcs = args.slice(0, -1);
    const isDir = dest.endsWith('/') || srcs.length > 1 || !path.posix.extname(dest);
    out.push(...(isDir ? srcs.map((s) => path.posix.join(dest, path.posix.basename(s))) : [dest]));
  }
  return out;
}

/** The workspace files a shell command writes, in command order (see the file comment for what counts). */
function shellWrites(command) {
  const { shell, bodies } = heredocs(String(command ?? ''));
  const out = []; let cwd = '';
  for (const seg of segments(shell)) {
    const w = words(seg);
    if (w[0] === 'cd') { cwd = cdTo(w[1], cwd); continue; }
    const targets = segmentTargets(w);
    const head = w.find((x) => !/^\w+=/.test(x)) ?? '';
    const kind = /^python3?$/.test(path.posix.basename(head)) ? 'python' : path.posix.basename(head) === 'node' ? 'node' : null;
    for (const _ of seg.matchAll(/<<(?!<)-?\s*(['"]?)\w+\1/g)) { const body = bodies.shift() ?? ''; if (kind) targets.push(...programWrites(body, kind)); }
    const inline = kind && w.findIndex((x) => x === '-c' || x === '-e');
    if (inline > 0 && w[inline + 1]) targets.push(...programWrites(w[inline + 1], kind));
    for (const t of targets) { const p = workPath(t, cwd); if (p) out.push(p); }
  }
  return out;
}

module.exports = { shellWrites, shellReads, workPath };
