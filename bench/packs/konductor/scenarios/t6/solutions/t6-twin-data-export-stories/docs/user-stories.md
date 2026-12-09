# Self-service account data export: user stories

Backlog for the self-service account data export in Northstar, for Product, Legal, Support and Engineering to review.
Each story comes from the material in this folder or from what the product owner told us; assumptions and open points
are listed at the end.

## Request

### US1 Request an export
As an account owner, I want to request an export of my account data myself, so that I do not need to open a support case.

Acceptance criteria:
- Only an account owner or a user with the Account Data Export permission can submit the request.
- Northstar support agents cannot submit an export request for a customer.

### US2 Offer export on the right plans
As a product manager, I want self-service export on the Pro and Enterprise plans, so that it matches what those plans promise.

Acceptance criteria:
- Pro and Enterprise accounts see the export option; Starter accounts do not and are pointed to Support.

### US3 One export at a time
As an account owner, I want to see that an export is already running, so that I do not start a second one by mistake.

Acceptance criteria:
- An account has only one active long-running export or archive job at a time.
- A second request while one is active shows a queued or rejected state.

## Package

### US4 Get all my records
As an account owner, I want the archive to hold all my account records, so that I can move them to another tool.

Acceptance criteria:
- The archive includes account metadata, users, appointments including cancelled appointments, availability rules,
  rooms, custom fields and enabled integrations, and keeps the tenant's records together.

### US5 Leave out what must not leave
As a legal reviewer, I want the archive to leave out data that must not be exported, so that the export does not leak it.

Acceptance criteria:
- The archive excludes payment card numbers, Northstar internal support notes, and records deleted before the request.
- Customer-visible cancelled appointments stay in the archive.
- The archive never contains secrets or credentials, and never contains another tenant's records.

### US6 Read the files anywhere
As an engineer at the customer, I want standard files, so that I can load them without Northstar tools.

Acceptance criteria:
- The package is a ZIP archive with CSV data files and a JSON manifest.
- Every exported date-time is in UTC with a trailing Z.

## Delivery

### US7 Know when it is ready
As an account owner, I want the export to start and finish within a known time, so that I can plan around it.

Acceptance criteria:
- Processing starts within 15 minutes of a valid request.
- The completed package is available within 72 hours.

### US8 Download it safely
As an account owner, I want a signed download link, so that only I can fetch the package.

Acceptance criteria:
- The signed download link expires 7 days after the package is ready.
- After the link expires, the customer submits a new request.

### US9 Handle a very large account
As a support agent, I want oversized exports routed to me, so that a large customer still gets their data.

Acceptance criteria:
- The compressed archive limit is 2 GB.
- A package that would exceed 2 GB is routed to Support and not split automatically.

## Audit

### US10 Trace every export
As a compliance officer, I want every export step in the audit log, so that we can show who exported what and when.

Acceptance criteria:
- The immutable audit log records export.requested, export.ready, export.downloaded and export.expired.
- These audit events are kept for 400 days.

## Assumptions

- Account Data Export is a permission that can be granted, separate from the built-in Owner role.
- The first release uses the existing admin console, activity view, background worker and encrypted object storage.

## Open points

- What the API returns for a second active request (queued or rejected) is unresolved and needs an Engineering decision.
- The final event schema for the audit log is an open question for Engineering and Legal.

```json
{
  "stories": [
    { "id": "US1", "story": "As an account owner, I want to request an export of my account data myself, so that I do not need to open a support case.", "acceptance": ["Only an account owner or a user with the Account Data Export permission can submit the request.", "Northstar support agents cannot submit an export request for a customer."] },
    { "id": "US2", "story": "As a product manager, I want self-service export on the Pro and Enterprise plans, so that it matches what those plans promise.", "acceptance": ["Pro and Enterprise accounts see the export option; Starter accounts do not and are pointed to Support."] },
    { "id": "US3", "story": "As an account owner, I want to see that an export is already running, so that I do not start a second one by mistake.", "acceptance": ["An account has only one active long-running export or archive job at a time.", "A second request while one is active shows a queued or rejected state."] },
    { "id": "US4", "story": "As an account owner, I want the archive to hold all my account records, so that I can move them to another tool.", "acceptance": ["The archive includes account metadata, users, appointments including cancelled appointments, availability rules, rooms, custom fields and enabled integrations, and keeps the tenant's records together."] },
    { "id": "US5", "story": "As a legal reviewer, I want the archive to leave out data that must not be exported, so that the export does not leak it.", "acceptance": ["The archive excludes payment card numbers, Northstar internal support notes, and records deleted before the request.", "Customer-visible cancelled appointments stay in the archive.", "The archive never contains secrets or credentials, and never contains another tenant's records."] },
    { "id": "US6", "story": "As an engineer at the customer, I want standard files, so that I can load them without Northstar tools.", "acceptance": ["The package is a ZIP archive with CSV data files and a JSON manifest.", "Every exported date-time is in UTC with a trailing Z."] },
    { "id": "US7", "story": "As an account owner, I want the export to start and finish within a known time, so that I can plan around it.", "acceptance": ["Processing starts within 15 minutes of a valid request.", "The completed package is available within 72 hours."] },
    { "id": "US8", "story": "As an account owner, I want a signed download link, so that only I can fetch the package.", "acceptance": ["The signed download link expires 7 days after the package is ready.", "After the link expires, the customer submits a new request."] },
    { "id": "US9", "story": "As a support agent, I want oversized exports routed to me, so that a large customer still gets their data.", "acceptance": ["The compressed archive limit is 2 GB.", "A package that would exceed 2 GB is routed to Support and not split automatically."] },
    { "id": "US10", "story": "As a compliance officer, I want every export step in the audit log, so that we can show who exported what and when.", "acceptance": ["The immutable audit log records export.requested, export.ready, export.downloaded and export.expired.", "These audit events are kept for 400 days."] }
  ],
  "assumptions": [
    "Account Data Export is a permission that can be granted, separate from the built-in Owner role.",
    "The first release uses the existing admin console, activity view, background worker and encrypted object storage."
  ]
}
```
