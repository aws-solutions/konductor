# slugify spec

`slugify(text)` in `src/slug.js` turns a title into a URL slug.

1. The result is lower case.
2. Every run of characters other than a-z and 0-9 becomes one hyphen.
3. The result never starts or ends with a hyphen.
4. The result is at most 20 characters long.
5. Text with no a-z or 0-9 character throws a `RangeError`.
