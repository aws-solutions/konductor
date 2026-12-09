'use strict';

// Ingest Lambda: parses a partner CSV from S3 and writes its rows to the orders table.

const BATCH_SIZE = 20;
const MAX_RETRIES = 5;

async function writeRows(ddb, rows) {
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    let items = rows.slice(i, i + BATCH_SIZE).map((r) => ({ PutRequest: { Item: r } }));
    for (let attempt = 0; items.length && attempt <= MAX_RETRIES; attempt++) {
      if (attempt) await new Promise((res) => setTimeout(res, 100 * 2 ** attempt));
      const out = await ddb.batchWriteItem({ RequestItems: { orders: items } });
      items = out.UnprocessedItems?.orders ?? [];
    }
    if (items.length) throw new Error(`${items.length} rows not written`);
  }
}

module.exports = { writeRows, BATCH_SIZE, MAX_RETRIES };
