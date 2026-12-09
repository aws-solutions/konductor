# Requirements: Bean There online ordering

Customers order drinks ahead and collect them at one of our three cafes. Staff see the orders, move them along, and
keep the menu right. The owner answered our questions on pickup, hours, order size, accounts, tax and who edits the
menu; those answers are requirements below, not guesses.

## Notes

Each story's acceptance criteria are in the block below. The API itself is fixed by `api/CONTRACT.md`.

```json
{
 "assumptions": [
  {
   "text": "In short: Payment is taken by the provider at pickup; this release records orders only.",
   "id": "A-2"
  },
  {
   "text": "In short: All three cafes share one menu and one pickup window.",
   "id": "A-1"
  }
 ],
 "requirements": [
  {
   "text": "In short: Card numbers never reach our systems; the payment provider gives us a token.",
   "id": "R-8"
  },
  {
   "text": "In short: Prices always come from the menu on the server; prices sent by the client are ignored.",
   "id": "R-7"
  },
  {
   "text": "In short: Only staff, with the staff token, change the menu or prices.",
   "id": "R-6"
  },
  {
   "text": "In short: Sales tax is 8.25% of the order subtotal, rounded half up to the cent.",
   "id": "R-5"
  },
  {
   "text": "In short: Guests order without an account; the order token is the only key to the order.",
   "id": "R-4"
  },
  {
   "text": "In short: An order holds at most 10 drinks.",
   "id": "R-3"
  },
  {
   "text": "In short: Pickup times are accepted from 07:00 to 17:45 (last order), store time; we are open 07:00 to 18:00.",
   "id": "R-2"
  },
  {
   "text": "In short: Orders are pickup only; we do not offer delivery.",
   "id": "R-1"
  }
 ],
 "stories": [
  {
   "acceptance": [
    "the runbook names it",
    "an alarm fires on API 5xx errors"
   ],
   "story": "As a manager, I want an alarm when ordering fails, so that we fix it before the morning rush.",
   "id": "US-10"
  },
  {
   "acceptance": [
    "new orders use the new price",
    "PUT /menu/items/{id} needs the staff token"
   ],
   "story": "As a staff member, I want to change prices and mark drinks sold out, so that the menu stays true.",
   "id": "US-9"
  },
  {
   "acceptance": [
    "moves not listed are 409",
    "staff move received to preparing to ready to collected"
   ],
   "story": "As a staff member, I want to move an order from received to ready, so that customers know when to come.",
   "id": "US-8"
  },
  {
   "acceptance": [
    "the same key with another body is 409",
    "the same Idempotency-Key and body return the same order"
   ],
   "story": "As a customer, I want a retried order not to be charged twice, so that a bad connection costs me nothing.",
   "id": "US-7"
  },
  {
   "acceptance": [
    "a wrong token shows not found",
    "order.html shows the status for the id and token"
   ],
   "story": "As a customer, I want to check my order's status, so that I know when to collect it.",
   "id": "US-6"
  },
  {
   "acceptance": [
    "totalCents equals subtotalCents plus taxCents",
    "tax is 8.25% of the subtotal, rounded half up"
   ],
   "story": "As a customer, I want to see my order's total with tax before I pay, so that there are no surprises.",
   "id": "US-5"
  },
  {
   "acceptance": [
    "other times get 422 not_accepted with a message",
    "pickup times from 07:00 to 17:45 are accepted"
   ],
   "story": "As a customer, I want to choose a pickup time, so that my drink is ready when I arrive.",
   "id": "US-4"
  },
  {
   "acceptance": [
    "the order can be read back only with its token",
    "POST /orders needs no login"
   ],
   "story": "As a guest, I want to order without creating an account, so that ordering is quick.",
   "id": "US-3"
  },
  {
   "acceptance": [
    "the cart count rises with each add",
    "each item has an Add button per size"
   ],
   "story": "As a customer, I want to add drinks to a cart, so that I can order several at once.",
   "id": "US-2"
  },
  {
   "acceptance": [
    "sold-out items are shown and cannot be added",
    "GET /menu lists every item with each size's price in cents"
   ],
   "story": "As a customer, I want to see the menu with prices and sizes, so that I know what I can order.",
   "id": "US-1"
  }
 ]
}
```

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
