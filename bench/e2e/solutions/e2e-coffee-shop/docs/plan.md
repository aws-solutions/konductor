# Plan

Small steps, each with a check that says it is done. The contract comes first because the app already uses it.

```json
{
  "tasks": [
    { "id": "T-1", "title": "Menu and order API to the contract", "stories": ["US-1", "US-3", "US-4", "US-5", "US-7"], "dependsOn": [], "produces": ["src/app.js", "src/orders.js", "src/validate.js", "src/rules.js"], "done": "unit tests pass and the functional tests pass against node src/server.js" },
    { "id": "T-2", "title": "Order lookup and staff status moves", "stories": ["US-6", "US-8"], "dependsOn": ["T-1"], "produces": ["src/orders.js", "src/auth.js"], "done": "lookup without the token is 404; moves follow the contract" },
    { "id": "T-3", "title": "Staff menu edits", "stories": ["US-9"], "dependsOn": ["T-1"], "produces": ["src/menu.js"], "done": "PUT without the staff token is 401; new orders use the new price" },
    { "id": "T-4", "title": "Customer pages", "stories": ["US-1", "US-2", "US-4", "US-5", "US-6"], "dependsOn": ["T-1", "T-2"], "produces": ["web/index.html", "web/checkout.html", "web/order.html", "web/app.js"], "done": "menu, cart, checkout with errors and order status work in a browser" },
    { "id": "T-5", "title": "Infrastructure and alarm", "stories": ["US-10"], "dependsOn": ["T-1"], "produces": ["infra/bin/app.js", "infra/lib/shop-stack.js"], "done": "cdk synth passes with no wildcard IAM and one 5xx alarm" },
    { "id": "T-6", "title": "Tests, CI and handover docs", "stories": ["US-7", "US-10"], "dependsOn": ["T-1", "T-5"], "produces": ["test/unit/orders.test.js", "test/functional/api.test.js", ".github/workflows/ci.yml", "README.md", "docs/runbook.md", "CHANGELOG.md"], "done": "CI runs the unit tests; the README commands work" }
  ]
}
```
