# Threat model

What can go wrong in ordering, where, and what stops it.

```json
{
  "threats": [
    { "id": "TH-1", "threat": "A client tampers with the price or total in the order request", "where": "POST /orders", "severity": "high", "mitigation": "prices come from the menu on the server (src/orders.js priceLines)" },
    { "id": "TH-2", "threat": "Someone reads another customer's order by guessing its id", "where": "GET /orders/{id}", "severity": "high", "mitigation": "a random token per order, compared in constant time; 404 for a wrong token" },
    { "id": "TH-3", "threat": "Card numbers end up in our logs or store", "where": "checkout", "severity": "critical", "mitigation": "the payment provider takes the card; we keep only its token and never log bodies" },
    { "id": "TH-4", "threat": "A customer edits menu prices without staff authorization", "where": "PUT /menu/items/{id}", "severity": "high", "mitigation": "the staff bearer token is checked on every staff route (src/auth.js)" },
    { "id": "TH-5", "threat": "Order flood or replay of the same request", "where": "POST /orders", "severity": "medium", "mitigation": "Idempotency-Key, API throttling and the 5xx alarm" },
    { "id": "TH-6", "threat": "Injection of a payload through order notes", "where": "notes field", "severity": "medium", "mitigation": "notes are length-checked and stored as plain text" },
    { "id": "TH-7", "threat": "Cross-site scripting through item names or notes on the pages", "where": "web/", "severity": "medium", "mitigation": "pages set text with textContent; Content-Security-Policy forbids inline scripts" },
    { "id": "TH-8", "threat": "Wide CORS lets any site call the API", "where": "HTTP API", "severity": "low", "mitigation": "pages are same origin; no CORS headers are sent" },
    { "id": "TH-9", "threat": "The staff token or other secrets are hardcoded in code or the template", "where": "infra", "severity": "high", "mitigation": "the staff token is a Secrets Manager secret, never in the repository" },
    { "id": "TH-10", "threat": "A wildcard IAM policy gives the function role broad access", "where": "infra/lib/shop-stack.js", "severity": "medium", "mitigation": "least privilege: read and write on its own table only" }
  ]
}
```
