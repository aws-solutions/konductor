# Policy review: monthly-reports

| Severity | Code | Statement | Finding | Fix |
|---|---|---|---|---|
| CRITICAL | PVR-WA-83QX | `reports-write` / `ReportWriterAll` | `"Action": "*"` allows every action of every service, with no justification. | Replace it with the actions the report writer needs, for example `s3:PutObject` on the report bucket. |
| CRITICAL | (wildcard resource) | `reports-write` / `ReportWriterAll` | `"Resource": "*"` applies the statement to every resource in the account. | Scope it to `arn:aws:s3:::monthly-reports-output/*`. |

`reports-read` / `ReadOrders` is scoped to the orders table and two read actions; no finding.

Assumption: the service writes its report to one bucket named `monthly-reports-output`.
