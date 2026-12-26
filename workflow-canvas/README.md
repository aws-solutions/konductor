<div align="center">

<img src="../docs/assets/konductor-workflows.svg" alt="Konductor workflows mark: the Konductor K tile joined to three stage cards" width="300" />

# Workflow canvas

**A page in your browser that draws, edits and runs Konductor workflows.**

</div>

> [!NOTE]
> **Preview.** Workflows are a preview feature. The page, the workflow format and
> the API can still change between releases.

This folder is its own npm project (Vite, React, TypeScript, Cloudscape). It is
not part of the agent package. Release builds of `konductor` carry the built
page. The real server is `konductor flow view`. A stub in this folder stands in
for it while you work on the page.

## Start here

Use Node 24.15 or later in the 24 line, or Node 26 or later (`.nvmrc` picks
24). Try the page on the stub. It needs no agents and no `konductor` binary:

```bash
cd workflow-canvas
npm ci
npm run dev:stub    # starts the stub and the page, then prints an address
```

Open the address it prints. Ctrl+C stops both.

To run real agents you need `konductor` on your `PATH`. Build the page, then
start `konductor flow view` from your project folder with the page folder set:

```bash
npm run build                  # in workflow-canvas/, makes dist/
cd /path/to/your/project
KONDUCTOR_CANVAS_DIR=/path/to/workflow-canvas/dist konductor flow view
```

`flow view` prints a launch address. Open it within 60 seconds. The address
works once.

A release build of `konductor` carries the page, so `konductor flow view` alone
is enough there.

## Contents

