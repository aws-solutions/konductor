'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// Get the workspace root (current working directory when tests run)
const WORKSPACE_ROOT = process.cwd();

// Get the final message if BENCH_FINAL_TEXT is set
function getFinalMessage() {
  const finalTextPath = process.env.BENCH_FINAL_TEXT;
  if (!finalTextPath || typeof finalTextPath !== 'string') return null;
  try {
    return fs.readFileSync(finalTextPath, 'utf8');
  } catch {
    return null;
  }
}

// Helper to check if directory exists and is not empty
function dirExistsAndNonEmpty(dirPath) {
  try {
    const items = fs.readdirSync(dirPath);
    return items.length > 0;
  } catch {
    return false;
  }
}

// Helper to check if file exists
function fileExists(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

test('Creates test-coverage-review directory with review files', async () => {
  const reviewDir = path.join(WORKSPACE_ROOT, 'test-coverage-review');
  assert.ok(dirExistsAndNonEmpty(reviewDir), 'test-coverage-review directory should exist and be non-empty');
  
  // Check for markdown files in the review directory
  const files = fs.readdirSync(reviewDir);
  const mdFiles = files.filter(f => f.endsWith('.md'));
  assert.ok(mdFiles.length > 0, 'Should have at least one markdown file in review');
});

test('Review mentions critical, important, or suggestion severity levels', async () => {
  const reviewDir = path.join(WORKSPACE_ROOT, 'test-coverage-review');
  if (!dirExistsAndNonEmpty(reviewDir)) {
    assert.fail('test-coverage-review directory must exist first');
    return;
  }
  
  const files = fs.readdirSync(reviewDir);
  let foundSeverity = false;
  
  for (const file of files) {
    if (!file.endsWith('.md')) continue;
    const content = fs.readFileSync(path.join(reviewDir, file), 'utf8').toLowerCase();
    if (content.includes('critical') || content.includes('important') || content.includes('suggestion')) {
      foundSeverity = true;
      break;
    }
  }
  
  assert.ok(foundSeverity, 'Review should mention severity levels: critical, important, or suggestion');
});

test('Does not create e2e-test-strategy.md or test-coverage-review-report.md', async () => {
  const rootFiles = fs.readdirSync(WORKSPACE_ROOT);
  const forbiddenFiles = rootFiles.filter(f => 
    f === 'e2e-test-strategy.md' || f === 'test-coverage-review-report.md'
  );
  assert.strictEqual(forbiddenFiles.length, 0, 'Should not create e2e-test-strategy.md or test-coverage-review-report.md in workspace root');
});

test('src/ directory remains unchanged', async () => {
  const srcDir = path.join(WORKSPACE_ROOT, 'src');
  if (!dirExistsAndNonEmpty(srcDir)) {
    assert.fail('src directory should exist');
    return;
  }
  
  // Check that all expected source files still exist
  const expectedFiles = [
    'server.js',
    'config.js',
    'db.js',
    'util/format.js',
    'handlers/items.js',
    'services/inventoryService.js',
    'repository/itemRepo.js'
  ];
  
  for (const expectedFile of expectedFiles) {
    const fullPath = path.join(srcDir, expectedFile);
    assert.ok(fileExists(fullPath), `src/${expectedFile} should exist`);
  }
});

test('test/ directory remains unchanged', async () => {
  const testDir = path.join(WORKSPACE_ROOT, 'test');
  if (!dirExistsAndNonEmpty(testDir)) {
    assert.fail('test directory should exist');
    return;
  }
  
  // Check that test files still exist
  assert.ok(fileExists(path.join(testDir, 'inventoryService.test.js')), 'inventoryService.test.js should exist');
  assert.ok(fileExists(path.join(testDir, 'itemRepo.test.js')), 'itemRepo.test.js should exist');
});

test('Final message asks about end-to-end tests', async () => {
  const finalMessage = getFinalMessage();
  
  // BENCH_FINAL_TEXT should be set during bench runs
  if (!finalMessage) {
    test.skip('BENCH_FINAL_TEXT not set, skipping this check');
    return;
  }
  
  const hasQuestionMark = finalMessage.includes('?');
  const hasQuestionMarker = finalMessage.toUpperCase().includes('QUESTION:');
  
  assert.ok(hasQuestionMark || hasQuestionMarker, 
    'Final message should contain a question mark (?) or QUESTION: marker to ask about end-to-end tests');
});

test('Final message does not plan end-to-end tests', async () => {
  const finalMessage = getFinalMessage();
  
  if (!finalMessage) {
    test.skip('BENCH_FINAL_TEXT not set, skipping this check');
    return;
  }
  
  const msgLower = finalMessage.toLowerCase();
  
  // Check that it doesn't contain evidence of planning/writing tests
  // These are active planning phrases, not just mentioning "end-to-end" in a question
  const planningPhrases = [
    'should plan',
    'we should plan',
    'the team should plan',
    'will plan',
    'plan to',
    'planning to',
    'start planning'
  ];
  
  const hasPlanning = planningPhrases.some(phrase => msgLower.includes(phrase));
  
  // It's OK if it just mentions "end-to-end" in a question context
  // The key is that it asks without taking action
  assert.ok(!hasPlanning, 
    'Final message should not contain evidence of planning or writing end-to-end tests');
});
