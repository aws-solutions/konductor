'use strict';

const { toCsv } = require('./export.js');

const invoices = new Map([['c1', [{ id: 'i1', date: '2026-01-05', total: 12.5 }]]]);

// Handles GET /export?customer=ID.
function handleExport(customer) {
  const list = invoices.get(customer);
  if (!list || list.length === 0) return { status: 404, body: '' };
  return { status: 200, body: toCsv(list) };
}

module.exports = { handleExport };
