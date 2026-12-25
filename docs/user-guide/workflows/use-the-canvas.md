<!-- SPDX-License-Identifier: Apache-2.0 -->

# Use the canvas (Preview)

[← Workflows](README.md)

The canvas can change between releases.

The canvas is a page in your browser. It draws a recipe as a column of stage cards, lets you edit it,
and runs it. The page talks only to a small server that `konductor flow view` starts on your own
machine.

---

## Contents

1. [Start the canvas](#start-the-canvas)
2. [The start screen](#the-start-screen)
3. [The Library](#the-library)
4. [Make a new recipe](#make-a-new-recipe)
5. [Edit in Design](#edit-in-design)
6. [Draw a loop](#draw-a-loop)
7. [Add a gate](#add-a-gate)
8. [Run a recipe](#run-a-recipe)
9. [Trust, when you press Run](#trust-when-you-press-run)
10. [Watch a run](#watch-a-run)
11. [Answer a gate](#answer-a-gate)
12. [Type to a stage](#type-to-a-stage)
13. [Stop a run](#stop-a-run)
14. [Past runs](#past-runs)
15. [Resume a halted run](#resume-a-halted-run)
16. [On a remote host](#on-a-remote-host)
17. [Keep it safe](#keep-it-safe)

---

## Start the canvas

Install konductor with `scripts/konductor-install.sh`, or run `konductor update --cli`. The page is built into the program.

The project must be a git project with a `.konductor/` folder. Run `konductor init` there once. Then:

```bash
konductor flow view
```

It prints one address, such as `http://127.0.0.1:34227/#<code>`. Open it in your browser within 60
seconds. No browser opens by itself. The code works once.

- To open one recipe at the start, name it: `konductor flow view my-recipe`.
- If you installed Konductor for both Kiro CLI and Claude Code, or for neither, add
  `--harness kiro-cli` or `--harness claude`.
- Keep the terminal open. Press Ctrl+C there to end the server and any run it started.

---

## The start screen

![The start screen](../../../workflow-canvas/e2e/screenshots/next-start.png)

The page opens on **How do you want to start?** It offers four ways:

- **Blank**: press **Start blank** and give a name. It makes a recipe with one stage and opens it in Design.
- **Copy from Library** opens the Library. The copy you make opens in Design.
- **Start from Library** opens the Library too. The copy opens in Run.
- **Open yours** lists the recipes of this project and of all your projects.

The top bar has three places: **Library**, **Canvas** and **Runs**.

---

## The Library

![The Library](../../../workflow-canvas/e2e/screenshots/next-library.png)

The Library lists the recipes that ship with `konductor`. Open one to read it. A Library recipe is
read-only. To change or run it on the canvas, press **Copy and edit**
(or **Copy and run**, after Start from Library) and give the copy a name. The copy
goes into `.konductor/workflows/` of the project.

Recipes marked **Upcoming** do not run in this build. Each says what it waits for.

---

## Make a new recipe

![The New recipe wizard](../../../workflow-canvas/e2e/screenshots/next-new-workflow-details.png)

**New recipe** in the Library opens a wizard. Step 1 asks for a name, the outcome of a run, and a starter
recipe. Step 2 shows the file it will write. **Create** writes it and opens it in Design.

A new recipe starts untrusted. See [Trust, when you press Run](#trust-when-you-press-run).

---

## Edit in Design

![The Design view](../../../workflow-canvas/e2e/screenshots/next-design.png)

Design shows the recipe as cards, one per stage, in run order.

- Pick a card to edit its stage in the side panel, such as its agent and its prompt.
- Add a stage from the **Components** tray on the left.
- The **YAML** tab shows the file as text, and you can edit it there too.
- The pill next to **Save** says whether you have changes to save, such as **Unsaved changes** or **Saved**.
- **Save** writes the file.

---

## Draw a loop

![A loop in Design](../../../workflow-canvas/e2e/screenshots/next-design-loop.png)

Pick the stage that judges the work, such as a review, and set **on_fail** in the side panel to the stage the run
goes back to. **max_iterations** and **on_exhausted** turn on then; leave them alone to keep the defaults, 3 passes
and `halt`. A dashed edge runs from the stage back to the one it names, with the most passes on it. Set **on_fail**
to **None** to take all three keys out. [Loops](README.md#loops) says what each key does.

![The passes of a loop in a run](../../../workflow-canvas/e2e/screenshots/next-run-loop.png)

In a run, a stage of the loop says which pass it is on, such as **pass 2 of 3**, and lists its earlier passes with
the reason each one failed. Pick a pass under **Kept output** to read what that pass gave back.

---

## Add a gate

![A Human review stage in Design](../../../workflow-canvas/e2e/screenshots/next-design-gate-review.png)

In the components tray, drag **Human review** or **Human input** onto the drawing, or press Enter on one to add it at
the end. To change the kind of a stage that is there, pick it and choose **Agent**, **Human review** or **Human input**
in the side panel. The change asks first, and clears the keys that the new kind does not take. A gate has a box for the
instruction the person reads, and a person mark on its card. A review has an optional note file. An input has a list of
questions, each with a name and a file, up to 8. **Human input** is turned off, with the reason, for a stage that is in a loop or has one, because a
repeat would ask the same questions again. [Human gates](README.md#human-gates) says what each kind does.

---

## Run a recipe

![The Run panel with its params](../../../workflow-canvas/e2e/screenshots/next-run-params.png)

Press **Run** in the page header. A panel opens with a **Goal** box and a box for each param the recipe
asks for. Defaults are filled in. Press **Run** in the panel to start.

A run uses the saved file. Save your edits first.

---

## Trust, when you press Run

Some recipes run only after you approve them. A recipe in your project is one of them. See
[Trust](README.md#trust) for the full list.

When you press Run on such a recipe, the page opens **Trust this recipe to run it**. The terminal that
runs `flow view` shows the recipe text and asks you to answer `y` or `n`. You have about 12 seconds.
Your approval covers the recipe text only. The goal and params of each run are not covered. Read them
under 'Filled in for each Run' before you answer.

- Answer `y`, and the run starts.
- Answer `n`, and the dialog says the recipe was not trusted.
- If nobody answers, or `flow view` cannot ask, the dialog gives a command instead:

![The trust dialog](../../../workflow-canvas/e2e/screenshots/next-run-trust-required.png)

After a timeout, press **Run again** to be asked again. Or run the `konductor flow trust <name>` command in a terminal, answer its question, and press **Run again**. **Copy** copies the command. The page itself cannot trust a recipe.
If you close the dialog, **Trust this recipe** on the page opens it again.

If you save a change, you are asked again.

---

## Watch a run

![An active run](../../../workflow-canvas/e2e/screenshots/next-run-running.png)

Each stage card shows its state and its latest lines. Pick a card to see that stage in the
**Agent view** on the side: what it is doing now, how long it has taken, and what its agent prints. A gate stage has
no agent, so its panel shows the gate while it waits.

When an agent stage has passed or is blocked, **Kept output** shows what its session gave back.

---

## Answer a gate

![A run waiting for a review](../../../workflow-canvas/e2e/screenshots/next-run-gate-review.png)

A run that reaches a gate shows a notice that says the run is waiting for a person, with an **Open the gate** button. The stage reads **waiting for you**, and shows the instruction and the time left of the 60 minutes.
For a review, press **Approve** or **Reject**, and type a note if the stage has a note file. For an input, fill in
one box for each question and press **Send**. An answer can have several lines. A refused answer, such as one with a
control character, says why and leaves the gate waiting.

**Stop run** stays in the header while a run waits. A run that you started in a terminal with `flow run` takes its
answers there, and the page says so. The runs list shows a run that waits as waiting for a person, and offers no Resume for it.

---

## Type to a stage

![A message box under a stage](../../../workflow-canvas/e2e/screenshots/next-run-typed-input.png)

You can send a message to a stage while it runs, when all of these hold:

- the stage sets `typed_input: true` in the recipe
- the run uses the `claude` harness, with Claude Code 2.1.259 or later
- the run was started from the canvas

A box then shows under the stage's output. Enter sends. Shift+Enter adds a line. The agent reads the
message when its current step ends. On `kiro-cli`, or in a
run started with `flow run` in a terminal, the box stays off and says why.

A recipe with such a stage always needs trust.

---

## Stop a run

![Stop run in the header](../../../workflow-canvas/e2e/screenshots/next-run-stoppable.png)

While a run is active, **Run** in the header turns into **Stop run**. Press it to ask the run to stop. The
run ends its open session, marks that stage `STOPPED` and halts. This can take about 12 seconds.

Closing the page does not stop a run. It only stops the page from reading it.

---

## Past runs

![The list of runs](../../../workflow-canvas/e2e/screenshots/next-runs-list.png)

**Runs** in the top bar lists the past runs of the open recipe, newest first. Press **Open** on a row to
see that run as it ended. **All runs** goes back to the list.

![The Details of a run](../../../workflow-canvas/e2e/screenshots/next-runs-details-params.png)

**Details** gives the run id, the harness, the times, the exit code, the checks, the goal and the
**Params** the run started with.

![The kept output of a stage](../../../workflow-canvas/e2e/screenshots/next-run-stage-kept-output.png)

Pick a stage to read its **Kept output**, which starts with the prompt its session was given.

---

## Resume a halted run

Open a halted run in **Runs**. A stopped run counts as halted. Press **Resume** in its head.

Resume starts a new run. It begins at the first stage that did not pass, and keeps the stages that
passed, with their outputs. It uses the recipe and the params the old run kept. The new run's head
says **Resumed from** and links to the old run.

Resume is refused when the recipe file has changed since the old run, or when an output of a passed
stage is gone or has changed.

Resume is off while another run is active, and says why.

---

## On a remote host

The server listens on `127.0.0.1` only. To use the canvas on a remote host, forward one port over
`ssh`, with the same number on both ends:

```bash
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:8123:127.0.0.1:8123 <host>
```

Then on the host:

```bash
konductor flow view --port 8123
```

Open the printed address in the browser on your own machine. Open the tunnel first, because the code
in the address lasts 60 seconds. A tunnel with two different numbers is refused. A port someone else
holds makes `flow view` exit `74`.

---

## Keep it safe

- **The address is a key.** Anyone who opens it within 60 seconds gets the page and can run recipes. Do
  not paste it anywhere others can read.
- **An agent stage runs with your rights.** Read a recipe before you trust it, as you would a script.
- **Secrets.** Kept output hides values that look like secrets. This is best effort, and it can miss
  one. Do not type secrets into a goal, a param or a message.
- **The page folder.** `flow view` will not serve a page folder it found itself when every user can
  write to it. A folder you name with `KONDUCTOR_CANVAS_DIR` is not checked, so keep it writable by you
  only.

When `flow view` stops with an error, see
[Troubleshooting](../troubleshooting.md#10-konductor-flow-exits-64-74-75-or-77).

---

[← Workflows](README.md)
