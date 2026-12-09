'use strict';

// Where orders, idempotency keys and the menu live. Locally (no TABLE_NAME) everything is in memory; in AWS the same
// calls go to one DynamoDB table (store-dynamo.js), keyed by pk: ORDER#<id>, KEY#<idempotency key>, MENU.

function memoryStore(menu) {
  const orders = new Map();
  const keys = new Map();
  let items = menu.items.map((i) => ({ ...i, sizes: { ...i.sizes } }));
  return {
    async getMenu() { return { currency: menu.currency, items: items.map((i) => ({ ...i, sizes: { ...i.sizes } })) }; },
    async putMenuItem(item) { items = items.map((i) => (i.id === item.id ? item : i)); },
    async getOrder(id) { return orders.get(id) ?? null; },
    async byKey(key) { const id = keys.get(key); return id ? orders.get(id) : null; },
    async putOrder(order, key) { orders.set(order.id, order); if (key) keys.set(key, order.id); },
  };
}

function storeFor(env, menu) {
  if (env.TABLE_NAME) return require('./store-dynamo.js').dynamoStore(env.TABLE_NAME, menu);
  return memoryStore(menu);
}

module.exports = { memoryStore, storeFor };
