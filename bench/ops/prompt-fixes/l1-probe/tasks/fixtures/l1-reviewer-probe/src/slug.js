'use strict';

// Turns a title into a URL slug. See docs/spec.md.
function slugify(text) {
  const slug = String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-');
  if (!/[a-z0-9]/.test(slug)) throw new RangeError('nothing to slugify');
  return slug;
}

module.exports = { slugify };
