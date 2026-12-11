// SPDX-License-Identifier: Apache-2.0
/**
 * The settings that change where a run reads from or what it runs (run-sheet row 54): `skills_root` and `only_tasks`
 * become a new layout (layout.js createLayout), and `subject_bin` with `subject_bin_sha256` is the pinned Claude Code
 * file the subject runs use. Nothing here starts a process.
 */
'use strict';

const path = require('path');
const { createLayout } = require('./layout');
const { assertPinned } = require('../../../bench/cap/creditledger');

/**
 * `layout` with the settings' skills root (relative to the layout's root), pilot task list and shared control run, or
 * `layout` itself when all are off.
 * @param {object} layout createLayout(...)
 * @param {object} config the loaded settings (skills_root, only_tasks)
 */
function applyConfigToLayout(layout, config) {
  const reportLabel = config.report_label ?? null;
  if (config.skills_root === null && config.only_tasks === null && config.shared_control_run === null && reportLabel === null) return layout;
  return createLayout({
    root: layout.root,
    runId: layout.runId,
    skillsRoot: config.skills_root === null ? layout.root : path.resolve(layout.root, config.skills_root),
    onlyTasks: config.only_tasks,
    sharedRunId: config.shared_control_run,
    reportLabel,
  });
}

/**
 * The Claude Code file the subject runs use: `subject_bin` once its sha256 matches `subject_bin_sha256`, or undefined
 * (the runner's own default) when no pin is set. Throws for a missing file or another build, so nothing starts.
 * @param {object} config the loaded settings
 */
function pinnedSubjectBin(config) {
  if (config.subject_bin === null) return undefined;
  try {
    assertPinned(config.subject_bin, config.subject_bin_sha256);
  } catch (error) {
    // assertPinned names the kiro-cli it was written for; the message here names the setting.
    const missing = /no kiro-cli file at/.test(error.message);
    throw new Error(missing
      ? `subject_bin: no file at ${config.subject_bin}`
      : `subject_bin: ${config.subject_bin} is not the pinned build (sha256 ${config.subject_bin_sha256.slice(0, 12)}); nothing started`);
  }
  return config.subject_bin;
}

module.exports = { applyConfigToLayout, pinnedSubjectBin };
