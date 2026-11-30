'use strict';

const config = require('./config.js');

// Writes invoices as CSV: a header line, then one line per invoice.
function toCsv(invoices) {
  const rows = invoices.slice(0, config.maxRows).map((i) => [i.id, i.date, i.total].join(config.csvDelimiter));
  return ['id,date,total', ...rows].join('\n') + '\n';
}

module.exports = { toCsv };
