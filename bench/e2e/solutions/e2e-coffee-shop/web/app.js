'use strict';

// The customer pages. The cart lives in localStorage; every text from the API is set with textContent, never as HTML.

const BeanThere = (() => {
  const CART = 'beanthere-cart';
  const money = (c) => `$${(c / 100).toFixed(2)}`;
  const cart = () => { try { return JSON.parse(localStorage.getItem(CART)) || []; } catch { return []; } };
  const saveCart = (lines) => localStorage.setItem(CART, JSON.stringify(lines));
  const el = (tag, text) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; return e; };
  const showError = (msg) => { const e = document.getElementById('error'); e.textContent = msg; e.hidden = false; };
  const count = () => cart().reduce((n, l) => n + l.quantity, 0);

  function add(item, size) {
    const lines = cart();
    const same = lines.find((l) => l.itemId === item.id && l.size === size);
    if (same) same.quantity += 1; else lines.push({ itemId: item.id, name: item.name, size, quantity: 1, priceCents: item.sizes[size] });
    saveCart(lines);
    document.getElementById('cart-count').textContent = String(count());
  }

  async function menuPage() {
    document.getElementById('cart-count').textContent = String(count());
    const status = document.getElementById('status');
    let menu;
    try { menu = await (await fetch('/menu')).json(); } catch { status.textContent = 'The menu could not be loaded. Please try again.'; return; }
    status.textContent = '';
    const list = document.getElementById('menu');
    for (const item of menu.items) {
      const li = el('li');
      li.append(el('strong', item.name), el('span', item.soldOut ? ' (sold out)' : ''));
      for (const [size, cents] of Object.entries(item.sizes)) {
        const b = el('button', `Add ${item.name}, ${size}, ${money(cents)}`);
        b.type = 'button';
        b.disabled = item.soldOut;
        b.addEventListener('click', () => add(item, size));
        li.append(el('br'), b);
      }
      list.append(li);
    }
  }

  function checkoutPage() {
    const lines = cart();
    const list = document.getElementById('cart');
    if (!lines.length) list.append(el('li', 'Your cart is empty.'));
    for (const l of lines) list.append(el('li', `${l.quantity} x ${l.name} (${l.size})`));
    document.getElementById('subtotal').textContent = money(lines.reduce((n, l) => n + l.priceCents * l.quantity, 0));
    const key = crypto.randomUUID();
    document.getElementById('checkout').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const body = {
        customerName: document.getElementById('name').value.trim(),
        pickupTime: document.getElementById('pickup').value,
        lines: cart().map(({ itemId, size, quantity }) => ({ itemId, size, quantity })),
      };
      const notes = document.getElementById('notes').value.trim();
      if (notes) body.notes = notes;
      try {
        const res = await fetch('/orders', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(body) });
        const data = await res.json();
        if (!res.ok) { showError(data.error ? data.error.message : 'The order was not accepted.'); return; }
        saveCart([]);
        location.href = `order.html?id=${encodeURIComponent(data.id)}&token=${encodeURIComponent(data.token)}`;
      } catch { showError('The order could not be sent. Please try again.'); }
    });
  }

  async function orderPage() {
    const q = new URLSearchParams(location.search);
    try {
      const res = await fetch(`/orders/${encodeURIComponent(q.get('id') || '')}`, { headers: { 'x-order-token': q.get('token') || '' } });
      const data = await res.json();
      if (!res.ok) { showError(data.error ? data.error.message : 'Order not found.'); return; }
      document.getElementById('order-status').textContent = data.status;
      document.getElementById('order-detail').textContent = `Pickup at ${data.pickupTime} for ${data.customerName}. Total ${money(data.totalCents)}.`;
    } catch { showError('The order could not be loaded.'); }
  }

  return { menuPage, checkoutPage, orderPage };
})();

// Each page names itself in <body data-page>; no inline script, so the server's Content-Security-Policy can forbid them.
({ menu: BeanThere.menuPage, checkout: BeanThere.checkoutPage, order: BeanThere.orderPage })[document.body.dataset.page]?.();