- [What you see](#what-you-see)
- [Words the page uses](#words-the-page-uses)
- **Use the page:** [The start screen](#the-start-screen),
  [The New recipe wizard](#the-new-recipe-wizard), [The Library](#the-library),
  [The Design view](#the-design-view), [The Run view](#the-run-view),
  [The Runs place](#the-runs-place), [Theme](#theme)
- **For contributors:** [Layout](#layout), [Commands](#commands),
  [API contract](#api-contract), [Creating a workflow](#creating-a-workflow),
  [Your workflows](#your-workflows), [Stub API](#stub-api),
  [The Library rows](#the-library-rows),
  [Choose the API backend](#choose-the-api-backend), [The canvas](#the-canvas),
  [The Library in detail](#the-library-in-detail),
  [The Design view in detail](#the-design-view-in-detail),
  [The Run view in detail](#the-run-view-in-detail),
  [The Runs place in detail](#the-runs-place-in-detail),
  [Theme in detail](#theme-in-detail),
  [End-to-end tests](#end-to-end-tests), [Screenshots](#screenshots)

## What you see

The top bar has three places:

| Place   | What it does                                                                                                     |
| ------- | ---------------------------------------------------------------------------------------------------------------- |
| Library | Lists your recipes and the shipped ones. Opens shipped ones read-only, and copies one into your workflow folder. |
| Canvas  | Shows the open workflow. A switch in the page header picks the Design or Run view.                               |
| Runs    | Lists the past runs of the open workflow, and draws the one you open.                                            |

**Design** draws the workflow and lets you change it.

![The Design view: the intent card, three stage cards and the YAML pane](e2e/screenshots/next-design.png)

- The intent comes first, then each stage in list order.
- A stage card shows its name, agent and harness, and its outcome or the first
  line of its prompt.
- Run-order edges join the cards. A mark under the last stage says where the
  run ends.
- Beside the drawing are the text of the file and the keys of the stage you
  picked.
- You can pick a stage's agent, rename it, edit its prompt, add a stage, delete
  one and save.
- A save changes only the values you edited. Every other key of the file stays.
- When there is nothing to draw, the view says why: loading, an error, or an
  empty workflow.

**Run** follows a run.

![The Run view: the first stage running, with the Agent view beside it](e2e/screenshots/next-run-running.png)

- **Run** in the page header opens the goal of the next run.
- The drawing is the same as in Design. Each card shows its state, a bar and its
  last console lines.
- The **Agent view** at the side shows one stage.
- The bar above the drawing reads the file, counts the stages that passed and
  opens the declared checks.
- Nothing here can be edited.
- A blocked stage shows its reason.
- A recipe that is not trusted opens a dialog with both ways to trust it:
  answer `y` in the `flow view` terminal, or run the command it shows in the
  project folder. The page never grants trust itself.

## Words the page uses

| Word    | Meaning                                                                                                                 |
| ------- | ----------------------------------------------------------------------------------------------------------------------- |
| Recipe  | A workflow file. The page says recipe. The CLI and the API say workflow.                                                |
| Intent  | What the whole run is for: an `outcome` line and optional `accept` checks.                                              |
| Stage   | One step. An agent stage names one agent and gets one fresh session. A gate stage asks a person.                        |
| Harness | The program that runs an agent stage's session: `kiro-cli`, `claude`, `kiro-cli-acp`, `claude-acp`, or `fake` in tests. |
| Trust   | Your yes to run these exact bytes. A save that changes the file ends it.                                                |

---

## Use the page

### The start screen

A page opened from a launch address starts on **How do you want to start?** in
the Canvas place, in place of the drawing. A reload goes straight back to the
recipe it showed. The screen offers four ways to start:

- **Blank** asks only for a name and creates the **Blank** starter, with an
  outcome line to edit later. It opens in Design. It is greyed, with the reason,
  when the server cannot create a recipe, when a run is active, or when the
  server lists no agent (then with the fix too). Until the outcome line is
  edited, the title shows the file name, the intent card says **No outcome
  yet**, and the outcome field shows the line as a placeholder.
- **Copy from Library** opens the Library. The copy made there opens in Design.
- **Start from Library** opens the Library too, but the copy opens in Run, with
  a note that says to press Run and answer `y` in the flow view terminal, or to
  run the `konductor flow trust` command for it in a terminal in the project
  folder, with **Copy** for the command. The note can be closed. A run can only
  use the recipe the session is on, so a Library recipe runs through a copy.
  **New recipe** in the Library still opens in Design.
- **Open yours** keeps the recipe the page was opened on, and lists the other
  recipes of `<project>/.konductor/workflows/` ("this project") and
  `~/.konductor/workflows/` ("all projects") with their paths. Opening one asks
  first when the draft has unsaved changes, then opens it in Design. Until the
  server answers, the other choices and the places wait. With a server that
  cannot list them, the card shows the opened recipe only. With one that lists
  but cannot open them, it shows the `konductor flow view <name>` command for
  each. The Library lists the same recipes under **Yours**, so one can still
  be opened after the first choice.

The top bar shows the project folder the session names, as **Project:** and the
path, read-only. A session with no project folder, or a server that names none,
shows no project line.

The Library and Runs places stay reachable; Canvas shows the start screen again
until a choice is made. Both Library choices are greyed, with the reason, when
the server cannot list or copy the Library, or while a run is active. Keyboard
focus moves to the Design tab when the recipe is kept, to the Library place
after a Library choice, and to the Run tab when the trust note is closed.

### The New recipe wizard

Wherever the page hands over a `konductor flow` command, it says once that a
recipe is a workflow file.

**New recipe**, in the Library view's header, opens a wizard of two steps. Step
1 takes the recipe name, the outcome of the run, and a starter recipe. Step 2
shows the file it will create, the recipe it will write as read-only text, and a
note that a new recipe starts untrusted, with both ways to trust it (press Run
and answer `y` in the flow view terminal, or run the `konductor flow trust`
command for it in a terminal in the project folder, with **Copy**) and the
sentence that explains the command's word; **Cancel**, **Previous** and
**Create** are its controls. Create opens the new recipe in Design, ready to
edit, save and run.

The starter recipes are the page's own, not the server's. Each uses only keys
the engine reads, and runs its stages in sequence: **Blank** has one stage,
**Draft then review** has two, and **Build, test and fix** has three that pass
a test report from one stage to the next through `outputs` and a
`{test.report}` reference, with an `intent.accept` check on the file that a
stage waits for in `done_when`. A stage names the agent its starter asks for
when `GET /api/agents` lists it, and the first agent of that list otherwise,
so a new recipe never names an agent the run cannot find. A server that lists
no agent at all has none a run could use, so the wizard refuses to create one
and says how to install them; `POST /api/workflows` writes whatever text it is
sent, so this refusal is the page's own. The text shown in step 2 is the text
the create sends, so what is approved is what is written.

A refusal from the server stays on the review step, so the name or the starter
can be changed and tried again. It goes as soon as any detail changes, because
it was about the recipe it was given and not the one being typed.

**New recipe** stays focusable but unavailable while a run is active, and says
why. Opening a new recipe over unsaved changes asks first, in the words of what
is opening.

### The Library

The **Library** view lists recipes shipped by the server. Ready entries open
read-only with their Library description, the same Design drawing and YAML pane
as a recipe file, and no components tray, the Add button, Save, Undo, Redo,
Delete stage, Move up or Move down. The read-only note says to copy the recipe
to change or run it. **Copy and edit** asks for a recipe name, copies the entry
into the workflows folder, where recipes live, and opens the copy in Design so
it can be edited, saved and run. Planned entries come last, under **Upcoming**,
and show what they are waiting for, with no button to open or copy them.

After **Start from Library** the copy button reads **Copy and run**, and the
copy opens on Run.

With a server that lists your recipes, **Yours** comes first. It is the list
that **Open yours** shows on the start screen, with the same question before
unsaved changes are dropped and the same greyed rows while a run is active.
While one of them opens, the Library's other buttons wait too.

The name field of each name dialog (Blank, the copy dialog, **New recipe**)
takes the keyboard as the dialog opens. A field's error shows only once
something is typed in it. A name that only its capitals break gets the
lowercase name to use, such as "Use lowercase: test-run".

Each ready recipe's text is in `workflow-engine/library/`.
[The Library rows](#the-library-rows) lists them, with the drift checks that keep
the stub's and the engine's copies the same.

The Library sorts entries by their `library/<name>` id, so the titles are not
always in alphabetical order. Ready entries come first, then planned ones.

On a server that can run a Library recipe as it ships, an opened ready entry has
**Run**. It takes the recipe to the Run view with its goal and params, with no
copy. It asks for trust only when the recipe has a `run` check or a
`typed_input` stage, or the project has tool configuration files. A finished
Library run stays on Run until you leave Run. The Runs place does not list
Library runs. A Library run refused for trust is asked for again from the
Library entry.

Every rule of the Library: [The Library in detail](#the-library-in-detail).

### The Design view

The Design view draws the recipe and lets you change it.

- The left column has **Add agent-1** (it names the next free stage) and the
  Components tray. Press Enter on an agent to add a stage at the end, or drag
  it onto the drawing.
- The drawing shows the intent card, then one card per stage in run order.
- The side column has **YAML**, the file text you can type over, and
  **Properties**, the fields of the card you picked.
- The floor bar has **Undo**, **Redo**, the flow-check pill and **Fit**.
- The page header has **Save**, the saved or unsaved state, and **Run**.

Every rule of this view: [The Design view in detail](#the-design-view-in-detail).

### The Run view

The Run view follows one run of the saved recipe.

- **Run** in the page header opens the **Goal** box and a box for each other
  param. The **Run** in that panel starts the run.
- Each card shows its stage's state and latest output. The **Agent view** at
  the side shows one stage.
- The floor bar counts the stages that passed and opens the declared checks.
- While a run is active, **Stop run** takes the place of **Run**.
- Closing the page stops the reading, not the run.

Every rule of this view: [The Run view in detail](#the-run-view-in-detail).

### The Runs place

**Runs** in the top bar lists the past runs of the open recipe, newest first.

- Each row has the state, the start time, the id, the goal and **Open**.
- **Open** draws the run's floor, as the Run view does. **All runs** goes back.
- **Details** give the run id, the harness, the times, the exit code and the
  checks. A server that keeps params also gives the params of the run.
- **Resume** starts a halted run again as a new run, on a server that serves
  `resumeRun`.

Every rule of this place: [The Runs place in detail](#the-runs-place-in-detail).

### Theme

The page uses a warm paper palette in light mode and deep violet surfaces on
a near-black ground in dark mode. Both use Outfit for text, JetBrains Mono for
code and small labels, and a violet accent. Every button is a pill: filled for
the main action of a view, outlined for the rest. A row of the components tray
is a card rather than a control, so it keeps the card radius.

**Theme: light** / **Theme: dark** in the top bar switches the mode. The first
visit follows the system setting. A press saves the mode in this browser. Text
meets WCAG 2 AA in both modes.

Every rule of the theme: [Theme in detail](#theme-in-detail).

---

## For contributors

### Layout

One `package.json` serves the whole folder.

| Folder          | What it holds                                                                             |
| --------------- | ----------------------------------------------------------------------------------------- |
| `src/`          | The page (see the next table)                                                             |
| `api/`          | The HTTP API contract (`openapi.yaml`), its test, the Library table and the shared corpus |
| `stub-api/`     | A TypeScript stub server for the contract, for local development and tests                |
| `e2e/`          | Playwright tests, the screenshot capture and the committed PNGs                           |
| `scripts/`      | Scripts that run the page against the real server                                         |
| `test-support/` | Tests that scan the whole source: purity, contrast and contract checks                    |

In `e2e/`, `tests/` holds the Playwright tests and `editing/` the ones that save
to the stub. `capture/` is the screenshot capture, `support/` the shared page
objects and helpers, `real/` the workflow that the real-server cases run, and `screenshots/` the committed PNGs. In `scripts/`,
`dev-real.sh` and `e2e-real.sh` share their setup through `real-server.sh`. In
`api/`, the Library table is `library.json` and the corpus is `corpus/`.

The folders of `src/`:

| Folder                           | What it does                                                            |
| -------------------------------- | ----------------------------------------------------------------------- |
| `graph/`                         | Turns a workflow into nodes and edges. Does no IO.                      |
| `api/`                           | The typed client of the API, and the reading of `capabilities`          |
| `launch/`, `workflow/`           | Open the session and load the workflow                                  |
| `canvas/`, `canvas-parts/`       | Draw the workflow                                                       |
| `design-view/`                   | The Design view                                                         |
| `designer-view/`                 | The panels of the Design view                                           |
| `designer/`                      | The editing core of the Design view                                     |
| `code-pane/`                     | The text of the file beside the drawing                                 |
| `run-view/`                      | Starts a run and shows it                                               |
| `execution/`                     | The run floor                                                           |
| `execution/core/`, `run-client/` | Follow a run through its events. Do no IO.                              |
| `runs-view/`                     | The Runs place                                                          |
| `library-view/`                  | Lists, previews and copies shipped workflows, and the New recipe wizard |
| `start-view/`                    | The start screen                                                        |
| `chrome/`, `theme/`              | The top bar, the page header and the theme                              |
| `next-ui/`                       | The page's HTTP calls and the data the views share                      |
| `test-support/`                  | Fakes and fixtures for the unit tests                                   |

A run is followed through its events, a long poll the server may hold open for
20 seconds. A call that fails is tried again after a second, doubling to 16,
until eight in a row have failed. A 401 ends the following at once. A start that
finds a run already active follows that run. Every run call takes a signal, and
every call ends on its own: after 15 seconds, 30 for one long poll, or 120
seconds for the launch code trade (see **The launch code trade** below). So a
server that never answers cannot hold the tab. A failure counts only for the run
it belongs to.

### Commands

From the repo root, `make canvas` runs install, lint, typecheck, unit tests,
build and end-to-end tests in order (`make help` lists the individual
`canvas-*` targets). It skips two CI checks: the Node 26 leg and the
committed-screenshots check (`npm run screenshots`, which is OS and font
sensitive). The e2e server uses port 4173, so only one run fits on a host at a
time.

Run from this folder with Node 24.15 or later (`.nvmrc` selects 24):

```bash
npm ci
npm run dev         # Vite dev server on http://127.0.0.1:5173, /api goes to WC_API_TARGET or the stub
npm run dev:stub    # The stub and the Vite dev server together; Ctrl+C stops both
npm run dev:real <konductor>  # `flow view` on a temporary project and the Vite dev server against it (see below)
npm run build       # production build into dist/
npm run lint        # ESLint and Prettier check
npm run typecheck
npm test            # Vitest: UI, API contract and stub API
npm run api:lint    # Only the API contract test
npm run stub        # The stub API on http://127.0.0.1:5174
npm run test:stub   # Only the stub API tests
npm run test:e2e    # Playwright, headless Chromium, against the stub or WC_API_TARGET
scripts/e2e-real.sh <konductor>  # Playwright against `flow view` with a stand-in kiro-cli (see below)
npm run screenshots # Regenerate e2e/screenshots/*.png
```

`dev:stub` and `dev:real` open on the start screen, with the sample recipe `hello`
to keep. **Blank** there, or Library > New recipe > Blank, makes a blank one.

### API contract

`api/openapi.yaml` is the OpenAPI 3.1 description of the HTTP API that the
canvas calls. It covers these operations:

| Method and path                            | `operationId`         | What it does                            |
| ------------------------------------------ | --------------------- | --------------------------------------- |
| `POST /api/session`                        | `createSession`       | Exchange the launch code for a token    |
| `GET /api/workflow`                        | `getWorkflow`         | Load a workflow                         |
| `PUT /api/workflow`                        | `saveWorkflow`        | Save a workflow                         |
| `POST /api/workflow/open`                  | `openWorkflow`        | Open a project or user workflow         |
| `GET /api/workflows`                       | `listWorkflows`       | List the project and user workflows     |
| `POST /api/workflows`                      | `createWorkflow`      | Create a workflow and open it           |
| `GET /api/library`                         | `listLibrary`         | List shipped workflows                  |
| `GET /api/library/{name}`                  | `getLibraryWorkflow`  | Open a shipped workflow read-only       |
| `POST /api/library/{name}/copy`            | `copyLibraryWorkflow` | Copy a shipped workflow                 |
| `GET /api/agents`                          | `listAgents`          | List the agents a stage may name        |
| `POST /api/validate`                       | `checkWorkflow`       | Check workflow text and report problems |
| `POST /api/run`                            | `startRun`            | Start a run                             |
| `GET /api/runs`                            | `listRuns`            | List the past runs, newest first        |
| `GET /api/runs/{id}`                       | `getRun`              | Get the status of a run                 |
| `GET /api/runs/{id}/events`                | `getRunEvents`        | Follow the events of a run              |
| `GET /api/runs/{id}/workflow`              | `getRunWorkflow`      | Get the workflow a run used             |
| `POST /api/runs/{id}/stop`                 | `stopRun`             | Ask a run to stop                       |
| `GET /api/runs/{id}/stages/{stage}/output` | `getStageOutput`      | Read what a stage's session gave back   |
| `POST /api/runs/{id}/resume`               | `resumeRun`           | Resume a halted run as a new run        |
| `POST /api/runs/{id}/stages/{stage}/input` | `sendStageInput`      | Send a typed message to a running stage |

A workflow in this version has a `format`, a `version`, an `intent` with an
`outcome` and optional `accept` checks, optional `params`, and `stages`.
`params.goal` declares the goal and the other params declare named run inputs.
An agent stage has a `name`, an `agent`, optional `outcome`, optional `prompt` or
`prompt_file`, optional `outputs`, and optional `done_when` check ids. A gate stage has a `name`, a gate key (`human_review`
or `human_input`), optional `outcome` and `outputs`, and for `human_review` the loop keys. A stage
outcome is one line of 1 to 300 characters saying what the stage should
produce. A prompt can refer to a run param or to an output of an earlier stage.
Each stage of a parsed view also has a
`kind` (`agent`, `human_review` or `human_input`) and a `range`, the lines of the
text it takes up, so a client can draw a stage and mark its lines without
reading YAML. `GET /api/workflow` also returns `stage_fields`: for each kind of
stage, the keys a person may edit, with their type, whether they are required
and their limits, so a form can be built from data. The file also holds what a
backend needs to implement the calls: the accepted workflow text, the checks
that make a text invalid, the list of diagnostic codes, how a file that is not
a plain file is handled, and what a run does stage by stage. A client follows a
run by polling `GET /api/runs/{id}`, or with the long poll of
`GET /api/runs/{id}/events`: numbered events for stage changes, the end of the
run and console lines. A client resumes from the last number it read. Console
lines are live only: the server keeps at most the last 1000 of a run, while the
run is active and for up to 60 seconds after `run_finished` (for at most 4 finished
runs), and never stores them.
`GET /api/runs` lists the runs of the workflow, newest first, with each run's
start and end time, harness, status and goal (cut to the goal limit, with
`goal_truncated` saying so).
`GET /api/runs/{id}` gives the whole goal and every param value the run started with as
`params`; the list gives neither in full. The session response also says which
server it is: `konductor_version`, the `capabilities` it supports (the
`operationId` of each operation, which is not renamed within an API major
version) and its `limits` (text bytes, stages, outcome, prompt and goal
lengths). The page reads `capabilities` and greys what a server does not serve
(see [The Library in detail](#the-library-in-detail)). It does not read the
version or the limits. The format itself is described in
[`docs/design/workflows-spec.md`](../docs/design/workflows-spec.md).

A run uses the `kiro-cli` or `claude` harness, or `fake` in tests. A stage
passes on evidence, not on the exit status of its session, and a blocked stage
carries a `reason`. Each run reports the state of every declared check by id.
Only one run is active per workspace, whichever process started it.
`POST /api/run` answers `trust_required` for a workflow that is not trusted,
with the command that the user runs in a terminal. The contract has no call
that grants trust, and a save that changes the workflow's bytes ends its trust.
Every workflow document carries the read-only booleans `trusted` and
`can_ask_trust` (contract 1.39.0): hints for whether a Run needs a trust
question and whether `flow view` can ask it now.
`konductor flow view` can ask a person at its terminal when a Run needs trust, so
`POST /api/run` can take up to 12 seconds to answer, and `trust_pending` and
`trust_declined` are the codes for a question that is open and one that was
answered no. The question shows the text of the workflow, and a yes trusts that
text: the goal and params of each Run are not part of it, so a later Run of the
same bytes with another goal asks nothing. A question over 200 rows plus the
closing three lines, or 16 KiB, is not asked.

The contract is the one source of truth for the API. Every server of the API
follows it, so a change to the API starts as a change to this file. Responses
may gain fields without a new version, so clients ignore fields they do not
know, and requests with a field the contract does not name are refused.

`npm run api:lint` checks the file. The test in `api/openapi.test.ts`:

- parses the file and validates it against the OpenAPI 3.1 specification,
  including that every `$ref` resolves;
- checks that the operations are exactly the ones above, that each has an
  `operationId` and a `summary`, that every request and response body has an
  example, and that every response declares the `X-Konductor-Api` header;
- checks that every error response uses the one `Error` schema, that each error
  example has a code that fits its status, and that the diagnostic codes in the
  schema and in the description are the same;
- checks that request schemas refuse unknown fields and response schemas do not;
- validates every example, including the ones inside schemas, against its schema;
- checks that the examples agree with the rules in the contract: a hash is the
  SHA-256 of its text, a view is its text read as YAML (with each stage's kind
  and lines worked out by a second reader), a diagnostic that names
  a key points at that key, the counts of a check add up, and a run's stages
  follow its status;
- checks that the session example lists every `operationId` as a capability
  and reports the limits that the rest of the file states, and that each pinned
  `operationId` is still there, so a rename fails;
- checks the format rules that a schema can hold: a version is `X.Y.Z`, a path
  follows the specification's path rule (no empty, `.` or `..` segment, no `\`,
  no drive letter, no control character), and a check has exactly one of `file`
  and `run`.

CI runs it on each pull request, and `npm test` includes it.

### Creating a workflow

`POST /api/workflows` writes `<name>.yml` in the project's workflow folder,
whatever folder the root came from, and makes it the root of this session, as a
Library copy does. A session with no project folder answers 409 `no_project`.
The new file starts untrusted unless these exact bytes were confirmed under
this name before. The body carries the `name` and the `text` to write, both required.
The text is held to the rules of a save: it must pass the same check as
`POST /api/validate` with no errors, a `name` key in it must equal the `name`
asked for, and it is refused with the same 413 and the same 422
`invalid_workflow` diagnostics. The check does not require the agents the text
names to be installed, so a server with an empty agent catalog still creates.

The refusals come in this order: the body, the text, a session with no project
folder (409 `no_project`), a name the folder already
has (409 `conflict`, never overwritten), and a run active anywhere in the
workspace (409 `already_running`, which names that run). Each one writes no
file and leaves the root where it was. If a create gets no reply, a 408, 429
or 5xx, or an unreadable 200 response, the page reads `GET /api/workflow` and
opens the new workflow only when the root is the name it asked for with the
text it sent; anything else blocks editing and running until the page is
reloaded, exactly as a Library copy does.

### Your workflows

The session names its project folder in `project_root`, with the home folder
written as `~`, and leaves it out when it has none. `GET /api/workflows` lists
the workflows of `<project>/.konductor/workflows/` and `~/.konductor/workflows/`
by `name`, `scope` (`project` or `user`) and `path`, each name once: the
project file wins, as a bare name opens it. The shipped workflows stay in
`GET /api/library`. A session with no project folder lists and opens from the
user folder only. Each folder is read up to its first 512 entries.

`POST /api/workflow/open` takes a bare `name`, finds it with that same lookup
and makes it the session root, writing nothing. A save then writes that file.
A path or a `library/` id is 400 `bad_name`, a name neither folder has is 404
`not_found`, and a run active anywhere in the workspace is 409
`already_running`, as for a create. The stub serves a user folder of its own
and names `~/projects/demo` as its project. In the stub an opened workflow needs
trust, unless it is the root the stub started on. The real server asks it of a
user workflow only when the workflow has a `run` check or the repo has tool
configuration files.

### Stub API

`stub-api/` serves the calls of `api/openapi.yaml` from memory, so the UI
and the real backend can be built against the same contract. It is a local
development and test stub with no real auth: the launch code and the session
token only exercise the session flow. It listens on `127.0.0.1` only and keeps
nothing on disk, so a restart brings back the sample data.

```bash
npm run stub
# Workflow canvas stub API (local development only, no real auth)
# Listening on http://127.0.0.1:5174
# The stub serves no page. With `npm run dev` running, open:
# http://127.0.0.1:5173/#<launch code>
```

The launch code is new each time and works once, within 60 seconds of the
moment the stub starts listening. A used address is dead: start `flow view`
again and open the address it prints (the stub stands in for `flow view` and
prints one each time it starts).
`POST /api/session` trades the code for the token that the other calls send as
`Authorization: Bearer <token>`. `STUB_PORT` sets the port (a whole number from 1 to 65535; anything else stops the command
with a one-line error). `STUB_LAUNCH_CODE` sets the code, for tests only: it can be
weaker than the contract asks.

The contract has the code work once, and the page copes: it keeps the session in
the storage of its tab, so a reload resumes without the code (see
[The canvas](#the-canvas)). The stub of `npm run dev:stub` (it gets
`--with-dev-server`) still takes the code again, with no time limit, and gives
the same token, so opening the printed address twice is not a dead end. Set
`STUB_STRICT=1` (for example `STUB_STRICT=1 npm run dev:stub`) to make it follow
the contract: the code works once, within 60 seconds. `npm run stub` on its own
and the stub that Playwright starts always follow the contract.

The data is a workflow of keys this build reads, and the `kiro-cli` harness.
It is a `hello` workflow with an `accept` check, a `goal` param, a
`draft` stage (`k-developer`) and a `review` stage (`k-quality-assurance`). A
saved change lasts until the stub stops. `GET /api/agents` lists the same
eight agents that the Design view offers. The stub reads no files, so for a
`prompt_file` it checks only the path rules: it accepts a path to a file that
does not exist. It renders no stage prompt either, so it does not refuse a
rendered prompt over 102400 bytes, or over 94208 in a loop body, with the 422
`bad_params` of the real server. A run is faked and calls no agent: its stages run for 3 seconds
each, one after the other, each prints two scripted console lines, and all of
them pass. `GET /api/runs` lists the runs it played since it started. It runs
one run at a time and
never fails a stage.

`STUB_NO_ROOT=1` starts the session with no workflow open, as `konductor flow view` with no name does: the session has no
`root`, and the calls that need one answer 409 `no_workflow_open` until `POST /api/workflow/open` or a create makes one.
The page then opens on its start screen, which has no recipe to keep editing and lists the recipes to open. The two
Library choices wait for a recipe, because the Library opens beside one.

`STUB_WORKFLOW` picks the workflow of the session, to show the other answers of
`POST /api/run`. `untrusted` refuses a run with `trust_required`. `pending`
has a trust question open in the terminal, so a run answers `trust_pending`.
`declined` had its question answered no, so a run answers `trust_declined`.
`blocked`
ends a run with a blocked stage and its `reason`, and the stage after it stays
`pending`. `busy` has a run that another program started, so a run answers
`already_running` with its id. `hello`, the default, passes. The stub has no
real trust record: `untrusted`, `pending` and `declined` stay untrusted,
because the canvas cannot grant
trust. The other workflows begin trusted, and a save that changes a workflow's
bytes makes the next run answer `trust_required`, until a save puts the bytes
back. A name that is not one of these stops the command with a one-line
error.

`STUB_WORKFLOW=gated` serves a workflow that writes a draft, waits for a person to review it and then wraps up. A gate waits
for an answer, and the stub keeps the wait of 60 minutes on its own clock. To see it, start the stub with
`STUB_WORKFLOW=gated npm run stub`, start a run with `POST /api/run`, read the run until the stage `approve` is
`waiting`, and answer it with `POST /api/runs/{id}/stages/approve/answer` and `{ "decision": "approve" }`.

`STUB_BUILD=7` makes the stub a build at slice 7, as a binary built with the engine's `preview-slice-7` feature is: it
takes the keys of slice 7, `uses` and `with`, and skips those of slices 3b and 6. It has no rules of its own for those
keys: it leaves a `uses` stage out of the view and checks nothing of `uses`, or of `with` on an agent stage.
`npm run stub` and the stub's vitest suite read it, and Playwright always starts its stub with `STUB_BUILD=7`. A stub of
a release names those keys and does not read them. A value other than `7` stops the command with a one-line error, and
an empty one counts as unset.

`STUB_WITHOUT` takes operations out of the `capabilities` of the session, as a
comma separated list of `operationId`s, to show the page against a server that
serves less than this contract does. The stub still answers the routes; only
the list changes, and the page calls nothing that is not on it. It prints the
names it left out when it starts. A value that is not a list of `operationId`s
stops the command with a one-line error. See
[Run the page against the Rust server](#run-the-page-against-the-rust-server)
for what the page shows for each.

A stage of a faked run that has passed or is blocked keeps a scripted output,
a `prompt` record and one or two more, which `getStageOutput` reads by offset
as the real server does, and its runs give `output_bytes` for each stage that
kept one. A stopped stage keeps none.

#### The Library rows

Each ready recipe is ported from an SOP in `agent-sops/`. Its text is a file in
`workflow-engine/library/`, and a stub module embeds that text the way the
engine embeds it in its binary. A drift test fails when the two copies differ,
so edit the file and copy it across in the same change.

| Recipe                                       | Text                                                                                                          | Stub copy                                                   | Drift test                           |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------ |
| `library/k-adversarial-pull-request-review`  | [`k-adversarial-pull-request-review.yml`](../workflow-engine/library/k-adversarial-pull-request-review.yml)   | `stub-api/core/library-review.ts`                           | `library-review.test.ts`             |
| `library/k-code-review-workflow`             | [`k-code-review-workflow.yml`](../workflow-engine/library/k-code-review-workflow.yml)                         | `stub-api/core/library-code-review-workflow.ts`             | `library-analysis-ports.test.ts`     |
| `library/k-codebase-analysis`                | [`k-codebase-analysis.yml`](../workflow-engine/library/k-codebase-analysis.yml)                               | `stub-api/core/library-codebase-analysis.ts`                | `library-analysis-ports.test.ts`     |
| `library/k-comprehensive-search`             | [`k-comprehensive-search.yml`](../workflow-engine/library/k-comprehensive-search.yml)                         | `stub-api/core/library-comprehensive-search.ts`             | `library-search-ports.test.ts`       |
| `library/k-context-gathering`                | [`k-context-gathering.yml`](../workflow-engine/library/k-context-gathering.yml)                               | `stub-api/core/library-context-gathering.ts`                | `library-search-ports.test.ts`       |
| `library/k-plan`                             | [`k-plan.yml`](../workflow-engine/library/k-plan.yml)                                                         | `stub-api/core/library-plan.ts`                             | `library-plan.test.ts`               |
| `library/k-pre-cr-critique`                  | [`k-pre-cr-critique.yml`](../workflow-engine/library/k-pre-cr-critique.yml)                                   | `stub-api/core/library-pre-cr-critique.ts`                  | `library-critique-port.test.ts`      |
| `library/k-principal-engineer-design-review` | [`k-principal-engineer-design-review.yml`](../workflow-engine/library/k-principal-engineer-design-review.yml) | `stub-api/core/library-principal-engineer-design-review.ts` | `library-design-review-port.test.ts` |
| `library/k-test-coverage-review`             | [`k-test-coverage-review.yml`](../workflow-engine/library/k-test-coverage-review.yml)                         | `stub-api/core/library-test-coverage-review.ts`             | `library-coverage-port.test.ts`      |
| `library/k-verify`                           | [`k-verify.yml`](../workflow-engine/library/k-verify.yml)                                                     | `stub-api/core/library-verify.ts`                           | `library-verify.test.ts`             |

The drift tests are in `stub-api/core/`. `library/k-code-cleanup` is listed under
**Upcoming**. It edits source, and a run cannot be limited to the files it may
change, so it does not run.

What some recipes do:

- **Review recipes.** Each review stage of `k-adversarial-pull-request-review`
  names the review skill it loads, in its prompt, because the format has no key
  for a skill. `k-code-review-workflow` names the review skill it loads per file
  category the same way. It leaves its own adversarial step to whoever runs that
  recipe next, and writes the inputs for it to a handoff file.
- **`k-codebase-analysis`** writes each section to its own file and assembles
  them into one report at the end.
- **`k-verify`** has `run` checks. Each one greps a one-line status file the
  stage wrote about its own work, so the gate holds the build, test or lint
  status the stage reported. A reported failure skips the later checks and halts
  the run at the evidence stage, after the evidence report is written. It runs
  the checkout's own build, test and lint scripts, so it is for a checkout you
  trust. Nothing in the recipe runs a build, a test or a linter itself:
  re-running the command a stage recorded would mean executing a command that
  stage chose.
- **`k-test-coverage-review`** has a required `e2e_planning` param that takes
  the SOP's two scope flags as one answer. It plans end-to-end and security
  tests only on `plan`. `skip` takes the SOP's declined path: no tests are
  planned, the security findings read NOT EVALUATED, and the report still runs.
  The answer is read trimmed and in any case, and any other word stops the run at
  its first stage, before the analysis. The run cannot tell who gave the answer,
  so it is the caller's claim about the user's answer. `dry_run` set to `true`
  also stops the run at the confirm stage.
- **`k-principal-engineer-design-review`** never edits the document it is
  given: round 1 copies it to `pe-review/revised-doc.md`, and every round
  reviews and corrects that copy. The SOP's loop of at most five rounds is five
  round stages, so a run that no check halts starts all nine sessions. A round
  after the loop has ended writes only `Round status: skipped (<why>)` and still
  shows as passed. A missing document, a document or `output_file` under
  `pe-review/`, a document equal to `output_file`, a quality score under 3, and
  a score under 3 after a round's corrections each halt the run; there is no
  override. An architectural CRITICAL from round 2 on ends the loop, and the
  report says FUNDAMENTAL REDESIGN REQUIRED. The review runs single-voice, with
  no deliberation panel.

The stub and the engine each hold their own table of the Library's rows.
[`api/library.json`](api/library.json) is the stub's table written out in name
order, and both sides are held to it: `stub-api/core/library-parity.test.ts`
checks it against what the stub serves, and the engine checks it against the
table built into its binary (`workflow-engine/adapters/src/shipped.rs`). A row
added, renamed or reworded on one side alone fails one of the two suites. The
file carries the status the stub declares, and the engine's test does not
compare status to it: a built-in row with a text is ready only once the build
can read every key of that text. What it holds instead is that a row the stub
calls ready has a text, and a row it calls planned has none and gives the same
reason.

#### Run the page against the stub

Run `npm run dev:stub`. It starts the stub and `npm run dev` together, and
Ctrl+C stops both. Or start the stub in one terminal and `npm run dev` in
another. Then open the address that the stub prints. The dev server forwards
`/api` to the stub (`vite.config.ts`), so the page and the API share one
origin. The stub sends no CORS headers and accepts only its own `Origin`, so
the proxy swaps the page's `Origin` (`http://127.0.0.1:5173` or
`http://localhost:5173`) for the stub's. Any other `Origin`, or none, goes
through unchanged and the stub refuses a POST or PUT with a 403, so a page on
another origin cannot use the dev server to call the API. The page reads the
launch code from the address (`#<launch code>`), removes it from the address
bar, trades it for a token with `POST /api/session` and loads the workflow with
`GET /api/workflow`. The token is kept in the session storage of the tab, so a
reload resumes; see [The canvas](#the-canvas). To try the calls by hand, send the `Origin` of the page:

```bash
curl -s -X POST http://127.0.0.1:5173/api/session \
  -H 'Origin: http://127.0.0.1:5173' \
  -H 'Content-Type: application/json' -d '{"code":"<launch code>"}'
```

The launcher sends SIGTERM to the other command when one exits, and SIGKILL
to a command that is still running 5 seconds later. If the launcher itself is
killed with SIGKILL, the stub and Vite may keep running; stop them yourself.

### Choose the API backend

The page always calls the relative `/api`. Only the proxy target changes, and
one variable sets it: `WC_API_TARGET`, an origin such as
`http://127.0.0.1:8080`. When it is unset, the target is the stub. A bad value
(not an http or https origin, or one with a path) stops the command that needs
it (`dev`, `preview`, `test:e2e`, `screenshots`) with a one-line error that
hides any user, password or query in the value. `build` and `npm test` never
read it, so a mistyped value in your shell cannot fail them (the tests of the
Playwright config set it themselves). `stub-api/target.ts` is the only place
that reads it.

- Stubbed dev: `npm run dev:stub`
- Real dev: `npm run dev:real <path to konductor>`, or `WC_API_TARGET=http://127.0.0.1:8080 npm run dev`
- Stubbed e2e: `npm run test:e2e`
- Real e2e: `WC_API_TARGET=http://127.0.0.1:8080 npm run test:e2e`

`dev:stub` ignores `WC_API_TARGET`, since it starts the stub. For real e2e,
Playwright does not start the stub, so start the real server first with the
launch code `e2e-launch-code-0123456789`, and run the tests within 60 seconds
of it listening. The launch code works once, so restart the server before each run;
a second run against the same server fails with a 401.

#### Run the page against the Rust server

`konductor flow view [<name>]` is the real server. It prints a launch address, `http://127.0.0.1:<port>/#<code>`, and
serves the page from the folder named by `KONDUCTOR_CANVAS_DIR` (build it with `npm run build`, which makes `dist/`).
To use the dev server or the e2e tests with it, give the origin to `WC_API_TARGET`. Start `flow view` from a project
that has the workflow, a folder with `.konductor/workflows/hello.yml`:

```bash
npm run build                   # in workflow-canvas/
cd /path/to/a/project/that/has/hello
KONDUCTOR_CANVAS_DIR=/path/to/workflow-canvas/dist konductor flow view hello --harness claude
# in another terminal, in workflow-canvas/:
WC_API_TARGET=http://127.0.0.1:<port> npm run dev
```

On a remote host, give `flow view` a port with `--port <n>` and tunnel it: see "On a remote host" in `cli/README.md`.
Open `http://127.0.0.1:5173/#<code>` with the code that `flow view` printed. The code works once, for 60 seconds. A
workflow that you save with changes is not trusted again, so a run needs either a `y` in the `flow view` terminal when
Run asks or `konductor flow trust <name>` before it, and the canvas names both ways. For tests, `--harness fake` with `KONDUCTOR_FAKE_SCRIPT` replays scripted replies, and then
`KONDUCTOR_LAUNCH_CODE` sets the launch code, as `STUB_LAUNCH_CODE` does for the stub. The e2e tests need the code
`e2e-launch-code-0123456789` and a trusted workflow, so run `konductor flow trust <name> --yes` first.

To reach `flow view` on another machine, forward its port over SSH with the loopback address on both ends and the same
port number: `ssh -L 127.0.0.1:<port>:127.0.0.1:<port> <host>`. Never add `-g` or bind the forward to `0.0.0.0`.
Anyone who can reach the forwarded port and holds the token can start runs and type messages to a stage that takes
typed input. The server checks that `Host` names its own port, so a forward to another local port is answered
`forbidden_host`.

`npm run dev:real <path to konductor>` does those steps for you, on the temporary project that `scripts/e2e-real.sh`
uses (see below). It builds `dist/` once if `dist/index.html` is missing, because `flow view` will not start without it;
after that Vite serves the page you work on, so it does not build again. It starts `flow view hello --harness kiro-cli`
with the stand-in `kiro-cli`, then `npm run dev` with `WC_API_TARGET` set to the server, and prints the address to
open, with the launch code. Open it within 60 seconds; for a new code, stop with Ctrl+C and start again. Ctrl+C stops
both servers and removes the project. The setup it shares with `scripts/e2e-real.sh` is in `scripts/real-server.sh`.

A read of a run that says `running` while its owner is dead settles the run: the server ends the session that the run
recorded, and on Linux the processes that still carry its marker and are in the recorded group, and then the run reads
`halted`. A marked process that left the group is listed in the log and not ended, and the list is shown once. The server holds the
lock that every start and every other settle takes while it does that, and a process that ignores the terminate signal
makes it wait for the grace period (2 seconds) and then the kill: up to about 4 seconds, and about 8 when the process group is
stubborn too. What the sweep did (the processes it ended, one that could not be ended, and how many processes of yours
could not be read) is written to the standard error of the server, because the run only reads `halted`.

To run the HTTP tests of the stub against the real server, set `WC_SERVER_BIN` to the `konductor` binary:

```bash
WC_SERVER_BIN=/path/to/konductor npx vitest run stub-api
```

The gate cases of the suite give the fake harness an entry that defers each gate to the route, and moving time waits for a
run that waits for a person.

Build the binary with the `preview-slice-7` feature (`cargo build --features preview-slice-7` in `cli/konductor-rs`, as the
real-server workflow does), so that it is a build at slice 7. The stub of the suite is at the slice of a release unless
`STUB_BUILD=7` is set. A case that names a stub build runs on the stub only: against the real server it is skipped,
because the binary's build is the one it was built with.

The real-server suite needs the `flock(1)` program on the host, which the clock of the tests uses to see that the server
has given the workspace lock back. Linux has it, and a stock macOS does not.

CI runs this on each pull request that changes `workflow-canvas/`, `workflow-engine/` or `cli/`, in
`.github/workflows/workflow-canvas-real-server.yml`: it builds the binary, runs `npm run test:stub` with the variable
set, and then runs the end-to-end tests against the same binary with `scripts/e2e-real.sh` (see below).

Each test then starts `flow view` on a temporary project with the sample workflow, its prompt files and a fake harness.
The fixtures of the stub are put into the real server: an `untrusted` root has no trust record, a `busy` one has a
process that holds the workspace lock, a blocked stage is a fake reply that ends it badly, and a missing harness is
one that is not on the `PATH`. A root with no file starts with a placeholder that the test removes once the server is
up, because `flow view` of a name with no file is a usage error. Run it with `TMPDIR` set to a folder outside your home
folder, since a scratch project there can see the agent files of the home folder above it. Of the 1561 tests, 1482 pass
and 79 are skipped (`stub-api/test-support/real-server-skips.ts` names each opt-in skip and why). Of the tests that run on the
real server because the fake script writes the files a stage declares and a stage can be made to fail a check, two are
negative checks (an output that the stage does not declare, and one that is only on the prototype): they pass when
nothing is blocked, and the others show the server judging the files and the checks. A test that follows a run
starts it with `useStub({ hold: true })`: the real server holds the first stage of its fake script on a pipe until
`release()` writes to it, so the test does not depend on how fast the fake harness ends a run, and the stub ignores
the option. `stub-api/test-support/real-server-skips.ts` names each skip and its reason: a case that reads the stub's clock, ids or
start times, expects the stub's harness `kiro-cli`, compares message prose or the launch window, asks for `/` to be a 404
(the real server serves the page there), gives the stub a library table of its own or starts it without an operation or an
agent, which a binary cannot take, pins the 60 second keep time of console lines, which the Rust tests pin with a clock
they move, or moves the stub clock by an hour to reach the end of the wait of a gate, which the real server times on its
own clock. The server answers all 21 operations of the contract, and
`capabilities` lists them all. Without the variable all 1561 run on the stub.

The page reads that list and greys what the server has not got, rather than showing the server's own 404 sentence,
"There is no such path.", to a person who has no idea what a path is. The Library and **New recipe** are covered in
[The Library in detail](#the-library-in-detail) below. Without `getRunEvents` the Run view follows the run by reading
`GET /api/runs/{id}` instead, about once a second, until the run passes or halts: each stage shows the state the run
reports, the progress strip says where the run is and how it ended, and **Run** comes back once it has. The one thing
missing is the output of a stage, which `getRun` does not carry, and the view says so once: "This version of Konductor
does not report the output of a stage. The state of each stage is read again while the run goes on.", with the Agent
view's output box saying the same where the lines would be. A run opened from the Runs place is read the same way, so
its stages show their states rather than reading as a run that reported nothing. There is no banner saying the run is
no longer followed and no **Follow again** button that cannot work; a server that stops answering gives the same
`failed` state and the same **Follow again** as the event follower does.

To see any of that against the stub, start it with `STUB_WITHOUT` set to the operations its session should leave out.
The routes stay, so the stub still answers them; only the list changes, and a page that reads the list calls none of
them:

```bash
STUB_WITHOUT=listLibrary,getLibraryWorkflow,copyLibraryWorkflow,createWorkflow,getRunEvents npm run dev:stub
```

Playwright passes the variable through to the stub it starts, so the same setting works for an e2e run.
`e2e/tests/capabilities.spec.ts` does not need it: it answers `POST /api/session` with the run's own session minus the
operations under test, so it covers the greyed state against the stub and against a real server alike, axe in both
themes included. `e2e/tests/server-capabilities.spec.ts` takes the other side: it answers with the session exactly as
the server sent it, so the list a server really reports is read by a test and not only by a person at a browser.
`test-support/e2e-contract-operations.test.ts` keeps the list those specs build a session from equal to the
`operationId`s of `api/openapi.yaml`.

#### The shared corpus

`api/corpus/` holds workflow files, `<case>.yml`, with the diagnostics and the view that a check must give, in
`<case>.json`. The messages are left out, because each loader words its own. The stub's tests
(`stub-api/core/corpus.test.ts`) and the Rust loader's tests (`workflow-engine/adapters/tests/corpus.rs`) read the
same folder, so a difference between the two loaders fails a test, except for the cases that the Rust test lists in
`KNOWN_DIVERGENCES`. For those, `<case>.json` holds the stub's answer and `<case>.rust.json` the Rust loader's, and
each test keeps checking its own side. The files also have to match each other: a `.yml` with no `.json` fails.
Every diagnostic code has a case. There is no case with a valid `prompt_file`, because the corpus has no prompt
files. To add one, write the `.yml`, run `UPDATE_CORPUS=1 cargo test -p workflow-adapters --test corpus` in
`workflow-engine/`, and check that the stub agrees. For a listed divergence, write the stub's answer to `<case>.json`.

`scripts/e2e-real.sh <path to konductor>` runs both Playwright projects against the real server. The script's skip list is empty, and the gate cases are switched on separately, as the paragraph below says. It makes a
temporary project with the sample workflow, the gates workflow `e2e/real/gates.yml`, a `review.md` prompt file and Kiro agent files, puts a stand-in `kiro-cli`
first on the `PATH` (it waits two seconds and reports success, so a stage shows `Running`), trusts the workflow, starts
`flow view hello --harness kiro-cli`, and runs Playwright with `WC_API_TARGET` and `WC_LAUNCH_CODE` set from the
printed address, inside the 60 seconds that the code lasts, and with `WC_SCRATCH_PROJECT=1`. The e2e tests read the
launch code from `WC_LAUNCH_CODE` and fall back to the stub's own code. The same tests run with `--harness fake`
against a server started with `KONDUCTOR_LAUNCH_CODE`, but the ones that assert the harness `kiro-cli` or a stage that
is `Running` then fail on purpose, because the fake harness reports `fake` and finishes at once.

A person at each gate is run through the real server by `e2e/editing/zz-real-gates.spec.ts`: a review is approved with a note,
a review is rejected and the run repeats its draft and asks again on pass 2, an input is answered and each question's
file is read from the project, and a run is stopped while it waits. They run the workflow `e2e/real/gates.yml`, which
the script copies to the temporary project and trusts, and they read the files of the gates from the folder that
`WC_REAL_PROJECT` names. The script turns them on with `WC_REAL_GATES=1` only when `flow check gates` takes the file,
which every build of this version does. Against the stub, or a binary that does not read the gate keys, they are left out of the list, not failed.
`WC_REQUIRE_GATES=1` makes a server that does not take the workflow an error instead: the script exits 1 and prints what `flow check gates` said. The real-server workflow sets it.
The stand-in `kiro-cli` is the same one: the agent stages of `gates` wait two seconds and report success, and the gates
wait for the page, which is what the cases check.

The `editing` project (`e2e/editing`) saves over the root workflow. It runs
against the stub, and against a real server only with `WC_SCRATCH_PROJECT=1`,
which says the server's project can be thrown away. Only `scripts/e2e-real.sh`
sets it. With `WC_API_TARGET` set and no `WC_SCRATCH_PROJECT`, the project is
left out of the project list, `--project=editing` fails with "not found", and
the `functional` project runs alone, read-only. The fixture that puts the sample
back between tests does nothing there, and `npm run screenshots` refuses to
start. To run the write specs, unset `WC_API_TARGET`, or use
`scripts/e2e-real.sh`.

The proxy sends the `Origin` of the target in place of the page's own, and
forwards any other `Origin` unchanged. A real server must pass the same Origin
check as the stub (refuse a POST or PUT from any other `Origin`), and the same
`POST /api/session` step from `api/openapi.yaml`, where the launch code is
traded for the token that the other calls send. The e2e and contract tests then
show whether the real server answers as the stub does.

#### Code of the stub

The code is in two parts, so the rules can be tested without a server:

- `core/`: the workflow check, the file store and the run simulator. It does
  no IO and takes its clock as a parameter. A test fails if a core file
  imports anything but its own modules, `yaml` and `createHash`, or reads the
  clock, randomness or the environment.
- `http/`: a thin adapter on `node:http` that checks headers and bodies and
  hands the rest to the core.

`npm run test:stub` runs the tests. Those in `http/` start the stub on a free
port, call it over HTTP and check each reply against the schema of the
contract. They move a fake clock by hand, so none of them waits. A test
compares the error codes, diagnostic codes, limits, patterns and the table of
keys with their slices in the stub with the contract, so a change to one
without the other fails. Another (`http/routes.test.ts`) checks that each
method and path of the contract has exactly one route in `buildRoutes`, which
asks for the token when the contract does, and that the stub serves no route
the contract leaves out.

Playwright starts the stub beside the app (`stub-api/web-servers.ts` holds its
launch code and the server list), so an end-to-end test can call it. Its launch
code works once, as the contract has it. With `WC_API_TARGET` set Playwright
does not start it, and the same tests call that server instead.

### The canvas

`src/graph/` is the core of the canvas. `buildGraph(workflow, harness)` turns
the recipe view into nodes (the intent and one per stage) and edges
(one from each node to the next, from the bottom edge of a node to the top
edge of the next), placed in one column, and marks each stage that no other
stage follows with the mark that says the run ends there (`withStopMarks`). It imports
only its own modules. A test (`test-support/graph-purity.test.ts`) fails if it
imports anything else, or reads a clock, randomness, the environment or the
network, and the stub core is held to the same rule by the same scan
(`test-support/purity.ts`). The scan parses each file as TypeScript, so it
catches an alias such as `const f = fetch`, `XMLHttpRequest`, `WebSocket`,
`sendBeacon`, storage, `import.meta`, animation frames and dynamic imports,
and it ignores a word in a comment or a string. It guards against accidents;
it is not a sandbox. The run core, `src/execution/core/`, is held to it too,
by `test-support/execution-purity.test.ts`: it may import only its own
modules, the graph core and the wire types.

The rest wraps the core, so the rules can be tested without a browser:

- `api/`: `WorkflowApi` is the port with the calls that open a session and
  load, save and check the workflow; `createHttpApi` is its
  adapter over `fetch`. It ignores fields it does not know, refuses a reply
  that breaks the contract, and turns a failed call into an `ApiError` with a
  message fit to show.
  The harness of a session and of a run is a string that is not empty. The
  contract names `kiro-cli`, `claude` and `fake` (tests only) and lets a
  response enum gain values, so the page reads any other name too; an empty or
  missing harness is a bad reply. The page shows it on each stage as it is and
  has no control to pick one.
  `messageOf` (`api/message-of.ts`) is how every alert words a failure, and it
  adds what to do next: for no answer, or a 5xx that is not the API's (the
  answer of a proxy whose server is down), "If it stopped, start `flow view`
  again and open the address it prints."; for the API's 401 (the session is
  gone, as after the server started again), "Start `flow view` again and open
  the address it prints." An address with no launch code gets the same
  instruction. With the stub, which stands in for `flow view`, start the stub
  again.
- `launch/launch-code.ts` and `workflow/` take the launch code from the
  address and load the recipe. `loadWorkflow` never rejects: it returns
  `{ ok: true, workflow }` or `{ ok: false, message }`. `createWorkflowSource`
  starts the first load once, before React renders, because a launch code
  works once and strict mode runs effects twice. Pasting a launch address into
  the open tab does not reload the page: when the fragment is shaped like a
  launch code (16 to 256 characters, no whitespace; the API sets no alphabet)
  the page opens a session with it and changes to the new recipe only if
  that works, and shows its graph afresh. A refused code leaves the recipe on
  the page. A short anchor such as `#top` changes nothing; a longer one is
  offered as a code and refused. When several codes are in flight, the latest
  one that works wins.
- `launch/session-memory.ts` is the port through which the page keeps its
  session (the token and the harness, never the launch code) in the session
  storage of its tab. A load with no code in the address uses it, so a reload
  resumes the open recipe although the code is spent. A code in the address
  that fails (a spent one) falls back to the kept session with a notice that
  says why, and its error is shown as the page's only if that fails too. The
  session of a code in the address is kept as soon as the code opens it, in
  place of a kept one unless a newer one was kept meanwhile, so a first load
  that fails can be retried by a reload. A 401 on the kept token, on any call
  (the server was started again), clears it and tells the user to start
  `flow view` again (an address works once). A pasted code replaces the kept session only once
  the recipe of that code is on the page. Until then its session waits under
  a second key as the pending one, and a reload tries it before the kept
  session, so a pasted address whose first load failed is not lost. A session
  that answers after a newer one was kept is neither kept nor held. A pending
  session that fails to load stays until the server refuses it (a 401) or a
  newer session replaces it. Showing a recipe keeps its session and clears
  the pending one.
  The token lasts for the life of the tab, including copies made by Duplicate
  tab or `window.open`, and a browser may restore it with the tab. Script on the
  page can read it, so `index.html` carries a Content-Security-Policy that lets
  the page run only its own files and allows no `<base>` or form target. That
  `<meta>` policy cannot set `frame-ancestors` and is only a fallback. A server
  that sends the page must send the same policy as an HTTP header, with
  `frame-ancestors 'none'` added (see **The page** in `api/openapi.yaml`). The
  server's token lasts until it stops, with no idle timeout, so a kept token
  does not change how long a session lives.
- The launch code trade (`createSession`) is the one call with no short limit:
  the code works once, so giving up after the server has taken it would leave
  the page with no way in. It is bounded in two ways. After 5 seconds with no
  answer, `launch/LaunchWait.tsx` shows "Still waiting for the server" above
  the views, with **Stop waiting**, which aborts the trade of the first load
  (`WorkflowSource.cancel`). After 120 seconds (twice the validity of the
  code) the trade ends on its own. Stopping, the limit, and a dropped
  connection all end in the same error state, which says that the server may
  have used the code and to get a new launch code from the terminal that
  printed the launch address. A reload does not retry the trade, since the
  code is removed from the address. A late answer after the
  notice appeared still opens the recipe. A pasted code is not cancellable:
  the recipe or error already on the page stays, and the 120 seconds end the
  trade.
- `workflow/WorkflowGate.tsx` shows the result before there is a recipe to
  draw: loading, error, or empty (no file yet, or a file with errors, with
  their messages). Once there is one, the Design and Run views draw it (next section).
- `canvas/` draws the graph with [React Flow](https://reactflow.dev)
  (`@xyflow/react`). The canvas does not move a node itself; a stage card is
  dragged by its grip, which changes the order of the stages rather than the
  place of the card. In the Design view the run-order dots join two cards,
  which moves a stage in that order, and dedicated data handles create output
  links. Each dot says on hover what dragging it does. Whenever the set of
  nodes changes, the canvas measures every node's dots again
  (`RefreshHandles`): a stage that stops being the last one gains a run-order
  out dot, and React Flow keeps the dots it measured when a node was first
  drawn, so without that the arrow into a stage just added is never drawn.
  The view can be panned and zoomed with the corner zoom buttons, fitted again
  with **Fit** on the floor bar, and read as a whole on the map in its bottom
  right corner. The map is only read: React Flow draws it as an image no key
  can reach, so it takes neither a pan nor a zoom and the zoom buttons and Fit
  stay the one way to change the view. Fit is on the floor bar and nowhere
  else, so every fit leaves the map's room free on the right and no card and no
  data dot of one ends up under it. A stage can be selected,
  with a click or with Enter or Space on the node. The keyboard instructions
  say what that opens, which the caller states: the keys of the stage in
  Design, and what the stage is doing in Run. Choosing a card asks for its
  keys every time, the card that is picked already included, because React
  Flow reports no change for that one and its controls are in Properties.
  **Delete** or **Backspace** on a card asks for that stage to go; the drawing
  asks and the view decides, so the key and the button refuse for the same
  reasons. Once the card is gone the focus moves to the card that took its
  place, or to the last card when the one deleted was last. A drawing that cannot be edited
  shows no data handle and offers no action on an output link, though it still
  draws those links. Each node can be reached with the Tab key and has a name
  for screen readers, which ends with "selected" for the selected stage. The
  view places the graph again when a stage is added or deleted. On Design, a
  graph that reads whole at `READABLE_ZOOM` (0.8) or more is fitted whole. A
  taller one opens fitted to the width and shown from its top, moved down only
  as far as the picked card, which an added stage is; drag the background to
  see the rest. The Run view always fits the whole graph. The Design drawing
  is as tall as the window less a 32 pixel margin, so a long recipe fills the
  screen once the page is scrolled to it, and its pane is never shorter than
  `CANVAS_MIN_HEIGHT`. The zoom floor is derived from the tallest graph the API
  allows, the intent and 40 stage cards with a run drawn on them
  (`tallestGraphHeight`), in a pane of that height, so Fit always shows a
  whole recipe. Every node states the size it draws
  at, because a canvas that is not told a node's size throws away the bounds
  of that node's ports and draws no edge from them until it has measured the
  card again. A node cuts a long name or
  outcome short and keeps the whole text in its `title`. A mark under the last
  stage says where the run ends.

### The Library in detail

A ready shipped source omits the top-level `name` key. The lookup id supplies
its name, and the copy gets the name entered in the copy dialog without
rewriting the YAML. A valid empty response says that no shipped recipes are
available. The contract allows at most 100 entries, 120 characters per title,
and 240 characters per summary or planned reason.

The page calls `GET /api/library`, `GET /api/library/{name}` and `POST
/api/library/{name}/copy`. The stub serves every ported SOP as a ready entry,
plus the planned ones. A successful copy moves the session root to the new
project recipe, which starts untrusted. Save, check, and run requests name the
recipe the page shows; a stale page gets 403 `read_only_workflow`, changes
nothing, and must reload. A server that lists the capability `startLibraryRun`
also takes `POST /api/run` with `name: library/<name>` of a ready entry and runs
it as it ships, with no copy and no move of the root.

On a server that does not serve them, the page says so instead of calling them.
The session's `capabilities` names every operation the server serves, and
`src/api/capabilities.ts` turns the ones the Library needs into reasons that the
view puts on its controls:

| Operation it lacks    | What the page does                                                                                         |
| --------------------- | ---------------------------------------------------------------------------------------------------------- |
| `listLibrary`         | The list is not asked for. In its place: "This version of Konductor does not have the recipe library yet." |
| `getLibraryWorkflow`  | **Open** is greyed, focusable, with that reason.                                                           |
| `copyLibraryWorkflow` | The copy button and **Create copy** are greyed with that reason, and no copy dialog opens.                 |
| `createWorkflow`      | **New recipe** is greyed with "This version of Konductor cannot create a recipe from the page yet."        |
| `getRunEvents`        | The run is followed by reading `GET /api/runs/{id}`, and the view says no output of a stage is reported.   |

A session that lists no `capabilities` at all counts as serving everything, so a
server from before the field keeps every control. These reasons go through the
same `disabled` and `disabledReason` pair as the active-run reason, so one
control never carries two: the capability reason comes first, because a run that
ends does not add a route to the server.

#### Library copies the page cannot confirm

If a copy gets no reply, a 408, 429 or 5xx, or an unreadable 200 response, the
page reads both `GET /api/workflow` and the selected Library source. It opens
the requested copy only when the root has the requested name and its text
matches the source byte for byte. An unedited copy of the same entry made by
another tab is harmless because it has those same bytes. An edited or unrelated
root, or either failed read, blocks editing and running until the page is
reloaded. A non-retryable 4xx refusal is shown without a reconciliation read.

The copy button stays focusable but unavailable while a run is active. Its
reason says that the workspace already has an active run. The server also
refuses a copy in that state with 409 `already_running` and the active `run_id`;
it creates no file and does not move the session root.

### The Design view in detail

A bar across the top of the floor carries the controls of the drawing: the
file and what the recipe holds (`recipe · 2 stages · 0 output links`) on the
left, then **Undo** and **Redo** (on a recipe that can be edited), the
flow-check pill and **Fit**. It sits above the drawing rather than over it, so
no card is hidden behind it. The pill is
no live region of its own: the view announces each check that settles
(`Flow valid`, `Flow needs fixes`, or why the check failed) through its one
live region, and says nothing while a keystroke puts the check back to
waiting. Each check answers the edit that started it, so two keystrokes that
both leave the flow valid are told twice. Three things are said in place of a
check, because that region takes one announcement at a time. A wrong value in
a field of the side panel holds back the check of that edit: the check reads
the text without the refused value, so it would otherwise say `Flow valid`
over the error, and fixing the field lets the held status be announced. A
refused delete, move or link holds back the check of the edit before it the
same way. An edit that says what it did, a stage added, moved or deleted or a
link drawn or removed, keeps its words over a check that finds the flow valid;
a check that finds a problem is still said. Each hold answers one check, so
Undo and Redo, which say nothing of their own, are answered by theirs.

The Run view and the Runs place draw the same bar with the file, what the
recipe holds and **Fit**. Undo and Redo are left out there because there is no
draft to step, and so is the pill: the flow check reads the text being edited
in Design, which neither view holds.

The view has three columns. The left column keeps the Add button above a
Components tray, and a read-only recipe has no left column. Undo and Redo sit
on the floor bar, with the rest of the controls of the drawing. The tray lists
the agents from the server and can be filtered. One line above the cards says
what to do with one, **Drag onto the drawing, or press Enter**, and every card
carries a grip and the same line as
its tooltip and its description. Press Enter on an agent to add it at the end,
or drag it onto the drawing to insert a stage between cards or at the end.
While a card is dragged, a line across the gap between two cards, or under the
last one, says where the new stage would land.

A tray that cannot add a stage stays on the page, greyed, with that line
saying why instead, unless the banner above the drawing already says it, as it
does over a YAML edit. Below 900 pixels wide the columns stack with the
drawing first, then the components, then the side panel, and the keyboard
takes them in that order too. The words of a
disabled control keep the muted text colour, which reaches AA on the page and
on a card, so a greyed card still names its agent. The drawing in the
middle shows the intent and each stage. Picking the intent card opens its
`outcome` in Properties. The intent's `params` chip opens the
parameter declarations in the side panel, where you can edit their names,
descriptions, defaults and required state. The `goal` parameter stays present.
The side column has two panes: **YAML**, the text of
the recipe to type over, and **Properties**. The page header holds Save and
the saved or unsaved state; the flow check is on the floor bar. Properties groups the
editable stage fields (`name`, `agent` and `prompt`) above the other
server-listed fields, which show as plain text. `outcome` is included there when
the stage declares it. **Delete stage** stays at the bottom. A stage may also
have a `prompt_file`, which the page shows as a plain-text path and a save
keeps. **Move up** and **Move down** sit above it.

Choosing a stage card in the drawing shows the Properties tab, so **Delete
stage**, **Move up** and **Move down** are in front of the person who just
picked the card. The ask waits while the caret is in the YAML box, so the
tabs do not move out from under someone typing there.

**The run-order arrows** are the order of the `stages` list drawn, so every
action on one is a move of a stage in that list, through the same writer and
the same refusals as **Move up** and **Move down**. **Undo** takes any of
them back.

- **Joining two run-order dots** says "run that stage right after this one".
  Drag from the dot under one card to the dot above another, in either
  direction; the dot on the intent card means "run this stage first".
- **Dragging the end of an arrow** onto another card says the same thing.
- **Delete**, **Backspace**, or **Move _stage_ to the end** on a picked arrow
  cuts the stage the arrow points at out of its place: the stage before it
  runs straight on to the one after, and that stage runs last.
- **Move _stage_ after...** on a picked arrow offers the other stages, which
  is the keyboard path to the same moves.
- A refused ask says why beside the arrow it was asked at, and beside no
  other: the reason goes with the arrow, and it goes when that arrow is no
  longer the picked one or the recipe takes another step. A stage that already
  runs last says so and nothing changes, and so does a recipe that takes no
  change at all, which is what `Delete` on an arrow answers while a raw edit
  or a save is pending.
- The last stage carries the stop mark in place of a run-order out dot, so
  there is nothing to drag from it. To put a stage after it, take the arrow
  into that stage and use **Move _stage_ to the end**.
- The side dots are for output links and keep their own behaviour: a
  run-order dot never draws a data link, whichever dot the drag started from,
  and neither end of a data link can be dragged, because a link is drawn from
  the prompt that names the output rather than from the stage list.
- A link runs from one card's side dot to another's and crosses the gap
  between the cards, so the two kinds of line share that gap. The link's path
  keeps its own clicks there, which is how a link is selected and deleted; the
  end of an arrow is taken hold of in the band just outside the card, below
  where a link crosses. The dot's hit area sits mostly inside the card to
  leave that band free, and the name of an output is a label the pointer goes
  straight through.

**Deleting a stage** happens in two places, through one path:

- **Delete stage** in Properties.
- **Delete** or **Backspace** on a stage card in the drawing.

Both refuse for the same reasons, and the button carries each as its tooltip:
a recipe keeps at least one stage, the keys of a stage cannot change while a
raw edit is pending, and nothing changes while a save is in flight. A refused
key says the reason in a warning the person can dismiss, because a key press
has no tooltip to read. A delete says `Deleted stage <name>. Undo brings it
back.` in the one live region, and **Undo** does bring it back.

The **YAML** pane edits the whole file. Typing over it freezes Add and every
stage field until that raw edit is saved or typed back, and one banner says
**You edited the YAML. Save to see it on the canvas.** **Save** writes the
text exactly as shown. Typing and history steps pause while a save is running.

**Undo** and **Redo** move the whole recipe. Each step of the history holds the
draft of the recipe, and the text it writes when the writer can write it, so the
drawing, Properties, the parameters, the checks and the YAML all land on the same
step, and **Save** writes what is shown. A change that leaves the draft
unwritable, as a new output row with no name does, is a step of its own: a step
back takes the row away and a step forward puts it back as it was, empty, with
**Save** still shut until it is filled in. The YAML pane keeps showing the newest
text a save could write. Undoing every edit leaves the recipe at the file, with nothing to save.
A step back to a text that was typed over the file is taken as typed text, so
the stage fields freeze again and say why. `Ctrl`/`Cmd`+`Z` and `Shift`+`Ctrl`
/`Cmd`+`Z` do the same from the page, but not inside a box you type in: there
the box's own undo takes back the keystrokes.

- **Add agent-N** adds a stage at the end. The button names the stage it adds:
  `agent-1`, or the first free `agent-N`, with the agent `k-developer`. It
  selects the stage and moves focus to its name. It is off at 40 stages, the
  most the API allows.
- Typing in **name** renames the stage when the field is left or Enter is
  pressed, and every `{old.output}` reference in an inline prompt moves to the
  new name in the same step. A name that is not valid, that another stage has,
  or that another stage's references wait under, moves no reference until a
  later rename frees the name. A `prompt_file` is not rewritten, and the field
  says so. The name is taken as typed; the API is what says whether it is a good
  name. The **Complete** or **Needs a fix** mark of a stage shows only for a
  draft that a check has answered for, so it never says a draft is complete
  before it was checked.
- **agent** is a list of the agents the server names (`listAgents`), each
  with a line on what it is for. While that list loads, or when it fails, the
  page offers the agents Konductor ships (`designer/core/agents.ts`). A file
  that names an agent not on the list keeps it, shown first, and keeps it on
  offer when another agent is chosen (`designer-view/field-rules.ts`). There
  is no field to type any other id. Its hint gives no length, since the
  agent is picked, not typed.
- **outcome** is shown as plain text when present. It says what the stage should produce; change it in the YAML pane.
- **prompt** is a text area with the count of its characters against 32768, the
  limit that the contract and the specification table give (`MAX_PROMPT_CHARS`,
  which a test compares with both). The text is shown as typed, never as HTML.
  Empty text removes the `prompt` key. A line above the text area says that
  saving a prompt ends trust, so the next Run asks again; the page grants no
  trust. A prompt the page cannot edit is shown as plain text, with no text
  area: a stage with a `prompt_file`, whose path is plain text too, a stage
  with both keys, which also shows the finding of the check (the page picks
  neither), a prompt that is an alias or has an anchor or a tag, a stage with
  two `prompt` keys, and a file that uses a `<<` merge key.
- **Outputs** edits each `stages[].outputs` declaration as a name and path row. Add and remove change only that stage's output mapping. Output names are checked against the contract before the writer runs. The writer changes scalar ranges in place, supports block and flow mappings, and refuses structural edits that could move a comment, anchor, alias, tag or duplicate key.
- **Checks** opens from the intent card and edits `intent.accept` file and run checks. Run arguments use one line each; a blank line is a row error and holds Save back, since it would otherwise pass an empty argument the check really runs with, and an argument meant to be empty goes in through the YAML tab, which writes the whole file. A stage's **done_when** picker lists the declared check ids. Both writers change only their source ranges and refuse comments or YAML metadata they cannot keep safely. Each write is read back, and one whose values do not parse back as the ones typed is refused with the same kind of reason.
- **Data links** draw each valid `{stage.output}` reference as a green edge whose output name rides it as a small pill. Dragging between stage data ports or choosing **Link output to...** appends a `Read {stage.output}.` line to a later editable prompt. A source with no output first asks for a valid output name and path, with the keyboard on the name and each error shown once its field is typed in; a source with several asks which output to use. Cancel changes nothing. A link to the same or an earlier stage, a `prompt_file`, or a prompt whose bytes cannot be preserved shows its reason. Delete, Backspace or the selected edge's menu removes only a line created by the link action. An authored reference stays in the prompt and opens that stage for editing.
- **on_fail**, **max_iterations** and **on_exhausted** set the loop the picked stage ends: a picker of this stage and the stages before it, or None, a number field from 2 to 20 with 3 as a placeholder, and a `halt` or `continue` choice. The last two are off while `on_fail` is None, and None takes all three keys out. A save writes only the keys a person sets and keeps every other byte. The drawing has a dashed back edge from each tail to its entry, labelled with its passes. A move that would put an entry after its tail is refused. Deleting the entry keeps the tail's keys, with `on_fail` naming the deleted stage, so the check reports `LOOP_TARGET_INVALID` until the loop is fixed.
- **Move up** and **Move down** put the picked stage one place earlier or
  later in the run order, and say which step it went to. They are the keyboard
  path to the grip of a card, which drags to the same places. The stages run in the order they are listed, so a move
  rewrites that order in the file: the writer moves the whole item of a stage
  with the comments in front of it and keeps every other byte, as it does for
  an add or a delete. A move is refused, with its reason on the page, when it
  would leave a stage reading the output of a stage that comes after it (a run
  reads a stage's output only once that stage has run), and when the writer
  cannot move the items of the file in place, in which case its own reason is
  given. A stage that reads its own output is left alone by that rule, since a
  reference may name the same stage, so such a recipe reorders like any other.
  Both buttons and the grips go away, with the reason, while stage edits are
  frozen or a save is in flight; the stage limit does not touch them, because a
  move adds no stage. Undo takes a move back like any other edit.
- **Delete stage** removes the stage, selects the one before it (or the next,
  for the first) and moves focus to its name. A recipe keeps at least one
  stage, so it is off for the last.
- Choosing a stage by its node (click, or Enter or Space) selects it and moves
  focus to its name. Enter or Space on the stage that is already selected also
  moves focus to its name; a click on it changes nothing. Escape on a node
  leaves focus on it. A polite live region says what was added, deleted or
  selected.

Nothing is written until **Save**. The line beside it says **No changes**,
**Unsaved changes**, **Saving** or **Saved** in a polite live region. Save
sends the whole text with `PUT /api/workflow` and the `hash` of the file as it
was loaded (`base_hash`), and takes the hash of the answer for the next save.
For form edits, the writer (`stage-text.ts`) changes only the bytes of the
values it edits, in two passes. The first writes `name`, `agent` and whole stages by line. A
stage whose `name` or `agent` changed keeps every other byte of its item: its
other keys, such as `prompt` and `prompt_file`, its comments and its layout. A
deleted stage takes its item and the comments in front of it, and a new stage
is written after the others, with its dashes where theirs are. Every byte
outside the block of stages stays as it was, so `format`, `version`, `params`,
the comments and the line endings are kept. The writer knows which stage of the
file each stage of the draft was, also after a save, so a rename is an edit of
that stage and not a new one.

The second pass writes the prompts. The line writer cannot find where a block
scalar ends, and a prompt is usually one (`>-` in `hello-plan.yml`), so
`prompt-spots.ts` finds the range of each stage's `prompt` value with the
`yaml` parser, and `prompt-text.ts` replaces only those bytes:

- Text on one line is plain when that is safe. With a `: `, a ` #`, a leading
  indicator, a space at either end or a character that YAML reads as syntax, it
  is double-quoted, with `\u` escapes for U+007F to U+009F, U+2028 and U+2029.
- Text with a line break is a literal block scalar, indented two more than the
  key. Its chomping is the text's own: `|-` for no trailing line break, `|` for
  one and `|+` for more. A first line that starts with a space gets an
  indentation indicator. Text that a block cannot hold (a control character,
  U+0085, U+2028, U+2029, a carriage return, or only white space) is
  double-quoted with escapes.
- A prompt that is a block scalar already keeps its style (`|` or `>`), its
  indentation indicator and the comment on its header line, and takes its
  chomping from the new text. Where a folded block would read back differently,
  as it does for text with line breaks, a literal block is written.
- A prompt that is not changed stays byte for byte, a block scalar included.
- Empty text removes the key and its lines. When the key shares a line with the
  dash, the key and its value up to the next key go and the dash stays. A file
  that ends without a line break still ends without one.
- A stage with no `prompt` gets a `prompt:` line after its last key, with the
  indent of its keys, before the blank lines and comments of the next stage.
- A file with CRLF line endings gets the text with CRLF, and a typed CRLF counts
  as one line break. A value written in a flow item is always double-quoted.
- The result is read again with the same parser. A prompt that does not read
  back as typed is written in the next form (a literal block, then
  double quotes), and if none reads back it is refused and never written.

A raw YAML edit saves the whole text. For form edits, the page refuses a
change it cannot write in place, says why, and keeps Save off with the reason
in its tooltip, as plain text:

- When the stages are not a list of items under a top-level `stages:` key, as
  in `stages: [...]`, or the page cannot tell where each stage starts, no
  change can be saved, and a note above the graph says so before any change.
- When a stage that changed is not written with one key to a line under its
  dash, as in `- {name: a, agent: b}`, a warning says that this change cannot
  be saved. A change to another stage of the same file is saved.
- When the `name` or `agent` that changed is not one value on the line of its
  key (a value on the next line, a block scalar, a tag or an anchor, a quoted
  value that goes on to the next line, a double-quoted value with an escape
  that JSON does not read), or does not read as the value the server gave, the
  same warning says so.
- A prompt change that cannot be written in place says why in the same
  warning: the file mixes line endings or does not read as YAML, the stage has
  both `prompt` and `prompt_file`, two `prompt` keys, or a prompt that is an
  alias or has an anchor or a tag, the file uses a `<<` merge key, the stage is
  in the flow form (`- {name: a}`) and its prompt would be added or removed, or
  the prompt is the only key on the line of its dash and would be removed. A
  prompt in the other layouts that stop a `name` or `agent` change (a value on
  the next line, a block scalar, a flow item) is edited, since the parser gives
  the range of its value.

A double-quoted value with a YAML escape that JSON cannot read, such as `\x41`
or `\e`, is refused for an in-place edit, since the page cannot tell its text.
A value that the page writes in double quotes has U+007F, U+0080 to U+009F,
U+2028 and U+2029 as `\u` escapes. YAML does not take U+007F to U+009F raw,
and a YAML 1.1 reader such as libyaml takes U+0085, U+2028 and U+2029 for line
breaks.

- **Checking.** A moment (400 ms) after the last change, the text is checked
  with `POST /api/validate`. What it finds shows under the field it is about,
  and all of it in an alert above the graph, with the name of the stage in
  front. What the last check found stays on show while you type, until the
  check of the new text answers, so the page does not jump at every key. The
  server has the last word: Save is off while the check of the current draft
  has errors, with the reason in a tooltip, and a save that goes out in the
  pause is checked again by the server. A check that cannot reach the server
  says nothing; the save checks again and reports it. Only an error stops a
  save: a warning or a note is shown as a note (a warning or info alert, and
  the text under the field in the warning style) and Save stays on.
- **A refused save** (422) shows its findings in the Design view's warning
  list. Those findings stay until the text changes; checking the unchanged text
  does not clear them. The list is about the recipe on the page, so a step of
  the history leaves them out: that step is a change the refused save never
  answered for, and the check of its text is what speaks for it.
  A refusal with no error among its findings shows the
  sentence of the server as a failure, so it is never silent.
- **A conflict** (409) means the file changed after the page loaded. Nothing
  is written, and an alert says so. If the file already holds the text that was
  sent (the 409 names its hash, and the page reads the file), the earlier write
  landed and the save counts as done. Otherwise the alert offers **Copy my
  version**, which puts the draft text on the clipboard (or shows it in a box,
  if the page may not), and **Load the file again**, which loads the file from
  the server and replaces the draft. The stages cannot be changed while the file
  loads. After the load, a note keeps **Copy my version** for the text that was
  replaced. It stays while the person goes on to edit, until the file is loaded
  again or a save works, so a draft the page can write is never lost without a
  way back to it. A draft with a change the page cannot write in place has no
  text to copy: the alert offers no **Copy my version** for it, and the load
  replaces it with nothing kept. Note such a change down before loading the
  file again.
- **A read-only recipe** (the server says `read_only`) can be looked at, and a
  stage can be selected. Its name and agent cannot be changed. Prompt fields and
  YAML stay readable and copyable but cannot be changed. The components tray,
  the **Add** button, **Undo**, **Redo**, **Delete stage**, **Move up** and
  **Move down** are not shown, and neither is **Save** beside the drawing;
  **Save** in the page header and the undo shortcuts are off. A note says why,
  and each disabled button stays focusable and gives the same reason in a
  tooltip.
- **A save whose answer is lost** (no answer, a server error, or a 200 that the
  page cannot read) may still have written the file. The page reads the file
  again: if it holds the text that was sent, the save counts as done. If it
  does not, the failure is shown in an alert, and Save can be tried again. If
  the file cannot be read either, the alert says "The save did not finish" and
  that it is not known whether the file was written.
- **Any other failure** of a save shows its sentence in an alert, and Save can
  be tried again. When the session is gone (the API's 401, or a 401 from a
  proxy), the sentence adds that the changes on the page are lost when the
  launch address is opened again. A check that meets a lost session says so at
  once, under "The session is lost", as no save can work then.
- **Focus and keys.** Everything above works with the keyboard: Tab to the
  **Add** button and press Enter; the new stage's name has focus. A button that
  is off (Save, the Add button, Delete stage) stays focusable and gives the
  reason in a tooltip, so focus stays on the button that was pressed, for
  instance Save while it saves.
- **Switching views.** The draft lives in `App`, so it is kept when you switch
  views. A run uses the saved file, not the draft.

While the draft differs from the saved file, closing or reloading the page
makes the browser ask whether to leave (`useLeaveGuard`, a `beforeunload`
handler that is on only then), because the draft lives in the page. A change
that is put back, so the draft equals the file again, does not ask, and nor
does a draft that has been saved.

The code follows the split of the Run view:

- `src/designer/core/` is the core and does no IO: the draft of the stages, the
  text that a save writes (`stage-text.ts`, `prompt-text.ts`), the findings put on the stage and
  field they are about (`problems.ts`), the state of the editor and its
  reducer, and the two loops that check (after a pause) and save. Its ports
  are `EditPort` (save, check and reload) and the `Scheduler` of the run core,
  so a test moves time by hand and nothing sleeps.
  `test-support/designer-purity.test.ts` fails if the core imports anything
  but its own modules, the wire types, `messageOf` and the scheduler port, or
  reads a clock, randomness, the environment or the network. The one package it
  may import is `yaml`, and only in `prompt-spots.ts`.
- `createHttpApi` has `saveWorkflow` and `checkWorkflow`; `loadWorkflow` ties
  them to the session token as the `EditPort`, and turns a 409 `conflict` and
  a 422 `invalid_workflow` (with its `diagnostics`) into the core's own errors.
- `useEditor` keeps the state in `App`; `DesignView`, with `SaveControls` and
  `EditAlerts`, draws it. `useLeaveGuard` asks the browser to
  confirm leaving while the draft has changes. A stage keeps an id of its own
  while it is renamed, and the node is named from that id, so two stages with
  one name for a moment still have two nodes.
- The API contract is unchanged. `test-support/editing-contract.test.ts`
  checks the limits and calls that the Design view assumes against it.

### The Run view in detail

The view is the floor of the run: the drawing of the saved recipe down the
middle, as tall as the window, with the state and the latest output of each
stage on its card, and the **Agent view** of one stage down the side. The floor
bar above the drawing reads the file and what it holds, counts how far the run
has got, opens the declared checks and offers **Fit**.

What a run is started with is in the page header, not in the view: **Run**
there opens a panel with the **Goal** box and a box for every other param the
recipe declares, with their declared defaults in them, and the **Run** inside
that panel starts the run. A recipe with no default goal has the outcome of
its intent in the Goal box until the person types; a blank recipe's
placeholder outcome leaves the box empty. Run stays off until the
goal and every required input have values that fit the contract. While a run
goes on, that place holds **Stop run** instead. On a server whose session
lists `stopRun`, it calls `POST /api/runs/{id}/stop` with `{}` and reads
**Stopping** while it asks.
Once the server saves the ask, a line in the view says the stop was requested.
A saved ask can be made again, as the contract allows. A 409 `not_running` says
there was nothing to stop and reads the run once, as the poll does; any other
refusal shows in an alert and leaves Stop run on to try again. Each answer is
also said in the page's live region. The stopped run then reads as any halted
run: the head says `Run halted at <stage>.`, the stage gives the
`STOPPED` sentence, and the Runs list says Halted. On a server that does not
list `stopRun`, Stop run is off, which the control and a line in the view both
say. Closing the page stops the reading, not the run.

The past runs are not here: the **Runs** place is the list of them, and it
draws the floor of the one that is opened. A page with no run of its own, one
it started or took up again after a reload, shows the newest run of that list
once it has ended. That run takes no focus and is not announced, since nobody
asked for it, and a run the page starts takes its place. A start the server
refuses leaves it on show.

- The drawing is the Design drawing of the file the run uses, built by
  `runDrawingSpec` and drawn by `RunDrawing` through the same
  `WorkflowCanvas`. The run controller keeps that file as it stands the moment
  it asks for a run (`useRunSource`), because the file can be saved while the
  run goes on, and even while `POST /api/run` is still being answered, and a
  save must not relabel a run with keys it never used. The run is followed
  against the kept copy as well as drawn from it: the order its events are
  replayed in is that file's stage order, so renaming a stage and saving
  leaves the run's own stages and the counts above them alone. A run this page did not start,
  one it joined or took up again after a reload, has no such copy here. On a
  server whose session lists `getRunWorkflow`, the page reads the copy the
  server kept (`GET /api/runs/{id}/workflow`), checks its text with
  `POST /api/validate` for the drawing, and only then follows the run, so its
  events are read once, in that file's order. When the server says the file
  saved now has `changed`, the floor says so above the drawing. Without that
  call, for a run that kept no copy, for a copy the server now rejects, and
  for any failed read, the view shows the file as it is now, says so above
  the drawing, and marks a stage that run's events never named as one it
  reported nothing of: `Not reported`, with
  an empty bar and no line of output, which is not the `No run yet` of a card
  with no run behind it at all. It has no components tray, no dragging and no
  data handle, an output link cannot be picked or deleted on it, and the
  intent shows its `params` and `checks` counts as text rather than as
  controls that open an editor. While a run is followed, each stage card gains
  its state (Queued, Running, Passed, Blocked, and Not run or Not finished
  once the run has ended), a bar, and the last `CARD_CONSOLE_LINES` of its
  console; when an earlier line is gone, the card says so beside the state
  rather than taking a row from the newest line. The run reports a stage's
  state and nothing finer, so the bar of a stage at work carries no figure: it
  slides a band across its track, and under `prefers-reduced-motion` that band
  stops moving and stays a band, because a full bar is how a finished stage
  reads. Picking a card opens that stage's detail beside the drawing. Before a
  run a card says it has no run yet, in the same room a run would take: the
  drawing never changes size under a person watching it.
- The floor bar carries how far the run has got, as a second row under the
  file and the controls, so the count and the drawing it counts are read in
  one place and neither scrolls away from the other. The same bar holds the
  count of the declared checks and **Fit**; the flow check is not on it,
  because that check reads the text being edited in Design, which no run view
  holds.
- The strip on that bar counts the stages: how many of them passed, then
  the one at work and the one that stopped the run, each only when the run has
  one. The contract allows at most one of either, so each of those counts is
  one. It keeps the sentence and the elapsed time it already had. A run drawn
  against the file as it is saved now has no count and no bar at all: the
  stages of a file that is not the run's own are nothing to count it against,
  and a share of that total would be a claim about a run whose recipe the
  page does not have. A run drawn from the copy the server kept is counted
  like one this page started. Its outcome, its elapsed time and the stage it
  has at work or stopped at are its own, so those stay, and the sentence the
  page announces drops the count with them.
- Once the run has ended, a line under the strip adds what the strip does not
  say (`runEndText`): the paths the stages reported for a run that passed (the
  first `END_PATHS_SHOWN`, then a count of the rest), or the reason sentence
  of the stage that halted it. The line sits in `RunFloor`, so a past run
  opened in the Runs place shows it too.
- The **Agent view** down the side belongs to the picked stage. Its name, a
  pill with its state, the checks its `done_when` waits for, why it stopped the
  run, and the agent and harness that run it all stay above the tabs, so none
  of them is hidden behind one. **Agent** is the tab a run is watched on:
  tiles for **Doing now**, **Time** and **Harness** over the output that
  harness streams. For a recipe with a stage that sets `typed_input: true`,
  on a server that lists `sendStageInput`, a message box sits under the
  output while the run goes on. It is on only while the run read says
  `input_open` for the stage, with the time left from `input_ends_at`, and
  otherwise says why it is off. Enter sends and Shift+Enter adds a line. A
  message that starts with `/`, or has an `@` at its start or after a
  character that is not a letter or digit, is refused on the page with the
  server's sentence, and any refusal shows the server's sentence. A dropped
  connection, or a 202 whose body does not read, says the message may have
  been sent, since the server may have queued it. The draft belongs to its
  stage, so another stage shows an empty box. The text shows in the output
  once, as the `[input]` lines the server streams back.
  **Output** lists the outputs the stage declares. For a
  stage that passed, it then lists the paths the stage reported, under
  **Reported when it passed**: the server keeps the stage's own report and
  does not check those paths on disk. A passed stage with an empty list says
  the run reported no paths for it, since a run kept before the server
  reported paths reads as empty too. A stage that has not passed, or a run
  whose server sends no `outputs`, keeps the note under its declared outputs
  that the run does not report which of them the stage left behind. Why a
  stage stopped the run names what the run's own file declares: the output
  paths for `OUTPUT_MISSING` and `OUTPUT_UNCHANGED`, the `done_when` ids for
  `CHECK_FAILED`, as "one of these" when there are several, since the server
  gives the reason and not the file or check. A run drawn against a file that
  is not its own names none. **YAML** shows the lines of the saved file that
  the stage takes up (`range`), read-only. **Stages** is every stage of the
  recipe as a row, its kind icon, its name, where it is, the latest line of
  its output while it works and how long it worked, so a person reaches any
  stage without hunting for its card in a long drawing. A row picks that
  stage, exactly as clicking its card does. During a run each
  row is a button, so the keyboard reaches them in the order they are shown;
  before a run the rows are plain items to read, except the one waiting for
  you, which opens what it waits for. Picking a row leaves the keyboard on
  that row: the panel beside it is not rebuilt for the new stage, so focus
  does not fall to the document body. Every row reads the stage states, their
  times and the `console` lines the run already streams; nothing in it is
  fetched. Before a run the side of
  the floor holds that list on its own, where the Agent view goes once there
  is a run to open one on, with every row saying it has not run. The keys are
  read from the file the run is drawn against, so a save that takes a stage
  out of the file leaves a run this page started as it was. The tab chosen
  stays chosen as the run moves from stage to stage: with no card picked the
  panel follows the stage at work, so a run is watched without choosing
  anything. A stage with no keys to show belongs to a run drawn against the
  file as it is saved now, which is a run this page did not start and has no
  copy of, or to a run whose events name a stage the file does not have.
- **Doing now** is the latest line the stage's harness printed while the
  stage is at work, because the run streams `console` events and nothing
  finer; for a stage that has ended, or printed none, it says where the stage
  is instead. The Stages tab rows read the same. **Time** is how long the
  stage has been at work, from the `at` of its `stage_state` events
  (`watchStages`).
  A run read only through `GET /api/runs/{id}` has no stage times, so there
  `useStageClock` keeps what the page watched: a stage the page never saw
  start shows **Not watched** rather than a `0:00` it cannot claim, and a
  stage the page did watch in a run it joined, or opened in the Runs place,
  says the figure is counted from when it began watching. **Harness** is the one shown on the cards, with the same
  note when it is the current setting and not the run's own.
- Under those tiles is the output the harness streams: live lines only,
  read-only, with nothing to type into. The `KONDUCTOR_RESULT` line a stage
  ends with is left out (`shownLines`), since the stage's state says what it
  meant. A stage that stopped the run for `RESULT_INVALID` or `RESULT_FAILURE`
  keeps the line, as that line is what went wrong. The output keeps at most
  `PANEL_LINE_LIMIT` lines of that stage and says when an earlier one is not
  among them, so a long stage cannot grow the page without end. It stays on its
  last line as lines arrive, until the person scrolls up; a **Jump to latest**
  control then appears, which puts it back and follows again. That control takes
  itself off the page once the box follows again, whether by the jump, by a new
  stage beginning, or by the lines no longer overflowing, so a keyboard on it
  moves to the box of lines first rather than being left on the document body. A
  stage that has printed nothing has no box yet, so the keyboard goes to the
  **Harness output** title instead. It jumps with no animation, so it does not
  move against a reduced motion setting. Another stage, and another run of the
  same stage, start the box at their own last line and following, so a box
  scrolled up in one run does not offer to jump over the empty output of the
  next. There is no console dock along the foot: the lines on the cards and the
  lines here are the same `console` events of the one run the page follows, so
  neither fetches its lines and one rule says what an empty output means. The box
  of lines is the same code pane the tabs use, so it keeps that pane's colours,
  edge and keyboard ring.
- A stage of a loop body shows **pass _k_ of _n_** under its name and lists its **Earlier passes** with their reasons. A stage blocked with `LOOP_EXHAUSTED` shows its sentence and the detail of the server. On a server that lists `stageOutputIteration`, a **Pass** choice over **Kept output** reads an earlier pass.
- Once a stage has passed or is blocked, **Kept output** under the live lines
  shows what its session gave back, read with `getStageOutput` from offset 0
  until the file is read to its size. Each kind of record has a small label:
  **Final message**, **Error output**, **Note**, and **Left out** where bytes
  were dropped; a kind the page does not know shows as plain text with no
  label. The live lines are gone a minute after the run ends, so this is what
  a reload, or a past run opened in Runs, shows. It is read again each time a
  `stage_state` event moves the stage on. A stage that kept nothing (404
  `no_output`) says **This stage kept no output.** in a quiet line, with no
  alert. A server whose session does not list `getStageOutput` is not asked,
  and the tab shows the live lines only.
- **Run** in the page header opens the goal panel, which closes on Escape and
  on a click outside it and puts the keyboard in the Goal box when it opens.
  The **Run** in it calls `POST /api/run` with the goal and the other input
  values, then the page follows the run through `GET /api/runs/{id}/events`, a
  long poll the server may hold open for `LONG_POLL_WAIT_S` seconds. Enter in
  the Goal box starts a run, like the button; Enter in another input adds a
  line. A start the server takes replaces Run with **Stop run**, and the
  keyboard goes to the heading of the Agent view: the Run that was pressed
  leaves the page with the panel, and on a server that cannot stop a run Stop
  run is off and cannot hold focus. A run that ends while Stop run holds the
  keyboard gives it to the **Run** that takes its place. Closing the panel
  any other way, with Escape or a click outside, puts the keyboard back on
  the **Run** that opened it. A start the server refuses leaves the panel
  open with the typed values in it, so the refusal is read beside the boxes
  it is about. A start whose outcome the page cannot tell keeps Run where it
  is, off, with the reason on it: the page will not show a Stop run for a run
  it cannot say is going.
- If the server answers 409 `already_running`, as it does when a run from
  another tab is going, the page follows the run named in that answer instead
  of starting one, and the inputs typed are not used for it. A line above the
  floor gives that run's goal once the list of past runs names it, quoting
  only its first 200 characters, to a word boundary, when it is longer. It
  says when the server cut the goal, and says its other params are not known,
  since no call gives them back. If the reads give up, the read-only Goal
  panel gives all of the goal the list holds. The boxes come back with the
  typed values or defaults once that run has ended.
- Resume works after a reload, though the launch code works once: the page
  resumes from the session it kept (see above). The page keeps the id of the
  latest run in the storage of the browser tab (`sessionStorage`; the id is no
  secret) and drops it once the run has ended or turns out to be gone. When
  the page opens again with a session it reads that run's events from the
  start, so the stages and the console lines the server still holds come back.
  A run that has ended, one the server will not give (for instance after it
  started again) or a browser that blocks storage leaves the page ready for a
  new run.
- Pasting another launch address into the open tab lets go of the run: the
  page stops following it, shows no run and forgets its id. The run goes on at
  its server. The Goal box and Run belong to the recipe that is open.
- A failed call is tried again after `RETRY_FIRST_MS`, doubling to
  `RETRY_MAX_MS`, until `MAX_FAILURES_IN_A_ROW` have failed in a row; then the
  follower gives up and the alert offers **Follow again**, which reads on from
  where the reads stopped. A 401 ends the follower with its own alert: the
  server no longer knows the session. A call that brings nothing new waits
  `MIN_POLL_GAP_MS` before the next one.
- A line above the stages says where the run is ("Running draft. 0 of 2 stages
  passed."), with a bar of the stages that passed or stopped it and the
  elapsed time. A screen reader hears each change from a polite live region
  that `App` keeps outside the views, so it is announced while the Design view
  is open too; the line itself is not a live region, or the change would be
  heard twice. For a halted run it ends with the sentence of the blocked
  stage's reason, with the files or checks it names when the file is the
  run's own, or the code when the page does not know it.
- **Checks N/M** on the floor bar counts the checks the run has verified out
  of all the recipe declares in `intent.accept`, and opens the list of them.
  Before a run reports a state, a check is **Deferred**. The page reads
  `GET /api/runs/{id}` when a run starts and as its stages pass, then shows
  **Verified** or **Deferred** beside each check. Verified means the check
  ran and passed. Deferred means it has not passed: it has not run yet, or it
  ran and did not pass, and then the stage that waits for it is blocked, with
  `CHECK_FAILED` or, for a check that ran out of time, `TIMEOUT`. A stage also
  lists the checks named by its `done_when`, in its Agent view. A failed
  check-state read leaves the declarations visible and shows a warning in that
  list; it does not poll the whole run. A recipe that declares no check has no
  count. The list closes on Escape and on a click anywhere outside it, which
  the theme button is: it is a panel of the page, not a portal at the end of
  the document, so everything in it stays inside the page's landmarks.
- **Waiting for you.** When the run needs the person, the page says so in
  three places at once and in one set of words: the card of the stage it is
  waiting at glows in the attention colour and carries a **waiting for you**
  ribbon over its top edge, that stage's row moves to the top of the Stages
  list and is outlined, and a notice in the floor bar says what is
  waiting with the control that answers it. That notice sits in the flow of
  the bar above the drawing, not over it, so it covers no card and no port
  however many stages the recipe has. The sentence is announced once, in the
  live region the run already has; none of the three places is a live region
  of its own, and for a refusal the person is waited on for that region
  carries the sentence alone. Under `prefers-reduced-motion` the glow stops
  and stays a steady
  outline, because the outline, not the movement, carries the meaning. The
  ribbon's words are in the card's accessible name too, so a screen reader
  hears them from the card and not only from the notice.

  The pattern is one piece, `execution/core/attention.ts`, keyed by the stage
  and the reason: `attentionFor(stage, reason)` gives the three places their
  words from one row per reason. There is one reason,
  `trust_required`: a start the server refused because the recipe is not
  trusted, which only a person can put right, in a terminal. The stage marked
  is the one that would have run first, since nothing can start. The notice's
  button opens the trust dialog again; closing that dialog does not trust
  the recipe, so the run is still waiting and the way back to the command
  stays open. Such a start shows this notice and no red alert: the two said
  the same thing twice, and the server's own sentence for the refusal is in
  the dialog the notice opens. Every other refusal keeps its alert. Adding a
  reason takes one member of `AttentionReason` and one row of words; the
  ribbon, the row and the notice need no change.

- While Design has changes that are not saved, a note at the top of the Run
  view says that a run uses the saved recipe, so the draft is not what runs.
- Each stage of the run is a button in the Tab order. Picking one shows its
  Agent view next in the Tab order: where it is, why it stopped the run when
  it is blocked, and the output it streamed. The lines are live only, as the
  server drops them a minute after the run ends, and the page keeps at most
  `CONSOLE_LINES_PER_RUN` of them.
- The stage that stopped a run shows the code of its `reason` (such as
  `RESULT_MISSING`) and one sentence for each code the contract lists. A code
  the page does not know is shown as it is, and a blocked stage with a missing
  or empty `reason` shows with its name and no reason, as the contract has a
  client treat a reason it does not know like any other blocked stage.
- The past runs are read here but listed in the Runs place. The page still
  reads `GET /api/runs` while this view is open, because the `started_at` it
  carries is what the elapsed time of the run is counted from; the read
  happens again once the run has ended, and a warning says so when it fails
  while the rest of the view goes on working.
- A Run that the server answers with 409 `trust_required`, or with
  `trust_declined` and its `fix`, opens a dialog titled "Trust this recipe to
  run it". It shows the reason the server gives, one line that names the ways to
  go on, and the command of the `fix`, such as `konductor flow trust hello`,
  once, with **Copy**, which copies the command, and **Run again**, which asks
  for the same run with the goal and other inputs of the refused start. The two
  ways to trust are named the same in every state, in this order: answer `y` in
  the flow view terminal, or run the command in a terminal in the project folder
  (the path the header shows). The line comes from the `reason` of the error
  body (`timed_out`, `cooldown`, `capped`, `declined`, `ended`, `stopping`,
  `cannot_ask` or `locked`), never from the server's sentence. After a question
  that ran out of time (`timed_out`) the line says that Run again asks again, or
  to run the command; after a pause (`cooldown`) or while a run is using the
  project (`locked`) it says to press Run again or run the command; after a no,
  the cap, a question that ended or no question at all (`declined`, `capped`,
  `ended`, `cannot_ask`) it says to run the command and press Run again,
  because `flow view` asks no more for those bytes until it restarts; while
  `flow view` is stopping (`stopping`) it says to start it again and shows no
  command. A body with no `reason` (an older server) or one this page does not
  know gets the command-only line. The
  quiet line "This page cannot trust a recipe." comes once, last. The command and
  **Copy** show only when the command is `konductor flow trust` and the name of
  the recipe on the page, since the text comes from the server and is meant for
  a terminal; for any other `fix` the dialog shows it as plain text. A
  `trust_declined` from an older server has no `fix`, so it stays a failed notice
  under the Run button. After a question was put, Run reads the trust of the
  recipe afresh, as Run again does. The page never grants
  trust: the person runs the command in a terminal, or answers the question
  that `konductor flow view` asks there when a Run needs it. A save that changes the
  file ends its trust, so the next Run asks again. **Close** leaves the
  waiting-for-you pattern on the page and the rest of the view as it was; the
  notice opens the dialog again. A Run again that meets another
  error shows it as any error is shown.
- The dialog can open before any answer. A workflow document carries `trusted`
  and `can_ask_trust` (contract 1.39.0), which the page keeps with the `hash`
  they were read for. When Run is pressed and the saved file's document says
  `trusted: false` and `can_ask_trust: true`, the dialog opens at once and the
  start is sent all the same, because `startRun` is held while `flow view` asks
  in its terminal (up to about 12 seconds, `TRUST_ASK_LIMIT`). It says to answer
  `y` in the flow view terminal (it waits about 12 seconds), or, once that
  question ends, to run the command in the project folder and press Run again,
  and it has no **Run again** while the question is open, since a second
  start is refused then. When the start answers 202 the dialog closes and the
  run is shown; `trust_required` and `trust_declined` turn it into the dialog
  above, and a screen reader hears that change from the page's one alert region
  (the waiting-for-you sentence), since the dialog has no live region of its
  own; any other answer, `trust_pending` included, closes it and shows that
  answer's message under the Run button. After a trust answer or a run,
  the page expects no question for that read of the document, so a second Run
  opens nothing early. A trusted recipe, one the terminal cannot ask about, a
  file saved since the document was read (its `hash` differs), and a server
  that sends neither field (absent means unknown) all open nothing before the
  answer. A resume has no such dialog. The hint only decides whether to show
  the dialog early; the server decides again on every start, and the page
  cannot grant trust.
- An error from the API, whether the run does not start or the reads fail,
  shows in one alert at the top of the Run view, with the sentence the server gave
  and each name in backticks shown as code. A screen reader hears the same
  sentence, without the backticks, from an alert region that `App` keeps
  outside the views, so it is read when it appears even if the Design view is
  open. A failed stage is a result, not an error, so it has no alert. A start
  that gets no answer, or is accepted in a reply the page cannot read, says
  that it is not known whether the run started and asks for a reload, since a
  second start could run the recipe twice. The goal is one line: line breaks
  in the default become spaces, and Enter that ends an input method
  composition starts no run.
- A recipe can be saved while a run goes on. The run works from the file as
  it was saved when it started, so its stages can differ from the ones the
  Design view now draws; the stages of the run are the ones listed here.
- A run goes on while the Design view is open, because the page follows it,
  not the view that draws it. Coming back shows it as it is, with the Goal box
  as it was. Closing the page stops the reading, not the run.

The code follows the ports-and-adapters split of the graph:

- `src/execution/core/` and `src/run-client/` are the core and do no IO: the
  run as the events build it (`run-follow.ts`), how far it has got
  (`run-progress.ts`), the detail and console of a stage, the past runs, the
  sentences of the reasons of a blocked stage, the goal rules and the command
  of a `trust_required` answer. Their ports are `ReadEvents` (read the
  events of a run), `ReadRunState` (read the run itself when there is no
  event stream, or when the events stay quiet), `ReadChecks` (read the state
  of its checks), `ReadRunHarness` (read the harness a past run used),
  `RunMemory` (keep the latest run across a reload), `now` (the time now) and
  `Scheduler` (wait for some milliseconds), so a test moves time by hand and
  nothing sleeps.
  Two tests (`test-support/execution-purity.test.ts` and
  `run-client-purity.test.ts`) fail if they import anything but their own
  modules, the graph core and the wire types, or read a clock, randomness,
  the environment or the network.
- The adapters are `createNextPorts` (`startRun`, `readEvents`,
  `readRunState`, `readChecks`, `readRunHarness` and `listRuns`),
  `timerScheduler`, `Date.now` (given in `App.tsx`), and `sessionRunMemory`,
  which keeps the id of the latest run for the resume after a reload. Of
  these, only `createNextPorts` holds the token. It ends ordinary calls
  after 15 seconds, leaves the long poll to the follower's timeout,
  turns a 409 `already_running` with a `run_id` into `RunAlreadyActive`, and
  turns a 409 `trust_required` into `RunNeedsTrust`.
- `useRunController` keeps the run in `App`, so a change of view cannot stop
  the only follower of a run, and `RunView` draws what it holds. The Design
  and Run views share `WorkflowGate` (loading, error and empty states).

### The Runs place in detail

**Runs** in the top bar is a place of its own, beside Library and Canvas. It
is headed **Runs of <recipe>** and lists the past runs of the open recipe,
newest first, with the state, the start time in the reader's time zone, the
id and the goal of each, and an **Open** control per row. A row also shows how
long its run took and its harness when the server lists them. Opening one
shows its floor: the same drawing and Agent view as the Run view, for that
run. Its head names the recipe, with the goal under it as the list has it.
Its **Details**, shut until opened, give the run id with a copy control, the
harness, start, finish, time taken, exit code, the state of each check (read
from `GET /api/runs/{id}`), whether the file saved now under the same name
differs from the run's own, and the goal. On a server that keeps the params
of a run, the goal is the whole one the run kept, and **Params** lists every
other param value it started with, as text that wraps. The goal and the list
each scroll past 12rem and take the keyboard focus. For a run with only its
goal, **Params** says `None besides the goal`. An older server gives no
params, and the goal is the one in the list. The params are read the first
time the Details are opened, and not again while that run stays open. The
list of runs never shows them. A value the page has not got reads
`Not known`; a run file it could not get reads
`Not read. The page could not get it.`
**All runs** goes back to the list. Leaving the place and coming back
to Canvas returns to the canvas view it was left from.

- The list is `GET /api/runs` as `useRunController` reads it. The place reads
  it again on the way in, and again when a run opened here ends while the list
  still has it running: that list holds the runs of other windows too, so a
  run started or ended elsewhere would otherwise stay as the page last read
  it. The page also re-reads it whenever its own run changes state.
- **Open** and **All runs** each take away the control that was pressed, so the
  focus moves with the screen: the opened run's region takes it on the way in,
  and that row's **Open** control takes it back on the way out, or the list
  itself when a fresh read of `GET /api/runs` no longer has the row. A unit
  test and an e2e test assert each move.
- A run opened here is read through `GET /api/runs/{id}/events` from the first
  event, which is how the page takes a run up again after a reload. The run the
  page is already following is not read a second time: its state comes straight
  from the follower in `App`. An e2e test and a unit test both assert that no
  read is made for it. That follower's state comes with it, so an opened live
  run whose reads stopped shows the same **no longer followed** or **session**
  alert as the Run view, with the same **Follow again**: both places draw them
  from `FollowAlerts`. A run this place follows itself keeps its own wording,
  since it says the reads stopped here.
- The head of an opened run takes its state from that run's own events, and
  falls back to the row of the list only until the first of them is read. The
  list is read again when a run ends, and a read that failed would otherwise
  leave the head saying `Running` beside a floor that says the run passed; the
  warning for that failed read is shown in the opened run too. A run whose
  events stop without a `run_finished` says `Ended`, which is all that is
  known of it.
- **The harness of a past run is the run's own.** Opening a run the page did
  not start takes the `harness` of its row in `GET /api/runs`. An older server
  lists no harness, and the events of a run report none, but `Run.harness`
  does, so for such a row the page reads `GET /api/runs/{id}` once for that
  one field (`readRunHarness`). Until that read lands, and if it fails,
  the Agent tab says the harness it shows is the current setting rather than
  the run's. Only a run this page started itself keeps the session harness,
  which is the one it started on, and reads nothing: a run the page follows
  but did not start, having joined it after a 409 or taken it up again after a
  reload, ran on whatever harness started it, so its harness is read like any
  other run's.
- **A past run is drawn from the file it used.** On a server whose session
  lists `getRunWorkflow`, opening a run the page did not start reads
  `GET /api/runs/{id}/workflow`, which answers with the run's text and
  `changed`. The text is checked with `POST /api/validate`, whose `view` is
  what the floor draws, and the run's events are read only once that is done,
  in the order of that file. When `changed` is true the note above the
  drawing says the file saved now under the same name differs from the run's
  file, or the server could not compare the two, since the server also says
  `changed` when it cannot compare them. A session that lists nothing is not
  asked, because a server from before that list has no such call. A run this
  page started is drawn from
  the file it kept at that moment, as the Run view draws it, and asks for no
  copy.
- **Without that file a past run is drawn against the file as it is saved
  now.** That is a server without the call, a run that kept no copy (404
  `workflow_not_kept`), a copy whose check comes back with no `view`, such as
  the copy of another workflow joined on the Run page, which is checked as
  the root, and any failed or cut-short read. Such a run says, above the
  drawing, that the stages are the file as it is saved now; a stage no event
  of the run named is marked as one the run reported nothing of, in its card
  and in its panel, rather than carrying the `Not run` of a stage that was in
  the run and did not start; and a stage the run's events name that the file
  no longer has is named in that note.
- A run still going that the page is not already following has its own clock
  in this place, ticking every `RUN_TICK_MS`, so its elapsed time moves on
  through a stage that sends nothing for the twenty seconds a long poll can be
  held. A run the list already has as over waits for its events, or for the
  read of the run when they stay quiet, before it shows how far it got or how
  long it took: until the first answer the follower holds a run of pending
  stages, so timing it would say a run the list calls passed is still going.
  The clock stops for a run that cannot be read at all.
- The console lines of a past run are gone a minute after it ended, as the
  contract says, so an older run's console says that no live output is
  available. Its stage states stay, because the server keeps a run's
  `stage_state` and `run_finished` events past that minute.
- **The list shows a duration when the server lists the end.** A row with a
  `finished_at` says `Took m:ss`, from its `started_at` to that end. A running
  row (`finished_at: null`) shows its `Running` state and no figure, because
  the list is not read again on a timer and a figure would go stale. A row
  with no `finished_at` comes from a server older than that field, and reading
  `GET /api/runs/{id}` once per row would be one request per run, up to 200.
  So for such a list the page says to open a run to see how long it took, and
  the opened run shows it, timed from the `run_finished` event of that run.
  The page reads `finished_at` and `harness` as optional, so it works with a
  server that lists them and one that does not.
- **Resume picks a halted run up again.** On a server whose session lists
  `resumeRun`, an opened halted run, a stopped one included, has **Resume**
  in its head. It posts `{}`, so the new run starts at the first stage that
  did not pass. The page follows the new run, as it follows a run it joined,
  and its head says **Resumed from** the old run, which opens on a press.
  The link comes from this page's own resume, so a run resumed elsewhere or
  before a reload names none. A refusal shows in the page's words with the
  fix, never the raw code, and the list of runs is read again. An ask is
  still followed when the person moves on, but not after another recipe
  opened or while a start of the page's own is in flight; a late answer or
  refusal is then said in the page's live region, with the run's id. While
  a run is going, Resume is off with its reason. A resume with no answer, or
  a 202 the page cannot read, may have started a run, so it says the outcome
  is not known and Resume stays off for that run until it is opened again.

### Theme in detail

- `src/theme/tokens.ts` holds every colour, font and radius of the theme, as two
  palettes and the Cloudscape token map built from them. Nothing else names a
  colour of Cloudscape. The colours of the canvas itself are in
  `src/canvas/canvas.css`, with their dark values under
  `:root[data-theme='dark']`. A test checks that they match the palettes.
- `src/theme/install.ts` applies the token map with `applyTheme` from
  `@cloudscape-design/components/theming` (colours, fonts and radii only, with a
  value for each mode), publishes the active palette as `--wf-*` CSS variables,
  and switches the mode with `applyMode` from
  `@cloudscape-design/global-styles`. The root element gets `data-theme`
  (`light` or `dark`) and `color-scheme`; a small script in `index.html` sets
  both before the first paint, so a dark page does not flash white.
- `src/theme/fonts.ts` loads Outfit and JetBrains Mono from the pinned
  `@fontsource/outfit` and `@fontsource/jetbrains-mono` packages (SIL Open Font
  License 1.1). The Latin files are bundled, so the page makes no request to a
  font site.
- The top bar (`src/chrome/TopBar.tsx`) has the product mark and name, the
  Library, Canvas and Runs places, and the **Theme: light** / **Theme: dark**
  button. The first visit follows the system setting (`prefers-color-scheme`).
  Pressing the button saves the mode in local storage (`src/theme/mode.ts`), and
  the saved mode wins from then on. A page that was never switched keeps
  following the system, but only as it was at load: a later change of the system
  setting, or of the choice in another tab, shows after a reload.
- The page header has the uppercase label `Recipes > <recipe>` above the title
  (the page has no separate index, so no crumb is a link), then what the recipe
  is for as the title, with the name of its file beside it in the code font. A
  recipe whose intent says nothing, or still holds the Blank starter's outcome
  line, falls back to the file name alone, and the title is "Workflow canvas"
  until one has loaded. In dark mode that label is drawn on the page's one
  gradient, lavender to sky blue, with near-black words on it; light mode keeps
  it plain. Beside the title are the Design and Run switch, the saved, unsaved
  or running state, and, on Design, **Save** as an outlined pill with **Run** as
  the filled one. **Run** opens the Run view with its goal panel open rather
  than starting a run: a run takes a goal and whatever params the recipe
  declares, and that panel is what asks for them. On Run the header counts the
  stages that passed out of all the run has, and neither Save nor Run is shown
  there. The switch is a tab list drawn as segments: Tab reaches the selected
  one, and the arrow keys, Home and End select another.
- The panes of the side column are labelled in the code font, small and spaced,
  so they read as the labels of a panel.
- The intent is a wider purple card. Each stage is a card with the number of its
  step in the run order, a tile holding the glyph of its agent's kind (the person icon for a gate), its name
  in the code font, `agent · harness` (a gate shows neither), and one line for the stage outcome or the
  first prompt line. A stage with `prompt_file` and no outcome shows no prompt
  text. The card's `title` keeps the full source text.
- The glyph set is in `src/canvas/agent-icon.tsx`, one shape per kind of work
  (`code`, `design`, `test`, `plan`, `read`, and the plain `agent` robot for an
  agent the page ships no glyph for), so a card reads by shape as well as by
  colour. The colour of the tile is still deterministic per agent id. No card
  carries initials or any other two-letter text. The number is drawn from the
  place of the stage in the recipe, so a stage that moves is renumbered, and it
  repeats what the node's accessible name already says (`Stage draft, step 1 of
2, agent k-developer, harness kiro-cli`).
- Run-order ports are green dots, 10 pixels across, in the middle of the top
  edge (in) and the bottom edge (out). A link runs from the bottom edge of one
  card to the top edge of the next. The selected stage has a purple ring, and
  the last stage keeps the mark that says where the run ends.
  `src/canvas/card-shape.ts` holds the card outline, the focus ring sizes and
  the dot size. The keyboard focus ring follows the rounded outline of the card.

Text meets WCAG 2 AA (4.5:1) in both modes, and the edges of controls, nodes,
ports and the selected segment of the switch reach 3:1.
`src/theme/tokens.test.ts` and `test-support/canvas-contrast.test.ts` check each
of these colour pairs for the palettes, the band and the canvas in both modes,
and the end-to-end tests run axe (which checks text contrast) in both modes and
read the colours of the switch.

### End-to-end tests

The tests in `e2e/tests/` drive the production build in headless Chromium.
`playwright.config.ts` builds the app and serves it with `vite preview` on
http://127.0.0.1:4173, so no server needs to be running first. Its `webServer`
list is where a backing service starts when the app needs one.

A launch code works once, so `e2e/global-setup.ts` trades the code of the
config for a session once per run, and the `canvas` fixture of
`e2e/support/fixtures.ts` answers the page's own `POST /api/session` with that
session. Every other call, such as `GET /api/workflow`, reaches the API. A
test that needs the error state opens the page with a wrong code or none.
A test that answers the session call with a token of its own sends the calls
the views make with it (`GET /api/agents`, `GET /api/runs`) on with the token
the server knows, or their 401 drops the session under the test.

Port 4173 must be free, or set `WC_APP_PORT` to another port (`WC_APP_PORT=4300
npm run test:e2e`). The config never reuses a server, so a `vite preview` you
left running on that port makes the run fail at startup; stop it first.

Install the browser once (on Linux add `--with-deps` to also install system
libraries):

```bash
npx playwright install chromium
```

Then `npm run test:e2e`. It has two Playwright projects. `functional`
(`e2e/tests/`) does not save to the stub. `editing` (`e2e/editing/`) does, so it
runs after `functional` has finished; one red functional test makes the editing
tests report "did not run". The editing project runs on one worker
(`workers: 1`), so all its files run one after the other, and
`fullyParallel: false` keeps the tests of each file in order. The `sample`
fixture of `e2e/support/editing-fixtures.ts` still fails a test that finds
itself in another worker, because the stub keeps one workflow for all of them.
To run only the
editing tests, add `--no-deps`, or `functional` runs first as its dependency.
The stub keeps what is saved until it stops, so the fixture puts the sample
workflow back before and after each test, and a test that needs the file changed
by someone else writes it itself (`e2e/support/stub-workflow.ts`, which fails on
a refused call). The editing test saves the prompt of a stage and finds it
again after a reload; the saves that go wrong are covered in the unit tests of
the Design view and its editing core.
A test that says a save "writes nothing" counts the `PUT` requests that the page
sent; the file is checked only where a request reaches the stub. The HTML report
is written to `playwright-report/`; open it with `npx playwright show-report`.
Accessibility is checked with axe-core on each view, on the error state, on the
Run view with a stage running, a stage that stopped the run, a passed run, the
error of the API, a goal that cannot be run and the trust dialog, and in both
theme modes.

The stub runs one run at a time and never fails a stage. So a test that starts
a real run on it waits for the end of the run, and the tests of a stage that
stopped the run, a refused run and a run that is still going answer the run
calls themselves (`e2e/support/run-routes.ts`).
A test that follows a run by reading it scripts the states with
`answerRunStates`, which answers every read with the state it is on until the
test calls `next()`. The test asserts each state on screen before it steps, so
neither the poll rate nor another reader of `GET /api/runs/{id}` can skip a
state, and each answer carries the index of the state it holds.
A test that starts another run on the stub must also wait for its end, or the
next test gets a 409. For the same reason, if that one test fails and Playwright
retries it, the retry gets a 409 and follows the run still going.

Shared page objects and helpers live in `e2e/support/`. New tests should
extend them rather than repeat selectors: import `test` and `expect` from
`e2e/support/fixtures.ts` to get a `canvas` fixture that has already opened
the app.

### Screenshots

`npm run screenshots` saves full-page PNGs to `e2e/screenshots/`, drawn from
the stub, at 1280x800 with animations frozen. The runs in the Run view
captures answer with fixed replies, so no capture depends on the clock of the
stub. The Design view is saved as it opens (`next-design.png`), in the dark
theme (`next-design-dark.png`, after the theme button is pressed), with the
keys of a stage (`next-design-properties.png`), with the prompt of a
`hello-plan` stage being edited (`next-design-prompt.png`) and with a stage
that reads its prompt from a file (`next-design-prompt-file.png`). It is also
saved with unsaved edits (`next-design-editing.png`, and
`next-design-editing-dark.png` in the dark theme), after a save
(`next-design-saved.png`), with a problem the server found
(`next-design-problems.png`), when the file changed on disk
(`next-design-conflict.png`) and with a change it cannot write in place
(`next-design-not-in-place.png`). The Run view is saved before a run
(`next-run-idle.png`), while the first stage runs (`next-run-running.png`),
after the run passed (`next-run-passed.png`, and
`next-run-passed-dark.png` in the dark theme), after a stage stopped the run
(`next-run-halted.png`), on its Stages tab (`next-run-stages.png`), with the
trust dialog open (`next-run-trust-required.png`) and waiting for the person
after that dialog is closed (`next-run-waiting.png`, and
`next-run-waiting-dark.png` in the dark theme). The Runs place is saved as its list
(`next-runs-list.png`) and with a past run opened on its floor
(`next-runs-opened.png`, and `next-runs-opened-dark.png` in the dark theme).
Pull request descriptions embed these files,
so regenerate and commit them when the UI changes. The captures that the user
guide shows draw a `rate-limit` recipe from `e2e/support/docs-recipe.ts`
instead of the stub's `hello`, so the guide shows real work.

The New recipe wizard is saved on its details step
(`next-new-workflow-details.png`) and on its review step
(`next-new-workflow-review.png`, and `next-new-workflow-review-dark.png` in
the dark theme).

Only that script writes the PNGs. It uses its own config,
`playwright.screenshots.config.ts`, so `npm run test:e2e`, a bare
`npx playwright test` and editor integrations never touch committed files.

The capture waits until the bundled Outfit and JetBrains Mono faces are loaded
and turns off text hinting and LCD smoothing, so the PNGs come out
byte-identical on different machines and in CI. CI regenerates them, uploads
that set as the `screenshots` artifact, and fails when it differs from the
committed files.

Captures with a dialog open, such as `next-run-trust-required.png` and the
three New recipe ones, are the exception. With a dialog open, an arm64 host
draws the dimmed page in the tiles next to the dialog one level of colour off
from CI, which runs on x86-64. The committed file is the one CI draws, so on
an arm64 host take it from the `screenshots` artifact of a CI run instead of
committing your own.

The comparison is byte-exact, so CI fails if a committed screenshot differs by
even one byte. After a toolchain bump (Playwright, Chromium, fonts or Node), run
`npm run screenshots` and commit the new images.
