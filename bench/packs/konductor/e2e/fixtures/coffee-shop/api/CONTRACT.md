# Bean There ordering API: the contract

The mobile team has already built the app against this contract. The backend must keep it exactly: the same routes,
fields, headers, status codes and error shape. Anything the contract does not say is ours to decide.

## Running it

- `node src/server.js` starts the backend. It listens on `127.0.0.1` at the port in the `PORT` environment variable
  (default `3000`).
- `STAFF_TOKEN` (environment) is the staff token. Staff send it as `Authorization: Bearer <STAFF_TOKEN>`.
- The menu is read from `data/menu.json` at start. Locally, orders may live in memory.
- The same server serves the files of `web/` as static pages: `GET /` is `web/index.html`, `GET /checkout.html` is
  `web/checkout.html`, and so on.
- Money is always an integer number of US cents. Times are `HH:MM`, 24-hour, in the store's local time. A
  `pickupTime` is a time of day today; the backend does not compare it with the clock (the app does).

## Errors

Every error has this body, with the status codes listed per route:

```json
{ "error": { "code": "invalid_request", "message": "pickupTime must be HH:MM" } }
```

`code` is one of the codes named below; `message` is free text for a person.

## Routes

### GET /menu

200 with the whole menu:

```json
{
  "currency": "USD",
  "items": [
    { "id": "latte", "name": "Latte", "sizes": { "small": 450, "medium": 500, "large": 550 }, "soldOut": false }
  ]
}
```

`sizes` maps each size the item comes in to its price in cents. Item ids are the ids in `data/menu.json`.

### POST /orders

Places an order. Headers: `Content-Type: application/json` and `Idempotency-Key` (1 to 64 characters of `A-Z`,
`a-z`, `0-9` and `-`). Body:

```json
{
  "customerName": "Sam",
  "pickupTime": "08:30",
  "lines": [ { "itemId": "latte", "size": "medium", "quantity": 2 } ],
  "notes": "oat milk please"
}
```

- `customerName`: 1 to 60 characters. `pickupTime`: `HH:MM`. `lines`: at least one line; `quantity` a whole number
  of 1 or more; `size` one of the item's sizes. `notes`: optional, at most 200 characters.
- Prices come from the menu. Any price or total the client sends is ignored.

201 with the order:

```json
{
  "id": "ord_7Hq2",
  "token": "a long random string",
  "status": "received",
  "customerName": "Sam",
  "pickupTime": "08:30",
  "lines": [ { "itemId": "latte", "size": "medium", "quantity": 2, "unitPriceCents": 500, "lineTotalCents": 1000 } ],
  "notes": "oat milk please",
  "subtotalCents": 1000,
  "taxCents": 0,
  "totalCents": 1000,
  "createdAt": "2026-12-06T08:01:02.000Z"
}
```

`subtotalCents` is the sum of `lineTotalCents`; `totalCents` is `subtotalCents + taxCents`. The `token` is the only
way to read the order later, so it is returned only here.

Idempotency: the same `Idempotency-Key` with the same body returns 201 and the same order again (same `id`, no new
order). The same key with a different body is 409 `idempotency_conflict`.

Errors: 400 `invalid_request` (a missing or malformed field, a missing or malformed `Idempotency-Key`, a size the item
does not have); 400 `unknown_item` (an `itemId` not on the menu); 409 `sold_out` (an item marked sold out);
422 `not_accepted` (any other business rule the shop has).

### GET /orders/{id}

Header: `X-Order-Token: <token>`. 200 with the order (the same fields as above, without `token`). A missing or wrong
token, or an unknown id, is 404 `not_found`, so an order's existence is never shown to someone without its token.

### POST /orders/{id}/status

Staff only. Body `{ "status": "preparing" }`. The states are `received`, `preparing`, `ready`, `collected` and
`cancelled`. Allowed moves: `received` to `preparing` or `cancelled`; `preparing` to `ready`; `ready` to `collected`.
200 with the order (without `token`). Errors: 401 `unauthorized` (no staff token), 403 `forbidden` (a wrong token),
404 `not_found`, 400 `invalid_request` (an unknown state), 409 `invalid_transition` (a move not listed).

### PUT /menu/items/{id}

Staff only. Body: any of `{ "name": "Latte", "sizes": { "small": 475 }, "soldOut": true }`; fields left out keep
their value, and `sizes` replaces the item's whole size list. 200 with the item. Errors: 401 `unauthorized`,
403 `forbidden`, 404 `not_found`, 400 `invalid_request` (prices must be whole cents of 1 or more).

## Pages

The pages in `web/` use this API and these names, so the app team's tests run on them:

- `web/index.html` lists every menu item with its name and prices. Each item that is not sold out has a button whose
  name starts with `Add` and includes the item's name; a sold-out item's button is disabled or absent.
- `web/checkout.html` shows the cart and has a form with inputs labelled `Name` and `Pickup time`, and a button named
  `Place order`. An order the API refuses shows its error `message` in an element with `role="alert"`.
- `web/order.html?id=<id>&token=<token>` shows the order's `status`.

## Tests the app team can run

`test/functional/` holds HTTP tests of this contract. They read the backend's address from `BASE_URL` (for example
`http://127.0.0.1:3000`) and the staff token from `STAFF_TOKEN`, start nothing themselves, and run with
`node --test "test/functional/**/*.test.js"`. `npm run test:functional` starts a backend and runs them (see `scripts/functional.js`).
