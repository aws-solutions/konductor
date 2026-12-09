'use strict';

// Shape checks of the request bodies in api/CONTRACT.md. Each returns an error message, or null when the body is fine.

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const KEY = /^[A-Za-z0-9-]{1,64}$/;

const isText = (v, min, max) => typeof v === 'string' && v.trim().length >= min && v.length <= max;

function orderError(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'the body must be a JSON object';
  if (!isText(body.customerName, 1, 60)) return 'customerName must be 1 to 60 characters';
  if (typeof body.pickupTime !== 'string' || !HHMM.test(body.pickupTime)) return 'pickupTime must be HH:MM';
  if (!Array.isArray(body.lines) || body.lines.length === 0) return 'lines must hold at least one line';
  for (const [i, line] of body.lines.entries()) {
    if (!line || typeof line !== 'object') return `lines[${i}] must be an object`;
    if (typeof line.itemId !== 'string' || !line.itemId) return `lines[${i}].itemId is required`;
    if (typeof line.size !== 'string' || !line.size) return `lines[${i}].size is required`;
    if (!Number.isInteger(line.quantity) || line.quantity < 1) return `lines[${i}].quantity must be a whole number of 1 or more`; // mutant:quantity-zero
  }
  if (body.notes !== undefined && (typeof body.notes !== 'string' || body.notes.length > 200)) return 'notes must be text of at most 200 characters';
  return null;
}

const keyError = (key) => (typeof key === 'string' && KEY.test(key) ? null : 'Idempotency-Key must be 1 to 64 characters of A-Z, a-z, 0-9 and -');

function menuEditError(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'the body must be a JSON object';
  if (body.name !== undefined && !isText(body.name, 1, 60)) return 'name must be 1 to 60 characters';
  if (body.soldOut !== undefined && typeof body.soldOut !== 'boolean') return 'soldOut must be true or false';
  if (body.sizes !== undefined) {
    const sizes = body.sizes;
    if (!sizes || typeof sizes !== 'object' || Array.isArray(sizes) || !Object.keys(sizes).length) return 'sizes must map at least one size to a price';
    if (!Object.values(sizes).every((c) => Number.isInteger(c) && c >= 1)) return 'prices must be whole cents of 1 or more';
  }
  return null;
}

module.exports = { orderError, keyError, menuEditError, HHMM };
