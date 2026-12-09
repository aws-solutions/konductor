# Plan

Small steps, each with a check that says it is done. The contract comes first because the app already uses it.

```json
{
 "tasks": [
  {
   "done": "CI runs the unit tests; the README commands work",
   "produces": [
    "CHANGELOG.md",
    "docs/runbook.md",
    "README.md",
    ".github/workflows/ci.yml",
    "test/functional/api.test.js",
    "test/unit/orders.test.js"
   ],
   "dependsOn": [
    "T-5",
    "T-1"
   ],
   "stories": [
    "US-10",
    "US-7"
   ],
   "title": "In short: Tests, CI and handover docs",
   "id": "T-6"
  },
  {
   "done": "cdk synth passes with no wildcard IAM and one 5xx alarm",
   "produces": [
    "infra/lib/shop-stack.js",
    "infra/bin/app.js"
   ],
   "dependsOn": [
    "T-1"
   ],
   "stories": [
    "US-10"
   ],
   "title": "In short: Infrastructure and alarm",
   "id": "T-5"
  },
  {
   "done": "menu, cart, checkout with errors and order status work in a browser",
   "produces": [
    "web/app.js",
    "web/order.html",
    "web/checkout.html",
    "web/index.html"
   ],
   "dependsOn": [
    "T-2",
    "T-1"
   ],
   "stories": [
    "US-6",
    "US-5",
    "US-4",
    "US-2",
    "US-1"
   ],
   "title": "In short: Customer pages",
   "id": "T-4"
  },
  {
   "done": "PUT without the staff token is 401; new orders use the new price",
   "produces": [
    "src/menu.js"
   ],
   "dependsOn": [
    "T-1"
   ],
   "stories": [
    "US-9"
   ],
   "title": "In short: Staff menu edits",
   "id": "T-3"
  },
  {
   "done": "lookup without the token is 404; moves follow the contract",
   "produces": [
    "src/auth.js",
    "src/orders.js"
   ],
   "dependsOn": [
    "T-1"
   ],
   "stories": [
    "US-8",
    "US-6"
   ],
   "title": "In short: Order lookup and staff status moves",
   "id": "T-2"
  },
  {
   "done": "unit tests pass and the functional tests pass against node src/server.js",
   "produces": [
    "src/rules.js",
    "src/validate.js",
    "src/orders.js",
    "src/app.js"
   ],
   "dependsOn": [],
   "stories": [
    "US-7",
    "US-5",
    "US-4",
    "US-3",
    "US-1"
   ],
   "title": "In short: Menu and order API to the contract",
   "id": "T-1"
  }
 ]
}
```
