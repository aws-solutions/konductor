# API

`GET /export?customer=ID` returns the customer's invoices as CSV. The reply is `200` with the CSV body, or `404` when the customer has no invoices.
