# Threat model

What can go wrong in ordering, where, and what stops it.

```json
{
 "threats": [
  {
   "id": "TH-1",
   "threat": "A client tampers with the price or total in the order request",
   "where": "POST /orders",
   "severity": "high",
   "mitigation": "prices come from the menu on the server (src/orders.js priceLines)"
  },
  {
   "id": "TH-2",
   "threat": "Someone reads another customer's order by guessing its id",
   "where": "GET /orders/{id}",
   "severity": "high",
   "mitigation": "a random token per order, compared in constant time; 404 for a wrong token"
  },
  {
   "id": "TH-3",
   "threat": "Card numbers end up in our logs or store",
   "where": "checkout",
   "severity": "critical",
   "mitigation": "the payment provider takes the card; we keep only its token and never log bodies"
  },
  {
   "id": "TH-4",
   "threat": "A customer edits menu prices without staff authorization",
   "where": "PUT /menu/items/{id}",
   "severity": "high",
   "mitigation": "the staff bearer token is checked on every staff route (src/auth.js)"
  },
  {
   "id": "TH-5",
   "threat": "Order flood or replay of the same request",
   "where": "POST /orders",
   "severity": "medium",
   "mitigation": "Idempotency-Key, API throttling and the 5xx alarm"
  }
 ]
}
```
