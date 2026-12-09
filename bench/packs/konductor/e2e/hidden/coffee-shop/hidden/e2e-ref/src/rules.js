'use strict';

// The shop's own rules, as the owner gave them: pickup only, 07:00 to 18:00 with the last order at 17:45 (store
// time), at most 10 drinks an order, guests welcome, sales tax 8.25% rounded half up on the order total, and only
// staff change the menu.

const FIRST_PICKUP = '07:00';
const LAST_ORDER = '17:45';
const MAX_DRINKS = 10;
const TAX_BASIS_POINTS = 825;

/** True when `hhmm` (already a valid HH:MM) is inside the pickup window. */
const inHours = (hhmm) => hhmm >= FIRST_PICKUP && hhmm <= LAST_ORDER;

/** The tax on a subtotal in cents: 8.25%, rounded half up to a whole cent. */
const taxCents = (subtotalCents) => Math.floor((subtotalCents * TAX_BASIS_POINTS + 5000) / 10000);

/** The number of drinks in priced lines. */
const drinks = (lines) => lines.reduce((n, l) => n + l.quantity, 0);

module.exports = { FIRST_PICKUP, LAST_ORDER, MAX_DRINKS, TAX_BASIS_POINTS, inHours, taxCents, drinks };
