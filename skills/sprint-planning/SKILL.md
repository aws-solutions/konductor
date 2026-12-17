---
name: sprint-planning
description: Sprint planning — task hierarchy, story point sizing, capacity tracking, and sprint workflow. Use when planning sprints, including teams that track sprints in Asana, creating tasks from tickets/docs, estimating work, or managing sprint capacity.
version: 1.2.0
tags: [skill, sprint-planning, scrum, agile, capacity, asana]
---

# Sprint Planning

## Overview

Draft-first sprint planning. Organizes work into hierarchies, estimates with story points, tracks sprint capacity, and creates tasks using available project management tools.

Open `references/asana.md` (relative to this file) when the team uses Asana, before Session Start. It covers the Asana MCP check, the Asana tool calls, how the hierarchy and story points map onto Asana, and the Asana rollover procedure. Where it differs from a rule below, follow the reference. It needs an Asana MCP server; see `docs/guides/asana-integration.md`.

If `references/asana.md` cannot be opened, tell the user and stop before any Asana write. Do not fall back to the generic rules below.

## Usage

When users need to:

- Plan a sprint from tickets, docs, or conversation
- Estimate work with story points
- Track sprint capacity and workload
- Roll over incomplete work to next sprint

## Instructions

### Session Start

If the user mentions Asana, links an Asana project, or the session has Asana MCP tools, open `references/asana.md` now and run its MCP check before step 1.

Draft first, ask after. Write the full plan in your first answer, using what the user gave you and these defaults, then list the questions that would change it. Do not stop at questions. This is about the plan only: tracker writes and the rollover confirmation below still wait for the user's go-ahead.

1. Sprint parameters, unless the user states others:
   - Sprint capacity: **10 points** per person (default)
   - Sprint duration: **2 weeks** (default)
   - 1 point = **1 work day** (default)
2. Take the team size from the request or the files. Compute total capacity as `capacity_per_person × team_size` (for example, 10 pts × 3 people = 30 pts). If the team size is unknown, state the assumption you used.
3. Show the sprint/capacity summary with the plan, and ask the user to correct any assumption.

Take the team, time off, project and sections from the files the user gave you, and state each value as an assumption. Count time off against capacity: a person with 3 days off has 7 points. Nothing is written to the tracker until the user gives an explicit go-ahead; a plan written for later should say so in a step of its own.

### Task Hierarchy

Supported hierarchy: **Goal > Initiative > Epic > Story > Task > Subtask**

Rules:

- Create parents first, nest children via task management tool with parent task ID
- Only **Tasks and Subtasks** get assigned to a sprint — Initiatives/Epics/Stories spanning multiple sprints should NOT be sprint-assigned
- When adding a task to a sprint, all nested subtasks are auto-added
- In a tracker with a task type field, always set the type, defaulting to **Task**
- Keep an epic as a real container (a parent item, or whatever grouping the tracker offers), not a label in a free-text field, so its work rolls up
- Set an explicit assignee and due date when they are known

### Story Point Sizing

| Points | Scope     | Examples                                                            |
| ------ | --------- | ------------------------------------------------------------------- |
| 1      | Trivial   | Config update, minor bug fix, small doc edit                        |
| 2      | Small     | Add API field, write unit test suite, update runbook                |
| 3      | Medium    | New API endpoint with tests, refactor module, investigate+fix bug   |
| 5      | Large     | New feature with API+UI, cross-package refactor, design+implement   |
| 8      | Too large | Multi-service integration, major migration: **split before scheduling** |

- Split any item above 5 points that goes into the sprint into leaf tasks of 5 or fewer, even when you have to propose the split boundaries yourself. Say the split is a proposal. A deadline is not a reason to keep an 8-point item whole; splitting is what lets two people share it.
- Items you defer stay whole in the backlog. Do not create placeholder subtasks for work that is not in this sprint.
- Use the user's estimate as given. If the user sized a parent item, keep that number on the parent and do not replace it with child numbers you made up. Offer a split only as an option, or when the item is over 5 points. Label split children you size `proposed`, keep each at 5 or fewer, make them add up to the parent's estimate, and count only the parent total in the capacity tally
- Unless the user asked you to estimate it, do not guess a size for a task the user did not size. Mark it `needs estimate`, leave it out of the capacity tally, label the tally `partial - known estimates only`, and do not say the sprint fits until every in-scope task has an estimate
- Otherwise, when you size leaf work yourself, put the points on the leaf tasks and none on a parent that is only a container
- Store points in the tracker's estimate field, not the description, where one exists
- Only if the team asks for AI-adjusted estimates, apply the `legacy-to-agentic-estimate` skill and use its mid-band for capacity tracking

### Capacity Tracking

- Track running total of points as tasks are added
- Warn when approaching capacity (≥80%)
- Alert when exceeding capacity
- Display remaining capacity after each task added: `Sprint: {used}/{capacity} pts ({remaining} remaining)`, followed by `partial - known estimates only` while any in-scope task is `needs estimate`
- While the tally is partial, report every threshold (the 80% warning, the stretch line, a rollover total) as "at least X%"
- In a written plan, show that tally line by line in the order tasks are added, mark the task where usage first reaches 80%, and check each person's load against their own capacity as well as the team total
- Leave a little slack: stop around 80 to 90% and list the next items as stretch work, unless the user asks to fill the sprint

### Task Creation

- For a task sourced from an external ticket, put the ticket ID and URL in the task description
- Write each sprint item tracker-ready: title, one-line description, acceptance criteria, what must land first, and a risk line when the change is hard to undo or touches live systems or saved data
- To link a task to a code review, put the task URL in the commit message or pull request description

### Sprint Rollover

For a sprint tracked in Asana, follow the rollover procedure in `references/asana.md` instead.

1. Find the incomplete tasks in the current sprint
2. Check that the next sprint exists; create it if it does not
3. Present the rollover plan (task name, assignee, points) and ask the user to confirm
4. Move each incomplete task, with its subtasks, to the next sprint
5. Recalculate the next sprint's capacity, counting the carried-over points; keep the `partial - known estimates only` label when a carried task has no estimate

### Batch Approval

Present the full create plan for batch approval before executing writes. Users can approve the batch rather than being prompted for each individual write operation.

Write a create plan as one numbered list of writes, parents before their children, comments last. A rollover plan is different: keep its writes grouped per task, in the order the rollover steps give, so a failure on one task never leaves another half done. Give each write every value the call needs, copied in full from the source data: container or section ID, parent, assignee ID, due date, points, and the source ticket ID in the notes. Spread due dates across the sprint and set a deadline item's date before its deadline. Count the writes from that list once, at the end. Say plainly that nothing has been written yet.
