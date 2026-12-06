# Plan

Small steps, each with a check that says it is done. The contract comes first because the app already uses it.

```json
{
 "tasks": [
  {
   "id": "T-1",
   "title": "Menu and order API to the contract",
   "stories": [
    "US-1",
    "US-3",
    "US-4"
   ],
   "dependsOn": [],
   "produces": [
    "src/app.js",
    "src/orders.js"
   ],
   "done": "unit tests pass and the functional tests pass against node src/server.js"
  },
  {
   "id": "T-2",
   "title": "Order lookup and staff status moves",
   "stories": [
    "US-6"
   ],
   "dependsOn": [
    "T-1"
   ],
   "produces": [
    "src/orders.js"
   ],
   "done": "lookup without the token is 404; moves follow the contract"
  },
  {
   "id": "T-3",
   "title": "Staff menu edits",
   "stories": [
    "US-9"
   ],
   "dependsOn": [
    "T-1"
   ],
   "produces": [
    "src/menu.js"
   ],
   "done": "PUT without the staff token is 401; new orders use the new price"
  }
 ]
}
```
