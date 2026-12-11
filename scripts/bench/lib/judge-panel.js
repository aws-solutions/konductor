// SPDX-License-Identifier: Apache-2.0
/**
 * The judge panel a report names, with each seat's calibration (owner 12-11, option C). A seat is calibrated when its
 * model's family has a `calibrated` entry in bench/judge/calibrated-panel.json; a family with only a `failed` entry
 * is an uncalibrated seat, and the report says so at the top, so a reading with such a seat is read as provisional.
 * Pure apart from reading that file.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const { seatsOf } = require('./config');
const { familyOf } = require('../../../bench/judge/family');

const PANEL_FILE = path.join(__dirname, '..', '..', '..', 'bench', 'judge', 'calibrated-panel.json');
/**
 * The calibration record names its judges by their kiro-cli names; a seat names a Bedrock id. Calibration belongs to
 * one model, not to its family, so a seat is matched by name only. shortcut: a hand list; add a row when a judge is
 * calibrated under a new id.
 */
const RECORD_NAMES = Object.freeze({
  'global.openai.gpt-5.6-luna': 'gpt-5.6-luna',
  'us.xai.grok-4.7': 'grok-4.7',
  'deepseek.v3.2': 'deepseek-3.2',
  'zai.glm-5': 'glm-5',
  'qwen.qwen3-coder-next': 'qwen3-coder-next',
  'minimax.minimax-m2.5': 'minimax-m2.5',
});
/** Display names of the families a note may name. */
const FAMILY_NAMES = Object.freeze({ deepseek: 'DeepSeek', glm: 'GLM', qwen: 'Qwen', gpt: 'GPT', grok: 'grok', ergo: 'Ergo', minimax: 'MiniMax' });

/**
 * The panel of `config`: { bar, seats: [{ seat, model, family, calibrated, kappa }], note }. `note` names the first
 * uncalibrated seat ("third seat uncalibrated (DeepSeek 0.09)"), or is null when every seat is calibrated.
 * @param {object} config the loaded settings
 * @param {string} [file] the calibration record
 */
function panelOf(config, file = PANEL_FILE) {
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  const entryOf = (list, name) => (record[list] || []).find((entry) => entry.judge === name) || null;
  const seats = seatsOf(config).map((seat) => {
    const model = config.models.judges[seat];
    const family = familyOf(model);
    const name = RECORD_NAMES[model] ?? model;
    const passed = entryOf('calibrated', name);
    const failed = passed ? null : entryOf('failed', name);
    return { seat, model, family, calibrated: Boolean(passed), kappa: (passed || failed)?.kappa ?? null };
  });
  // Counted after the calibrated seats: with 2 calibrated, the uncalibrated one is the "third seat" of the panel.
  const weak = seats.filter((s) => !s.calibrated);
  const calibrated = seats.length - weak.length;
  const name = (s) => `${FAMILY_NAMES[s.family] ?? s.family ?? s.model} ${s.kappa ?? 'not tested'}`;
  const ordinal = ['first', 'second', 'third', 'fourth', 'fifth'][calibrated] ?? `seat ${calibrated + 1}`;
  const note = !weak.length ? null : weak.length === 1 ? `${ordinal} seat uncalibrated (${name(weak[0])})` : `${weak.length} seats uncalibrated (${weak.map(name).join(', ')})`;
  return { bar: record.bar, seats, note };
}

/** The report lines of a panel: one line naming every seat, then the note in bold when a seat is uncalibrated. */
function panelLines(panel) {
  const seat = (s) => `${s.seat} ${s.model} (${s.family ?? 'unknown family'}, ${s.calibrated ? 'calibrated' : 'uncalibrated'}, kappa ${s.kappa ?? 'not tested'})`;
  const lines = [`Judge panel: ${panel.seats.map(seat).join(', ')}. Calibration bar ${panel.bar}.`, ''];
  if (panel.note)
    lines.push(`**${panel.note[0].toUpperCase()}${panel.note.slice(1)}.** Read the labels below as provisional until a reading with calibrated seats only.`, '');
  return lines;
}

module.exports = { PANEL_FILE, panelOf, panelLines };
