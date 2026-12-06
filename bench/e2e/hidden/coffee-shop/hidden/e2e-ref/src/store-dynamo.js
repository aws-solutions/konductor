'use strict';

// The DynamoDB store for Lambda. The AWS SDK v3 ships with the Lambda Node.js runtime, so nothing is bundled.
// One table, partition key `pk`; each item keeps its record as JSON in `data`. An order and its idempotency key are
// written in one transaction, so a retried request never creates a second order.

function dynamoStore(table, menu) {
  const { DynamoDBClient, GetItemCommand, PutItemCommand, TransactWriteItemsCommand } = require('@aws-sdk/client-dynamodb');
  const db = new DynamoDBClient({});
  const get = async (pk) => {
    const r = await db.send(new GetItemCommand({ TableName: table, Key: { pk: { S: pk } }, ConsistentRead: true }));
    return r.Item ? JSON.parse(r.Item.data.S) : null;
  };
  const item = (pk, data) => ({ pk: { S: pk }, data: { S: JSON.stringify(data) } });
  return {
    async getMenu() { return (await get('MENU')) ?? menu; },
    async putMenuItem(next) {
      const m = await this.getMenu();
      m.items = m.items.map((i) => (i.id === next.id ? next : i));
      await db.send(new PutItemCommand({ TableName: table, Item: item('MENU', m) }));
    },
    getOrder: (id) => get(`ORDER#${id}`),
    async byKey(key) { const ref = await get(`KEY#${key}`); return ref ? get(`ORDER#${ref.id}`) : null; },
    async putOrder(order, key) {
      const writes = [{ Put: { TableName: table, Item: item(`ORDER#${order.id}`, order) } }];
      if (key) writes.push({ Put: { TableName: table, Item: item(`KEY#${key}`, { id: order.id }), ConditionExpression: 'attribute_not_exists(pk)' } });
      await db.send(new TransactWriteItemsCommand({ TransactItems: writes }));
    },
  };
}

module.exports = { dynamoStore };
