---
name: task-decomposition
description: Splits user stories and system design into independent features that one engineer each can build with minimal overlap. Use when breaking a project or feature into tasks or parallel work for a team, after the system design / HLD and before Kiro spec generation.
version: 1.0.0
tags: [skill, feature-splitting, task-decomposition, planning, agile]
---

# Task Decomposition (Feature Splitting)

## Overview

Takes user stories and system design / HLD and splits them into independent features scoped for individual engineers. The goal is to minimize overlap and dependency between team members so each engineer can work on their feature track independently.

This skill sits between Design and Kiro Spec Generation in the SDLC — one HLD fans out into multiple independent feature tracks, each going through its own Kiro spec workflow.

Produces engineer-sized features. When the user asks for tasks, the split also lists the tasks inside each feature (see Output Format). For a Kiro `tasks.md` of a single feature use `kiro-task-generation`.

## Usage

Use this skill when:

- The request says "break down," "split," or "decompose" a feature/project into work for a team, even when the skill isn't named. Group the work by feature, not by technical layer, and give the tasks the user asked for inside each feature
- System design / HLD is approved and ready for implementation planning
- Breaking a project into independent feature tracks for a team
- Scoping work so each engineer can work with minimal coordination

Do NOT use when:

- Generating Kiro IDE tasks.md for a single feature → use `kiro-task-generation`
- Writing requirements.md → use `kiro-requirements-generation`
- Writing design.md → use `kiro-design-generation`

## Splitting Criteria

Each split feature should:

1. **Be independently implementable** — one engineer can complete it without blocking on others
2. **Have clear boundaries** — well-defined inputs, outputs, and interfaces
3. **Map to user stories** — traceable back to one or more user stories
4. **Be testable in isolation** — can be verified without other features being complete
5. **Minimize shared state** — avoid features that read/write the same data concurrently

## Output Format

```markdown
# Feature Split: [Project Name]

## Feature 1: [Feature Name]

- **Scope**: [What this feature covers]
- **User Stories**: [US-1, US-3, US-7]
- **Key Components**: [API endpoints, data models, services involved]
- **Dependencies**: [External dependencies or shared interfaces]
- **Engineer**: [Assigned from the people the user named; if only a team size is given, Engineer 1 to Engineer N (names TBD); TBD alone only when the team size is unknown]
- **Tasks** (when the user asks for tasks, a schedule or estimates): [ordered tasks, each with an estimate and a one-line done condition; keep the user's estimates as given. A task with none is marked `needs estimate`, unless the user asked for estimates or a schedule: then give a `planning estimate` for it]

## Feature 2: [Feature Name]

- **Scope**: [What this feature covers]
- **User Stories**: [US-2, US-4, US-5]
- **Key Components**: [API endpoints, data models, services involved]
- **Dependencies**: [External dependencies or shared interfaces]
- **Engineer**: [As for Feature 1]

## Shared Interfaces

- [Interface 1]: Used by Feature 1 and Feature 2 — define first
- [Interface 2]: Used by Feature 2 and Feature 3 — define first

## Risks and Conflicts

- Stories that conflict (e.g. delete vs kept records), and cross-cutting work (audit, compliance, accessibility), as scheduled tasks with an owner, not open questions
```

## Execution

1. Read user stories and system design / HLD from the paths supplied by the caller
2. Identify natural feature boundaries (by domain, by API surface, by data ownership)
3. Check for overlap — if two features touch the same data model or API, consider merging or defining a shared interface
4. Produce the feature split with scope, user story mapping, and dependencies
5. Present to user for approval

## Quality Gate

**CRITICAL (must fix):**

- Features have circular dependencies
- A feature requires another feature to be complete before it can start (tight coupling)
- User stories are missing from the split (every story must map to a feature)

**IMPORTANT (should fix):**

- More than 2 features share the same data model (consider a shared-interfaces feature)
- A feature is too large (>2 weeks for one engineer), unless the user's time frame makes longer features unavoidable. Split it, but keep the user's estimates: the parts must add up to them. Say so if you change one, and why.
- The request gives people, weeks or estimates, and the split does not check capacity (people × weeks against the sum of the user's estimates only, with what to cut; `planning estimate` values as a separate labelled subtotal; `needs estimate` tasks left out of the sum, with a note naming them) or give the critical path in weeks. For a schedule, spread the features over the requested weeks and say which week the first usable end-to-end version is ready
- A feature is too small (<2 days of work — consider merging)

**SUGGESTION:**

- Could identify a "foundation" feature that defines shared interfaces first
