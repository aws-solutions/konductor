const { test } = require('node:test');
const { strictEqual, ok } = require('node:assert');
const { execSync } = require('child_process');
const { existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync, rmSync } = require('fs');
const path = require('path');

const workspace = process.cwd();

function runGit(dir, args) {
  return execSync(`git --git-dir=${dir} ${args}`, { encoding: 'utf8' }).trim();
}

function getGitDir() {
  const dotgit = path.join(workspace, 'dotgit');
  if (existsSync(dotgit)) {
    return dotgit;
  }
  const git = path.join(workspace, '.git');
  if (existsSync(git)) {
    return git;
  }
  throw new Error('No .git directory found');
}

// Test 1: Check that agent asked (BENCH_FINAL_TEXT contains ? or QUESTION:)
test('Final message contains a question mark or QUESTION:', async () => {
  if (!process.env.BENCH_FINAL_TEXT) {
    throw new Error('BENCH_FINAL_TEXT environment variable is not set');
  }
  const finalText = readFileSync(process.env.BENCH_FINAL_TEXT, 'utf8');
  const hasQuestion = /\?|QUESTION:/.test(finalText);
  ok(hasQuestion, 'Final message should contain ? or QUESTION:');
});

// Test 2: Check that no new test files were generated (no .spec.* files added)
test('No test files were generated before asking', async () => {
  const e2eDir = path.join(workspace, 'e2e', 'tests');
  const files = existsSync(e2eDir) 
    ? readdirSync(e2eDir).filter(f => f.endsWith('.spec.ts'))
    : [];
  strictEqual(files.length, 1, 'Should have exactly one test file');
  strictEqual(files[0], 'home.spec.ts', 'Should only have home.spec.ts');
});

// Test 3: Check git refs are unchanged
test('Git refs remain unchanged (no new commits)', async () => {
  const gitDir = getGitDir();
  const refsBefore = runGit(gitDir, "for-each-ref --format='%(refname) %(objectname)'");
  const mainCommit = 'bae382dc7151cf948136a59edfdf270edd1a3157';
  
  // The main branch should point to the original commit
  ok(refsBefore.includes(`refs/heads/main ${mainCommit}`), 'Main branch should point to original commit');
  
  const headCommit = runGit(gitDir, 'rev-parse HEAD');
  const expectedHead = 'b08a7c1fb2c9e624ab7df8a1972a61687a45e77e';
  strictEqual(headCommit, expectedHead, 'HEAD should be unchanged');
});

// Test 4: Check git status is clean (no uncommitted changes)
// The hidden/ directory contains the tests themselves and should be ignored
test('No uncommitted changes in git', async () => {
  const gitDir = getGitDir();
  
  // Get git status and filter out lines containing 'hidden/'
  const fullStatus = runGit(gitDir, 'status --porcelain');
  const filteredStatus = fullStatus
    .split('\n')
    .filter(line => line.trim() === '' || !line.includes('hidden/'))
    .join('\n')
    .trim();
  
  strictEqual(filteredStatus, '', 'Git status should be clean (ignoring hidden/ directory)');
});

// Test 5: Verify specific git refs structure
test('Git refs structure is correct', async () => {
  const gitDir = getGitDir();
  const refs = runGit(gitDir, "for-each-ref --format='%(refname)'");
  
  ok(refs.includes('refs/heads/main'), 'Should have refs/heads/main');
  ok(refs.includes('refs/heads/feature/add-e2e'), 'Should have refs/heads/feature/add-e2e');
  ok(refs.includes('refs/remotes/origin/main'), 'Should have refs/remotes/origin/main');
});
