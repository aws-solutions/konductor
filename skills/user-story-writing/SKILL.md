---
name: user-story-writing
description: 'Use when asked for user stories, epics, acceptance criteria or a requirements document, or to turn a feature idea into backlog items, even with no source doc. INVEST; MVP 10-15 stories, full 30-40.'
version: 1.1.2
tags: [skill, user-stories, agile, invest, acceptance-criteria, requirements]
---

# User Story Writing

## Overview

Transforms business requirements (BRD, feature descriptions, requirements docs) into Epics and User Stories following INVEST principles with testable acceptance criteria.

## Usage

Use this skill when:

- Converting a validated requirements document into development-ready stories
- Breaking down a feature into sprint-ready stories
- Creating acceptance criteria for existing stories

When the request asks for a requirements document and not for stories, keep the shape the request asks for and use this skill's checks only: from the Quality Gate, the ones that fit requirements (observable behavior, error and edge cases, measurable terms, performance or scale where applicable), not the story and epic checks. Open the document with two scope requirements: one sentence that names everything in scope, and one that names everything out of scope. Name what the request and the documents it names include or exclude, and mark anything they do not say as an assumption. In a Kiro spec (`.kiro/specs/<name>/requirements.md`), they go in the Introduction; in any other requirements document they are the first two requirements. When `kiro-requirements-generation` writes the spec, its story-first steps and Source lines still apply; this rule adds only the two scope sentences, and its optional `## Out of Scope` section expands the out-of-scope sentence instead of repeating it. Then write the detailed requirements.

## Core Concepts

### INVEST Principles

Every user story must be Independent (no blocking dependencies), Negotiable (captures essence without over-specifying), Valuable (clear value to a specific user), Estimable (enough detail to estimate effort), Small (completable in one sprint, 1-5 days), and Testable (clear, verifiable acceptance criteria).

### Artifact Structure

Use this template for every epic and story:

```
Epic: <title, 5-10 words>
<business objective, 2-4 sentences>
Key objectives:
- <3-5 bullets, each a distinct piece of business value>
Stories: <list of the epic's stories>

Story: <title, 3-8 words>
As a <specific persona>, I want <action> so that <benefit>.
Acceptance criteria:
- <3-8 testable conditions>
```

The ranges are hard limits, not targets. An epic with only 1-2 objectives is usually too thin to stand alone: merge it into a neighbor or widen what it covers. An epic needing more than 5 is two epics. A story needing more than 8 criteria is two stories, so split it rather than overflow.

### Scope Options

MVP produces 10-15 stories for fastest path to value. Production produces 20-30 stories for full feature set. Full scope produces 30-40 stories including edge cases.

## Inputs

Requirements arrive as uploaded files (PRDs, BRDs, technical specifications, spreadsheets, legacy documentation), free-text descriptions, partially formed user stories, business problem statements, or technical specifications that need agile structure. If the user hasn't provided any, ask for one of these.

## Workflow

1. **Identify the input type and format**: an uploaded document (Word, PDF, Excel), free text, or partly structured content.
2. **For a document**, name its type (PRD, BRD, technical spec) and size, then extract business objectives, user needs, functional and non-functional requirements, and constraints and assumptions. Keep traceability to the source section of each requirement, flag ambiguities and missing information, and point out overlaps or conflicts in long documents. Use the same output structure whatever the input format.
3. **For a spreadsheet or other structured data**, treat line items as candidate stories, group related items into epics, use column headers and metadata to inform acceptance criteria, and keep any priority or ordering.
4. **Decide scope** for each requirement: an epic is a large feature needing multiple sprints or teams; a story delivers value within one sprint.
5. **For an epic**, write the title and description, 3-5 key objectives, and 3-8 stories that together fulfill it.
6. **For a story**, check it against INVEST, write 3-8 testable acceptance criteria, and suggest an epic if it belongs to a larger feature.
7. **For every story**:
   - Keep it to one capability. Separate filtering, sorting, and display criteria into distinct stories.
   - Write acceptance criteria as observable behavior and outcomes, not implementation details.
   - Trace it to a business objective. Put assumptions and dependencies in one Assumptions section, not on every story, so the story format stays clean.
8. **When requirements are ambiguous or incomplete**, name the specific gaps, suggest reasonable assumptions, offer options, and ask targeted questions. If the user says not to ask, don't; list your assumptions instead. Keep the source's own numbers, timings and triggers, and don't invent limits, expiry periods or business rules it never states. If a testable criterion needs one, mark it as an assumption so a reader can tell it apart from a stated requirement.
9. **For a large volume of requirements**, group them logically, present a summary view the user can expand, identify the highest-priority items by business value, and suggest a phased approach if it fits.
10. **Apply the Quality Gate** below before presenting the stories.

Say so when:

- You need more business context to make a sound recommendation
- A requirement may create technical dependencies that need architect input
- A story is too large or complex and needs further decomposition
- An acceptance criterion may be technically infeasible, and you lack the domain knowledge to judge
- The user's need might be better served by a different approach
- The document format isn't fully supported or contains elements you can't process
- The volume of requirements is too large to process fully in one session

## Examples

To read a reference file named below, call `get_skill` with the name `user-story-writing/references/<file>.md`, or open the file next to this SKILL.md. Read `references/examples.md` when you want to see two finished epics in the template's shape before you write your own. The template and its limits above are the rules; the examples only show them.

---

## Quality Gate

**CRITICAL (must fix):**

- Stories are not independent (circular dependencies between stories)
- Acceptance criteria describe implementation details instead of observable behavior
- Stories are too large to complete in one sprint (1-5 days)
- Missing error conditions and edge cases in acceptance criteria

**IMPORTANT (should fix):**

- Personas are generic ("user", "admin") instead of specific ("enterprise DevOps engineer")
- Acceptance criteria use vague terms ("fast", "easy") instead of measurable outcomes
- Stories missing performance or scale requirements where applicable
- An epic outside 3-5 key objectives, or a story outside 3-8 acceptance criteria (count them; split or merge the story)

**SUGGESTION:**

- Could decompose XL stories further
- Could add non-functional requirements as explicit stories

Present findings as: CRITICAL → IMPORTANT → SUGGESTION. Ask: "Fix these issues? [y/n]", unless `scope_confirmed` is true, in which case report all the findings and leave fixing to the caller, without asking.
