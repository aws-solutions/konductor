// SPDX-License-Identifier: Apache-2.0
'use strict';

// A batch config: the one file through which a batch (tN/scenario.config.js) tells the shared tools where its parts
// live and what it does differently. Only `dir` is required; every other field has the default below.
//   dir             the batch directory
//   prefix          task file prefix (default: the directory name and a dash, `t1-`)
//   fixtureDir(task), hiddenDir(task), solutionDir(id), answerDir(id, kind)   where the parts of a task live; a versioned
//                   task (`<id>-vN`) reads its base task's solutions and answers when it has none of its own
//   variants(task, cfg)   extra answers to score once: [{ name, overlay (a dir or a function of the workspace) }]
//   modes(task, cfg)      replaces the whole list of scored answers (default: reference, stub, lazy, alt, variants)
//   conversation(task, modeName)  a scripted-user conversation for the run (BENCH_CONVERSATION), or null
//   taskErrors(task)      batch rules beyond the loader, as error strings
//   gates(result, defaults)       the gates object (default: dry-run.js defaultGates)
//   score(results)  the score of one pass, { score, hidden, checks } (default: score.js codeScore)
//   canary          { node, python }: where to drop a hung test in a copy of the hidden dir, or false (default)
//   python          false to skip pinning Python 3.12 on PATH
//   env             extra environment variables for the checks (for example a fixed git identity)
//   answers         options of the mechanical answer writers (answers.js): { idPattern, decoys(task), orderedKeys, ... }
//   prompt          { render(id, lib) } for the author prompt (prompt.js)
//   stage           options and extra subcommands of the authoring stage (stage.js)

const fs = require('node:fs');
const path = require('node:path');

/** The base task id of a versioned one: `t8-dec-deploy-strategy-v7` is a new key or prompt on `t8-dec-deploy-strategy`. */
const baseId = (id) => String(id).replace(/-v\d+$/, '');

/**
 * `<dir>/<part>/<id>/<more...>`, or the base task's when a versioned task has none of its own (a versioned task
 * shares its base task's solution and answers). A batch config reads solutions and answers through this.
 */
function partDir(dir, part, id, ...more) {
  const own = path.join(dir, part, id, ...more);
  const base = path.join(dir, part, baseId(id), ...more);
  return !fs.existsSync(own) && base !== own && fs.existsSync(base) ? base : own;
}

function loadConfig(fileOrObject) {
  const raw = typeof fileOrObject === 'string' ? require(fileOrObject) : fileOrObject;
  if (!raw || !raw.dir) throw new Error('a batch config needs dir');
  const cfg = { ...raw };
  const dir = path.resolve(raw.dir);
  cfg.dir = dir;
  cfg.prefix = raw.prefix ?? `${path.basename(dir)}-`;
  cfg.taskFile = raw.taskFile ?? ((id) => path.join(dir, `${id}.json`));
  cfg.readTask = (id) => JSON.parse(fs.readFileSync(cfg.taskFile(id), 'utf8'));
  cfg.ids = raw.ids ?? (() => fs.readdirSync(dir).filter((n) => n.startsWith(cfg.prefix) && n.endsWith('.json')).map((n) => n.slice(0, -5)).sort());
  cfg.fixtureDir = raw.fixtureDir ?? ((task) => path.join(dir, 'fixtures', task.fixture || task.id));
  cfg.hiddenDir = raw.hiddenDir ?? ((task) => path.join(dir, 'hidden', task.hidden || task.id));
  // A versioned task (`<id>-vN`) shares its base task's solution and answers unless it has its own.
  cfg.solutionDir = raw.solutionDir ?? ((id) => partDir(dir, 'solutions', id));
  cfg.answerDir = raw.answerDir ?? ((id, kind) => partDir(dir, 'answers', id, kind));
  cfg.canary = raw.canary ?? false;
  cfg.modes = raw.modes ? (task) => raw.modes(task, cfg) : (task) => defaultModes(task, cfg);
  return cfg;
}

/** reference and stub (repeated), the lazy, alternative and other answers on disk, then the batch's variants. */
function defaultModes(task, cfg) {
  const conv = (name) => (cfg.conversation ? cfg.conversation(task, name) : null);
  const modes = [
    { name: 'reference', overlay: cfg.solutionDir(task.id), repeat: true, conversation: conv('reference') },
    { name: 'stub', overlay: null, repeat: true, conversation: conv('stub') },
  ];
  // `other`: a hand-written correct answer that differs from the reference in substance (other wording, an accepted
  // equivalent figure, findings in another valid place), gated like alt (dry-run.js).
  // `shallow`: an independent careless fix written by a second author (DEBT D-102), gated like lazy (40 or less).
  for (const kind of ['lazy', 'shallow', 'alt', 'other']) {
    const d = cfg.answerDir(task.id, kind);
    if (fs.existsSync(d)) modes.push({ name: kind, overlay: d, conversation: conv(kind) });
  }
  for (const v of cfg.variants ? cfg.variants(task, cfg) : []) modes.push({ conversation: conv(v.name), ...v });
  return modes;
}

module.exports = { loadConfig, defaultModes, partDir, baseId };
