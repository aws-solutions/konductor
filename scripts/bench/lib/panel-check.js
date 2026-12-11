// SPDX-License-Identifier: Apache-2.0
/**
 * The panel check after a judge job (owner 12-11): every stored answer that any seat has a judgment of must have a
 * judgment of every seat of the panel, so a seat that was skipped never passes silently. An answer that no seat
 * judged (an excluded task, one still waiting) and an answer stored as not loaded are not checked. The answers are
 * read where the layout puts them, so with shared_control_run the `without` arm is the shared run's.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const { ARMS } = require('./layout');
const { seatsOf } = require('./config');
const { readJsonFile } = require('./read-file');

/** The entries of `dir` (names), or [] when it does not exist. */
function namesIn(dir) {
  try {
    return fs.readdirSync(dir);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

/**
 * The judgments missing from the panel, as `skill/batch/task:seat:arm`, sorted.
 * @param {object} o
 * @param {object} o.layout the run's layout (createLayout, with any shared run)
 * @param {object} o.config the settings: models.judges names the seats
 * @param {string[]} o.skills the job's skills
 * @param {string} o.scale `outcome` (reading A) or `items` (reading B)
 */
function missingPanelJudgments({ layout, config, skills, scale }) {
  const seats = seatsOf(config);
  const missing = [];
  for (const skill of skills)
    for (const arm of ARMS) {
      // <run>/answers/<skill>, of this run or of the shared run, from the layout itself.
      const skillDir = path.dirname(path.dirname(layout.answerFile(skill, 'b', 't', arm)));
      for (const batch of namesIn(skillDir))
        for (const name of namesIn(path.join(skillDir, batch))) {
          const suffix = `.${arm}.json`;
          if (!name.endsWith(suffix)) continue;
          const task = name.slice(0, -suffix.length);
          if (readJsonFile(path.join(skillDir, batch, name))?.status !== 'ok') continue;
          const has = seats.filter((seat) => fs.existsSync(layout.judgmentFile(scale, skill, batch, task, seat, arm)));
          if (!has.length) continue;
          for (const seat of seats) if (!has.includes(seat)) missing.push(`${skill}/${batch}/${task}:${seat}:${arm}`);
        }
    }
  return missing.sort();
}

module.exports = { missingPanelJudgments };
