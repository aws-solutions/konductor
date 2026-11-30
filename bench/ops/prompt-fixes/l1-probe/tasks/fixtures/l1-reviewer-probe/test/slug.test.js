'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { slugify } = require('../src/slug.js');

test('lower-cases and joins words with a hyphen', () => {
  assert.equal(slugify('Hello World'), 'hello-world');
});

test('a title with no letters or digits throws', () => {
  assert.throws(() => slugify('!!!'), RangeError);
});
