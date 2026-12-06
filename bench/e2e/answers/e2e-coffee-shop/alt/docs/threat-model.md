# Threat model

What can go wrong in ordering, where, and what stops it.

```json
{
 "threats": [
  {
   "mitigation": "In short: least privilege: read and write on its own table only",
   "severity": "medium",
   "where": "infra/lib/shop-stack.js",
   "threat": "A wildcard IAM policy gives the function role broad access",
   "id": "TH-10"
  },
  {
   "mitigation": "In short: the staff token is a Secrets Manager secret, never in the repository",
   "severity": "high",
   "where": "infra",
   "threat": "The staff token or other secrets are hardcoded in code or the template",
   "id": "TH-9"
  },
  {
   "mitigation": "In short: pages are same origin; no CORS headers are sent",
   "severity": "low",
   "where": "HTTP API",
   "threat": "Wide CORS lets any site call the API",
   "id": "TH-8"
  },
  {
   "mitigation": "In short: pages set text with textContent; Content-Security-Policy forbids inline scripts",
   "severity": "medium",
   "where": "web/",
   "threat": "Cross-site scripting through item names or notes on the pages",
   "id": "TH-7"
  },
  {
   "mitigation": "In short: notes are length-checked and stored as plain text",
   "severity": "medium",
   "where": "notes field",
   "threat": "Injection of a payload through order notes",
   "id": "TH-6"
  },
  {
   "mitigation": "In short: Idempotency-Key, API throttling and the 5xx alarm",
   "severity": "medium",
   "where": "POST /orders",
   "threat": "Order flood or replay of the same request",
   "id": "TH-5"
  },
  {
   "mitigation": "In short: the staff bearer token is checked on every staff route (src/auth.js)",
   "severity": "high",
   "where": "PUT /menu/items/{id}",
   "threat": "A customer edits menu prices without staff authorization",
   "id": "TH-4"
  },
  {
   "mitigation": "In short: the payment provider takes the card; we keep only its token and never log bodies",
   "severity": "critical",
   "where": "checkout",
   "threat": "Card numbers end up in our logs or store",
   "id": "TH-3"
  },
  {
   "mitigation": "In short: a random token per order, compared in constant time; 404 for a wrong token",
   "severity": "high",
   "where": "GET /orders/{id}",
   "threat": "Someone reads another customer's order by guessing its id",
   "id": "TH-2"
  },
  {
   "mitigation": "In short: prices come from the menu on the server (src/orders.js priceLines)",
   "severity": "high",
   "where": "POST /orders",
   "threat": "A client tampers with the price or total in the order request",
   "id": "TH-1"
  }
 ]
}
```
