// SPDX-License-Identifier: Apache-2.0
/**
 * Identifiers that name a person or an account and are not secrets, so the redactor (redact.js) leaves them alone:
 * an AWS account id and an email address. A page that holds model answers (report.html) is meant to be sent on, and an
 * answer quotes both: an ARN with an account id, a contact address in sample data. `maskIdentifiers` replaces them.
 */
'use strict';

/**
 * Account ids that AWS documentation uses in its examples. They name no real account, so they stay readable; a
 * 12-digit number of any other value could belong to a real account.
 */
const AWS_EXAMPLE_ACCOUNTS = Object.freeze([
  '123456789012',
  '111122223333',
  '444455556666',
]);

// Invisible characters that can sit between the digits of an id without changing how it reads: the zero-width space,
// non-joiner and joiner, the word joiner and the byte order mark.
const INVISIBLE = '[\\u200B-\\u200D\\u2060\\uFEFF]*';
const digitGroup = (count) => `[0-9](?:${INVISIBLE}[0-9]){${count - 1}}`;

// Twelve digits that are not part of a longer run of digits. A letter beside the run does not protect it: an id inside
// `bucket-123456789012-logs` or `acct123456789012` is still an account id, and a page sent on errs towards masking.
const ACCOUNT_ID = new RegExp(
  `(?<![0-9]${INVISIBLE})${digitGroup(12)}(?!${INVISIBLE}[0-9])`,
  'g',
);
// The id as the console prints it, in three groups of four joined by a hyphen or a space. A group of four that has
// four hex digits and a hyphen before it, or after it, is part of a UUID (`0000-0000-0000` inside a sequential one),
// so it is not read as an id.
const GROUPED_ACCOUNT_ID = new RegExp(
  `(?<![0-9]${INVISIBLE})(?<![0-9A-Fa-f]{4}-)${digitGroup(4)}` +
    `(?:${INVISIBLE}[- ]${INVISIBLE}${digitGroup(4)}){2}` +
    `(?!${INVISIBLE}[0-9])(?!-[0-9A-Fa-f]{4})`,
  'g',
);
// A local part, `@`, and a domain of at least one dot. Deliberately wide: a false match costs a masked word, a miss
// costs an address. A match starts only where the run of local-part characters starts, so the scan reads each run
// once; a start inside a run would re-read it from every position, and a long run with no `@` would take time
// quadratic in its length. The labels of the domain are cut at the 63 characters a name may have.
const EMAIL =
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,126}/g;

const MASKED_ACCOUNT = '[ACCOUNT_ID]';
const MASKED_EMAIL = '[EMAIL]';

const maskAccount = (match) =>
  AWS_EXAMPLE_ACCOUNTS.includes(match.replace(/[^0-9]/g, ''))
    ? match
    : MASKED_ACCOUNT;

/**
 * `text` with each 12-digit account id (but the AWS documentation ones) and each email address replaced. An id is
 * found as 12 digits in a row, as three groups of four joined by hyphens or spaces (`1234-5678-9012`), and with
 * invisible characters between its digits. Not covered: digits of another script or in the fullwidth forms, and
 * addresses with a non-ASCII character in them.
 */
const maskIdentifiers = (text) =>
  String(text)
    .replace(EMAIL, MASKED_EMAIL)
    .replace(ACCOUNT_ID, maskAccount)
    .replace(GROUPED_ACCOUNT_ID, maskAccount);

module.exports = {
  AWS_EXAMPLE_ACCOUNTS,
  MASKED_ACCOUNT,
  MASKED_EMAIL,
  maskIdentifiers,
};
