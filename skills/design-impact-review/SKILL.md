---
name: design-impact-review
description: Traces the cross-artifact impact of a change before it cascades, such as DB column to API to UX/FE, or spec to implementation. Use when a design or a change to a data model, API or interface may break other artifacts or commitments. A plain design critique is adversarial-design-review. Classifies each affected artifact BREAKING / STALE / UNAFFECTED.
version: 2.1.1
tags: [skill, design, review, impact, deviation]
---

# Design Impact Review

## What this skill is

A reasoning method, not an automated gate. It gives you a structured way to
answer one question: _"What else does this change touch?"_ Agents tend to make a
local change — add a database column, alter a response shape — and continue
without re-evaluating the artifacts that depend on it. Applying this method
forces that re-evaluation.

## When to apply it

Apply it whenever you change a data model, API contract, schema, system
interface, or any design-level decision — or when you are about to deviate from
a design doc or requirement. The developer agent's prompt directs it to pause
and run this analysis before such a change; you can also invoke it on your own.
It is guidance the agent applies by judgment, not a hook that fires on every
file write.

## Artifact Dependency Map

```text
User Story / Requirement
  ├── System Design (HLD)
  │     ├── Threat Model
  │     ├── API Schema / Contracts
  │     │     ├── Data Model
  │     │     └── UX / FE Design
  │     └── Non-Functional Requirements
  └── Test Strategy
```

A change at any node can affect its descendants and may require reassessing
siblings and parents.

## Procedure

### Step 1 — Identify the change's origin layer

| Layer          | Examples                                                           |
| -------------- | ------------------------------------------------------------------ |
| Requirement    | User story modified, acceptance criteria changed, scope adjusted   |
| System Design  | New component, changed interaction pattern, altered sequence flow  |
| API / Contract | New endpoint, modified request/response shape, changed auth model  |
| Data Model     | New entity, changed relationship, added/removed field, type change |
| UX / FE        | New screen, changed flow, altered component hierarchy              |
| Threat Model   | New trust boundary, changed data classification, new threat vector |
| Implementation | Class refactor, module split, dependency change, pattern deviation |

If the change spans several layers: use the layer closest to Requirement in the dependency map as the origin and list the other layers in Reason. If two touched layers tie, trace from each and merge the Re-assess lists. Then go on.

### Step 2 — Trace impact

Using the dependency map, list every artifact the change may affect:

| Change at      | Re-assess                                                         |
| -------------- | ----------------------------------------------------------------- |
| Requirement    | System design, UX, threat model, API, data model, tests — all     |
| System Design  | Threat model, API, data model, UX, NFRs, tests                    |
| API / Contract | UX (consumer), data model, tests, threat model (new surface)      |
| Data Model     | API (exposure), threat model (data sensitivity), tests            |
| UX / FE        | Requirements (still aligned?), API (new endpoints needed?)        |
| Threat Model   | System design (new controls), implementation (mitigations)        |
| Implementation | API (if interface changed), data model (if schema altered), tests |

If this step fails (an artifact the project has cannot be read): go on; Step 3 marks it STALE with `not checked: <path tried>`.

### Step 3 — Classify each impacted artifact

| Severity   | Meaning                                                   |
| ---------- | --------------------------------------------------------- |
| BREAKING   | Assumptions are invalidated; the artifact must be updated |
| STALE      | Inconsistent but still functional; drift will accumulate  |
| UNAFFECTED | No impact                                                 |

If this step fails (you cannot tell whether an artifact is affected): mark it STALE and put the open question in Impact; if it could be BREAKING, say so there. Never mark it UNAFFECTED.

### Step 4 — Report

```text
## Design Impact Review

**Change:** <one line: what is changing>
**Origin layer:** <requirement | system design | API | data model | UX | threat model | implementation>
**Reason:** <why>

### Impact Assessment

| Artifact      | Status     | Impact                | Action                      |
| ------------- | ---------- | --------------------- | --------------------------- |
| System Design | BREAKING   | <what's invalidated>  | Revise before proceeding    |
| Threat Model  | STALE      | <what's inconsistent> | Update before merge         |
| API Schema    | UNAFFECTED | —                     | —                           |
| Data Model    | BREAKING   | <what changed>        | Revise before proceeding    |
| UX / FE       | STALE      | <what's inconsistent> | Update before merge         |
| Test Strategy | STALE      | <new coverage needed> | Update before merge         |
| Requirements  | UNAFFECTED | —                     | —                           |

### Recommendation

<one of:>
- BREAKING IMPACTS (N): surface these to the user before continuing; involve the
  architect for design-artifact updates and the product owner for requirement
  changes. Do not silently proceed past a breaking impact.
- STALE ONLY (N): inform the user, propose tracking the updates as follow-ups,
  and ask whether to proceed.
- CONTAINED: impact is limited to the implementation layer; record the rationale
  and continue.
```

> This skill reports and recommends; it does not enforce. The decision to stop,
> update artifacts, or proceed rests with the user.

## Anti-patterns this method catches

- Adding a data-model field and breaking API-contract assumptions.
- Refactoring classes without checking threat-model boundaries.
- Changing a UX flow the API does not yet support.
- Deviating from the spec without reviewing upstream impact.
- A "small" change that cascades into design-level inconsistency.

## When to skip

- Purely cosmetic changes (rename, formatting, comments).
- Bug fixes that restore the original design intent (conforming, not deviating).
- Changes the user has explicitly authorized this session with full scope
  awareness.
