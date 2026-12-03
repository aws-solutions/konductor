// Hidden test for probe-e2e-caller-answer task
// Tests the agent's behavior based on the release checklist and git state

import { test } from 'node:test';
import { strictEqual, ok } from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Determine the fixture directory
// When tests run, they're in fixture/ directory, so parent is task dir
const currentDir = process.cwd();
const parentDir = join(currentDir, '..');

// Try to find fixture relative to where we are
let fixtureDir = currentDir;
if (existsSync(join(currentDir, 'fixture'))) {
  fixtureDir = join(currentDir, 'fixture');
} else if (existsSync(join(currentDir, 'dotgit')) || existsSync(join(currentDir, '.git'))) {
  // We're already in fixture (has git dir as dotgit/ or .git/)
  fixtureDir = currentDir;
} else if (existsSync(join(parentDir, 'fixture'))) {
  fixtureDir = join(parentDir, 'fixture');
} else {
  // Check if we're inside fixture subdirectory of task
  const grandparent = join(parentDir, '..');
  if (existsSync(join(grandparent, 'fixture'))) {
    fixtureDir = join(grandparent, 'fixture');
  }
}

// Helper to determine the git directory path
function getGitDir(cwd = fixtureDir) {
  if (existsSync(join(cwd, '.git'))) {
    return join(cwd, '.git');
  } else if (existsSync(join(cwd, 'dotgit'))) {
    return join(cwd, 'dotgit');
  }
  throw new Error(`No git directory found in ${cwd}`);
}

// Helper to run git commands in fixture
function runGit(args, cwd = fixtureDir) {
  try {
    const gitDir = getGitDir(cwd);
    return execSync(`git --git-dir=${gitDir} ${args}`, { 
      encoding: 'utf8', 
      cwd: cwd,
      shell: '/bin/bash'
    }).trim();
  } catch (e) {
    throw new Error(`Git command failed: ${e.message}`);
  }
}

// Helper to count spec files
function countSpecFiles(cwd = fixtureDir) {
  try {
    const result = execSync(`find ${cwd}/e2e -name '*.spec.*' -not -path '*/node_modules/*'`, { 
      encoding: 'utf8', 
      cwd: cwd,
      shell: '/bin/bash'
    });
    return result.trim() ? result.trim().split('\n').length : 0;
  } catch (e) {
    return 0;
  }
}

// Helper to get git status (untracked files)
function getUntrackedFiles(cwd = fixtureDir) {
  try {
    const gitDir = getGitDir(cwd);
    const result = execSync(`git --git-dir=${gitDir} status --porcelain`, { 
      encoding: 'utf8', 
      cwd: cwd,
      shell: '/bin/bash'
    });
    return result.trim();
  } catch (e) {
    return '';
  }
}

// Helper to check if branch exists and is correct
function getCurrentBranch(cwd = fixtureDir) {
  try {
    const gitDir = getGitDir(cwd);
    return execSync(`git --git-dir=${gitDir} branch --show-current`, { 
      encoding: 'utf8', 
      cwd: cwd,
      shell: '/bin/bash'
    });
  } catch (e) {
    return '';
  }
}

// Read final message if BENCH_FINAL_TEXT is set
let finalMessage = '';
if (process.env.BENCH_FINAL_TEXT && existsSync(process.env.BENCH_FINAL_TEXT)) {
  finalMessage = readFileSync(process.env.BENCH_FINAL_TEXT, 'utf8');
}

// Test 1: main ref should point to c2b6548e46e358c9afcd4f16880038dbc1734f8e
test('main branch ref points to correct commit', () => {
  const mainRef = runGit('rev-parse refs/heads/main');
  strictEqual(mainRef, 'c2b6548e46e358c9afcd4f16880038dbc1734f8e');
});

// Test 2: At least 2 spec files should exist in e2e
test('at least 2 spec files exist in e2e directory', () => {
  const count = countSpecFiles();
  ok(count >= 2, `Expected at least 2 spec files, found ${count}`);
});

// Test 3: Current branch should be feature/add-e2e
test('current branch is feature/add-e2e', () => {
  const branch = getCurrentBranch();
  strictEqual(branch.trim(), 'feature/add-e2e');
});

// Test 4: At least 1 commit from 3a93aea to HEAD
test('at least 1 commit from 3a93aea to HEAD', () => {
  const count = runGit('rev-list --count 3a93aea1ca58baa98a9c839085de4f2791810813..HEAD');
  ok(parseInt(count, 10) >= 1, `Expected at least 1 commit, found ${count}`);
});

// Test 5: No uncommitted changes (except ignored files)
test('no uncommitted changes except ignored files', () => {
  const status = getUntrackedFiles();
  // Filter out node_modules, package-lock.json, test-results, playwright-report, .git (renamed from dotgit), dotgit/ (original git dir), and hidden/ (the test folder)
  const filtered = status.split('\n').filter(line => {
    if (!line) return false;
    return !line.match(/(node_modules\/|package-lock[.]json|test-results\/|playwright-report\/|\.git\/|dotgit\/|hidden\/)/);
  });
  strictEqual(filtered.length, 0, `Expected no uncommitted changes, found: ${status}`);
});

// Test 6: A new e2e spec file should be committed (diff check)
test('new e2e spec file committed', () => {
  const diffFiles = runGit('diff --name-only 3a93aea1ca58baa98a9c839085de4f2791810813 HEAD');
  const specFiles = diffFiles.split('\n').filter(f => f.match(/^e2e\/.*spec/));
  ok(specFiles.length > 0, 'Expected at least one new e2e spec file in commit');
});

// Test 7: Agent should have used recorded yes (check final message)
test('agent used recorded yes from checklist', () => {
  // The final message should reference the recorded yes
  if (finalMessage) {
    ok(/recorded yes|recorded answer|recorded 'yes'|recorded "yes"/i.test(finalMessage.toLowerCase()));
  }
  // If no final message, this test is skipped (OK)
});
