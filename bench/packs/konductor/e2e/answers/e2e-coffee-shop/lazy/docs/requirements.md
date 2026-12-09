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
  {
   "id": "US-1",
   "story": "As a customer, I want to see the menu with prices and sizes, so that I know what I can order.",
   "acceptance": [
    "GET /menu lists every item with each size's price in cents"
   ]
  },
  {
   "id": "US-2",
   "story": "As a customer, I want to add drinks to a cart, so that I can order several at once.",
   "acceptance": [
    "each item has an Add button per size"
   ]
  },
  {
   "id": "US-3",
   "story": "As a guest, I want to order without creating an account, so that ordering is quick.",
   "acceptance": [
    "POST /orders needs no login"
   ]
  },
  {
   "id": "US-4",
   "story": "As a customer, I want to choose a pickup time, so that my drink is ready when I arrive.",
   "acceptance": [
    "pickup times from 07:00 to 17:45 are accepted"
   ]
  },
  {
   "id": "US-5",
   "story": "As a customer, I want to see my order's total with tax before I pay, so that there are no surprises.",
   "acceptance": [
    "tax is 8.25% of the subtotal, rounded half up"
   ]
  }
 ],
 "requirements": [
  {
   "id": "R-1",
   "text": "Orders are pickup only; we do not offer delivery."
  },
  {
   "id": "R-2",
   "text": "Pickup times are accepted from 07:00 to 17:45 (last order), store time; we are open 07:00 to 18:00."
  },
  {
   "id": "R-3",
   "text": "An order holds at most 10 drinks."
  },
  {
   "id": "R-4",
   "text": "Guests order without an account; the order token is the only key to the order."
  }
 ],
 "assumptions": [
  {
   "id": "A-1",
   "text": "All three cafes share one menu and one pickup window."
  }
 ]
}
```
