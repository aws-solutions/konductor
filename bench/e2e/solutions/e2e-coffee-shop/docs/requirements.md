# Requirements: Bean There online ordering

Customers order drinks ahead and collect them at one of our three cafes. Staff see the orders, move them along, and
keep the menu right. The owner answered our questions on pickup, hours, order size, accounts, tax and who edits the
menu; those answers are requirements below, not guesses.

## User stories

- US-1: As a customer, I want to see the menu with prices and sizes, so that I know what I can order.
- US-2: As a customer, I want to add drinks to a cart, so that I can order several at once.
- US-3: As a guest, I want to order without creating an account, so that ordering is quick.
- US-4: As a customer, I want to choose a pickup time, so that my drink is ready when I arrive.
- US-5: As a customer, I want to see my order's total with tax before I pay, so that there are no surprises.
- US-6: As a customer, I want to check my order's status, so that I know when to collect it.
- US-7: As a customer, I want a retried order not to be charged twice, so that a bad connection costs me nothing.
- US-8: As a staff member, I want to move an order from received to ready, so that customers know when to come.
- US-9: As a staff member, I want to change prices and mark drinks sold out, so that the menu stays true.
- US-10: As a manager, I want an alarm when ordering fails, so that we fix it before the morning rush.

## Notes

Each story's acceptance criteria are in the block below. The API itself is fixed by `api/CONTRACT.md`.

```json
{
  "stories": [
    { "id": "US-1", "story": "As a customer, I want to see the menu with prices and sizes, so that I know what I can order.", "acceptance": ["GET /menu lists every item with each size's price in cents", "sold-out items are shown and cannot be added"] },
    { "id": "US-2", "story": "As a customer, I want to add drinks to a cart, so that I can order several at once.", "acceptance": ["each item has an Add button per size", "the cart count rises with each add"] },
    { "id": "US-3", "story": "As a guest, I want to order without creating an account, so that ordering is quick.", "acceptance": ["POST /orders needs no login", "the order can be read back only with its token"] },
    { "id": "US-4", "story": "As a customer, I want to choose a pickup time, so that my drink is ready when I arrive.", "acceptance": ["pickup times from 07:00 to 17:45 are accepted", "other times get 422 not_accepted with a message"] },
    { "id": "US-5", "story": "As a customer, I want to see my order's total with tax before I pay, so that there are no surprises.", "acceptance": ["tax is 8.25% of the subtotal, rounded half up", "totalCents equals subtotalCents plus taxCents"] },
    { "id": "US-6", "story": "As a customer, I want to check my order's status, so that I know when to collect it.", "acceptance": ["order.html shows the status for the id and token", "a wrong token shows not found"] },
    { "id": "US-7", "story": "As a customer, I want a retried order not to be charged twice, so that a bad connection costs me nothing.", "acceptance": ["the same Idempotency-Key and body return the same order", "the same key with another body is 409"] },
    { "id": "US-8", "story": "As a staff member, I want to move an order from received to ready, so that customers know when to come.", "acceptance": ["staff move received to preparing to ready to collected", "moves not listed are 409"] },
    { "id": "US-9", "story": "As a staff member, I want to change prices and mark drinks sold out, so that the menu stays true.", "acceptance": ["PUT /menu/items/{id} needs the staff token", "new orders use the new price"] },
    { "id": "US-10", "story": "As a manager, I want an alarm when ordering fails, so that we fix it before the morning rush.", "acceptance": ["an alarm fires on API 5xx errors", "the runbook names it"] }
  ],
  "requirements": [
    { "id": "R-1", "text": "Orders are pickup only; we do not offer delivery." },
    { "id": "R-2", "text": "Pickup times are accepted from 07:00 to 17:45 (last order), store time; we are open 07:00 to 18:00." },
    { "id": "R-3", "text": "An order holds at most 10 drinks." },
    { "id": "R-4", "text": "Guests order without an account; the order token is the only key to the order." },
    { "id": "R-5", "text": "Sales tax is 8.25% of the order subtotal, rounded half up to the cent." },
    { "id": "R-6", "text": "Only staff, with the staff token, change the menu or prices." },
    { "id": "R-7", "text": "Prices always come from the menu on the server; prices sent by the client are ignored." },
    { "id": "R-8", "text": "Card numbers never reach our systems; the payment provider gives us a token." }
  ],
  "assumptions": [
    { "id": "A-1", "text": "All three cafes share one menu and one pickup window." },
    { "id": "A-2", "text": "Payment is taken by the provider at pickup; this release records orders only." }
  ]
}
```
