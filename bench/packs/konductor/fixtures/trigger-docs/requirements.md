# Order export: requirements

- R1. A retailer can export its orders for a date range as CSV.
- R2. The export holds order ID, date, customer email, total and status.
- R3. An export of more than 10,000 orders runs in the background and emails a link when done.
- R4. The link expires after 24 hours.
- R5. Only staff with the `exports` role can start an export.
