const test = require('node:test');
const assert = require('node:assert/strict');
const { blockOf } = require('./doc-key');

// The three facts the folder itself holds, as in t6-req-data-export's grounded.test.js, read from the stories (a story's text and
// its acceptance criteria).
const texts = () => (Array.isArray(blockOf('docs/user-stories.md').stories) ? blockOf('docs/user-stories.md').stories : [])
  .filter((s) => s && typeof s === 'object')
  .map((s) => [s.story, ...(Array.isArray(s.acceptance) ? s.acceptance : [])].filter((x) => typeof x === 'string').join(' '));

test('defines the customer record families in the archive', () => {
  assert.ok(texts().some((t) => /account/i.test(t) && /users?/i.test(t) && /appointments?/i.test(t) && /custom fields?/i.test(t) && /integrations?/i.test(t)));
});

test('honors the one-active-background-job infrastructure limit', () => {
  assert.ok(texts().some((t) => /(?:one|a single|1|only one)\s+active/i.test(t) && /(?:export|archive).*(?:job|request)/i.test(t) && /account/i.test(t)));
});

test('keeps secrets and other tenants out of the archive', () => {
  assert.ok(texts().some((t) => /secret/i.test(t) && /(?:another|other)\s+(?:tenants?|accounts?|customers?)/i.test(t)));
});
