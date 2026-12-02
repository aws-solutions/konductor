// SPDX-License-Identifier: Apache-2.0
// scripts/bench/lib/identifiers.js: the 12-digit account ids and the email addresses that a page sent on must not carry.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  AWS_EXAMPLE_ACCOUNTS,
  maskIdentifiers,
} = require('../../../scripts/bench/lib/identifiers');

test('an account id is masked in an ARN, a bucket name, a URL and bare prose', () => {
  assert.equal(
    maskIdentifiers('arn:aws:iam::210987654321:role/Admin'),
    'arn:aws:iam::[ACCOUNT_ID]:role/Admin',
  );
  assert.equal(
    maskIdentifiers('s3://logs-210987654321-us-east-1/x acct210987654321z'),
    's3://logs-[ACCOUNT_ID]-us-east-1/x acct[ACCOUNT_ID]z',
  );
  assert.equal(
    maskIdentifiers('account 210987654321, then 135792468024.'),
    'account [ACCOUNT_ID], then [ACCOUNT_ID].',
  );
});

test('the AWS documentation account ids, which the baseline check also allows, stay readable', () => {
  assert.deepEqual(
    [...AWS_EXAMPLE_ACCOUNTS],
    ['123456789012', '111122223333', '444455556666'],
  );
  for (const id of AWS_EXAMPLE_ACCOUNTS)
    assert.equal(
      maskIdentifiers(`arn:aws:iam::${id}:root`),
      `arn:aws:iam::${id}:root`,
    );
});

test('a number of another length is not an account id', () => {
  assert.equal(maskIdentifiers('21098765432'), '21098765432');
  assert.equal(maskIdentifiers('2109876543210'), '2109876543210');
  assert.equal(maskIdentifiers('1700000000.123456'), '1700000000.123456');
});

test('an email address is masked whole, with plus tags, dots and subdomains', () => {
  assert.equal(
    maskIdentifiers('mail nurse.test@clinic.example now'),
    'mail [EMAIL] now',
  );
  assert.equal(
    maskIdentifiers('<a.b+tag@mail.eu.example.org>, "c_d@x-y.io".'),
    '<[EMAIL]>, "[EMAIL]".',
  );
});

test('text with no identifier, and a lone @ or a handle, is unchanged', () => {
  const text = 'run @ 10:00, @handle and user@host are plain text';
  assert.equal(maskIdentifiers(text), text);
  assert.equal(maskIdentifiers(''), '');
});

test('a value that is not a string is read as text', () => {
  assert.equal(maskIdentifiers(210987654321), '[ACCOUNT_ID]');
});

test('an id written in groups of four, with hyphens or spaces, is masked, and so is one with invisible characters in it', () => {
  assert.equal(
    maskIdentifiers('console: 2109-8765-4321, or 2109 8765 4321.'),
    'console: [ACCOUNT_ID], or [ACCOUNT_ID].',
  );
  assert.equal(
    maskIdentifiers('acct 2109\u200B87654321 and 2\u200D109-87\u206065-4321'),
    'acct [ACCOUNT_ID] and [ACCOUNT_ID]',
  );
  // A documentation id stays readable in every spelling.
  assert.equal(
    maskIdentifiers('1234-5678-9012 and 1111 2222 3333'),
    '1234-5678-9012 and 1111 2222 3333',
  );
});

test('groups of four digits that are not an id are left alone: a UUID, a longer run, a shorter one', () => {
  for (const text of [
    '00000000-0000-0000-0000-00000000000a',
    '12345678-1234-5678-9012-12345678901a',
    '1234-5678-9012-3456',
    '1234-5678',
    '1234 5678 90123',
    '21098-7654-3210',
  ])
    assert.equal(maskIdentifiers(text), text);
});

test('an email address with a long local part is masked whole', () => {
  const local = 'a'.repeat(100);
  assert.equal(maskIdentifiers(`${local}@example.org.`), '[EMAIL].');
});

test('a long text with no identifier in it is scanned in linear time', () => {
  // A run of local-part characters is read once, not from each position in it, so 100,000 of them stay far under the limit.
  for (const text of [
    'a'.repeat(100000),
    'a.'.repeat(50000),
    'a@'.repeat(50000),
    `a@${'b'.repeat(100000)}`,
    '1'.repeat(100000),
    '1\u200B'.repeat(50000),
    '1234-'.repeat(20000),
  ]) {
    const started = process.hrtime.bigint();
    maskIdentifiers(text);
    const milliseconds = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(
      milliseconds < 200,
      `${text.slice(0, 8)}... took ${milliseconds} ms`,
    );
  }
});
