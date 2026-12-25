# SPDX-License-Identifier: Apache-2.0
"""The Workflows (Preview) chapter and its follow-on edits, as exact-match HTML bundle edits.

Content mirrors docs/user-guide/workflows/{README,use-the-canvas}.md and the workflow
lines added to the other guide pages. The two new pages are REF_PAGES entries built
with the page's own ``sec()`` helper; ``sec()`` gains an ``imgs`` list so the canvas
page can show the screenshots its Markdown links.

Imported by ``sync-html-content.py``; every entry is (label, old, new) and must match
exactly once. These run first: they rewrite text that later entries pin as their
result, and those entries' results already include these edits.
"""

import json

# The Markdown links the screenshots by a path outside docs/, which GitHub Pages does
# not serve. shortcut: pinned to a commit that holds these PNGs, so the pictures do not
# move when the e2e captures are retaken. The Design, Library and gate captures are not on
# main, so this is the commit of the release PR that took them. Re-pin to a
# main commit once it merges.
_SHOTS = (
    "https://raw.githubusercontent.com/aws-solutions/konductor/"
    "930531cfa8b9c7c4870d1dd4ad3aee389c5e22fa/workflow-canvas/e2e/screenshots/"
)


# The two pages sit between these markers in a bundle, so a later run swaps them in place. The edit that adds
# them appends, and an append whose text changed would otherwise add a second copy of both pages.
PAGES_BEGIN = "/* wf-pages-begin */\n"
PAGES_END = "/* wf-pages-end */\n"


def strip_pages(page):
    """The bundle without the pages between the markers, so that the edit that adds them adds the current ones."""
    start = page.find(PAGES_BEGIN)
    if start < 0:
        return page
    end = page.find(PAGES_END, start)
    if end < 0:
        raise ValueError("the bundle has the begin marker of the Workflows pages and no end marker")
    return page[:start] + page[end + len(PAGES_END) :]


def _img(name, alt):
    return {"src": _SHOTS + name, "alt": alt}


def _sec(sid, short, title, **o):
    return f"      sec({json.dumps(sid)}, {json.dumps(short)}, {json.dumps(title)}, {json.dumps(o, ensure_ascii=False)})"


def _page(key, eyebrow, title, intro, prev, nxt, sections):
    body = ",\n".join(sections)
    return (
        f"  {json.dumps(key)}: {{\n"
        f"    eyebrow: {json.dumps(eyebrow)}, title: {json.dumps(title)},\n"
        f"    intro: {json.dumps(intro, ensure_ascii=False)},\n"
        f"    prev: {json.dumps(prev)}, next: {json.dumps(nxt)},\n"
        f"    sections: [\n{body}\n    ]\n  }},\n"
    )


_WORKFLOWS = _page(
    "workflows", "WORKFLOWS / PREVIEW", "Workflows (Preview)",
    "A workflow lets the konductor CLI run work for you, step by step, with no chat. You write the steps once in a file, and Konductor runs them the same way each time. Workflows can change between releases. Not in this build, at the end of this page, lists what is missing.",
    ["sop-orch", "Orchestration and orientation"], ["wf-canvas", "Use the canvas"],
    [
        _sec("wf-words", "The words", "The words", h1="WORD", h2="WHAT IT IS", rows=[
            {"k": "Recipe", "v": "A YAML file that lists stages. The command line and the file paths call it a workflow."},
            {"k": "Stage", "v": "One step of a recipe. An agent stage hands its prompt to one Konductor agent, in a fresh session. A gate stage asks a person."},
            {"k": "Run", "v": "One start of a recipe, from its first stage, or the stage a resume starts at, to its end. Stages run one after the other. A blocked stage halts the run, unless a loop sends the run back."},
            {"k": "Goal and params", "v": "What you give a run when you start it. The goal says what the run should achieve. Params are the other values the recipe asks for."},
            {"k": "Trust", "v": "Your approval of a recipe before it runs. Konductor asks again when the recipe text changes."},
            {"k": "Library", "v": "The recipes that ship inside konductor. You name one as library/<name>."},
            {"k": "Canvas", "v": "A page in your browser that shows a recipe as a drawing, and runs it."},
        ]),
        _sec("wf-sops", "Recipes and SOPs", "Recipes and SOPs",
             paras=["Both describe multi-step work. They run in different ways."],
             h1="ROW", h2="SOP · RECIPE", rows=[
                 {"k": "Started by", "v": "SOP: you, in a Kiro CLI or Claude Code chat · Recipe: konductor flow run or the canvas"},
                 {"k": "Who keeps order", "v": "SOP: the agent, following the SOP text · Recipe: the konductor CLI, one stage at a time"},
                 {"k": "Sessions", "v": "SOP: one chat · Recipe: one fresh session per agent stage"},
                 {"k": "Pages", "v": "SOP: SOP workflows · Recipe: this chapter"},
             ],
             note="Each Library recipe has the name of an SOP, such as library/k-plan. It is that SOP's job, written as stages the CLI runs."),
        _sec("wf-terminal", "Run from the terminal", "Run a recipe from the terminal",
             paras=["You need konductor from Quick Start, and Kiro CLI or Claude Code with the Konductor agents installed.",
                    "Run a Library recipe in a git project. k-plan breaks a goal into tasks, and asks for an objective. After you build the feature, k-code-review-workflow reviews the change. The project needs a .konductor/ folder, so run konductor init there once first:"],
             code='konductor flow trust library/k-plan\nkonductor flow run library/k-plan --goal "Plan rate limiting for the API" --param objective="Add per-client rate limiting to the HTTP API, with tests and a config setting for the limit"\nkonductor flow trust library/k-code-review-workflow\nkonductor flow run library/k-code-review-workflow --goal "Review the rate limiting change"',
             bullets=["konductor flow check <name> reads a recipe and lists each problem with its place in the file.",
                      "flow trust shows what a recipe will run and asks you to approve it. See Trust.",
                      "flow run runs each stage in turn and prints where it is. k-plan writes its plan to work-plan.md, and its notes to plan/. k-code-review-workflow writes its report to code-review-report.md.",
                      "Names. A bare name such as my-recipe is looked up in .konductor/workflows/ of the project, then in ~/.konductor/workflows/, then in the Library. library/<name> names a Library recipe only.",
                      "Params. Give --param name=value once for each param. A param you leave out takes its default. A required param with no default must be given. konductor flow show <name> prints the recipe as JSON, params included.",
                      "Harness. If you installed Konductor for both Kiro CLI and Claude Code, or for neither, add --harness kiro-cli or --harness claude. With one install, that one is used."],
             note="To write your own recipe, follow Your first workflow (docs/guides/your-first-workflow.md in the repository). It walks through a small one with no AI first."),
        _sec("wf-trust", "Trust", "Trust",
             paras=["An agent stage runs an agent with your rights. So some recipes run only after you approve them:"],
             bullets=["every recipe in the project's .konductor/workflows/",
                      "every recipe with a run check, which starts a program",
                      "every recipe with a stage that sets typed_input: true",
                      "every recipe, when the repository has tool configuration files"],
             note="konductor flow trust <name> shows what the recipe will run and asks. Your approval is kept in ~/.konductor/trust.json, for this project only. If the recipe text changes, Konductor asks again. konductor flow trust --revoke <name> removes it. flow run also asks, when it runs in a terminal. With no terminal, an untrusted recipe exits 77."),
        _sec("wf-stop", "Stop and verify a run", "Stop and verify a run",
             bullets=["Stop. konductor flow stop <run-id> asks a run to stop. The run ends its open session, marks that stage STOPPED and halts. This can take about 12 seconds. Ctrl+C in the terminal of flow run stops it too.",
                      "Verify. konductor flow verify <run-id> runs the recipe's checks again, once, and prints passed, failed or unverified (the recipe has no check).",
                      "Resume. A halted run can be picked up again from the canvas only. See Resume a halted run on Use the canvas."],
             note="The run id is the name of the run's folder in .konductor/runs/."),
        _sec("wf-loops", "Loops", "Loops",
             paras=["A loop sends the run back to an earlier stage when a stage fails, and runs the stages in between again, up to a limit. Set the keys on the stage that judges the work, such as a review:"],
             h1="KEY", h2="WHAT IT DOES", rows=[
                 {"k": "on_fail", "v": "The stage to go back to: this stage or an earlier one."},
                 {"k": "max_iterations", "v": "The most passes, the first one included, from 2 to 20. It defaults to 3."},
                 {"k": "on_exhausted", "v": "What happens when the last pass fails. halt, the default, ends the run. continue runs the later stages, and the run still ends halted."},
             ],
             codeLang="YAML",
             code="  - name: review\n    agent: k-quality-assurance\n    outputs:\n      review: REVIEW.md\n    done_when: [review-passes]\n    on_fail: write\n    max_iterations: 3\n    on_exhausted: halt",
             bullets=["workflow-engine/examples/hello-loop.yml writes a README section and reviews it, and goes back to write until the review passes. The stage above is its review.",
                      "A pass fails when the stage gives no valid result or its result says failure, a declared output is missing or unchanged, or a done_when check fails. A failed session, a timeout, a stop and a check that cannot start end the run at once, with no repeat.",
                      "Only a failure of the stage with on_fail sends the run back. Any other stage of the loop halts the run when it is blocked, as outside a loop.",
                      "Each later pass gets two lines in its prompt: which pass it is, and why the last one failed.",
                      "A loop that runs out of passes leaves its stage blocked with LOOP_EXHAUSTED, and the run exits 1.",
                      "Loops do not nest or share a stage, and a run can start at most 100 sessions. flow check reports a file that breaks either rule.",
                      "To watch one repeat with no AI, copy hello-loop.yml into .konductor/workflows/ of a new, empty git project and hello-loop.fake.json into its root, then run there: konductor flow run hello-loop --harness fake --fake-script hello-loop.fake.json"],
             note="The canvas edits the three keys too. See Draw a loop on Use the canvas."),
        _sec("wf-gates", "Human gates", "Human gates",
             paras=["A gate is a stage that waits for a person. It starts no session and costs no tokens. A stage has one of two gate keys in place of agent. The value is the instruction the person reads:"],
             h1="KEY", h2="WHAT IT ASKS FOR", rows=[
                 {"k": "human_review", "v": "A decision, approve or reject, and an optional note."},
                 {"k": "human_input", "v": "A typed answer for each file in its outputs, one question for each, in the order the file lists them. A stage takes up to 8."},
             ],
             codeLang="YAML",
             code="  - name: scope\n    human_input: Which part of the code should the README section cover?\n    outputs:\n      area: SCOPE.md\n  - name: approve\n    human_review: Read README.md. Approve it, or reject it and say what to fix.\n    outputs:\n      note: REVIEW-NOTES.md\n    on_fail: write\n    max_iterations: 3\n    on_exhausted: halt",
             bullets=["workflow-engine/examples/hello-gate.yml asks which part of the code to cover, has an agent write about it, and asks you to approve the result. The stages above are its first and last.",
                      "A stage with human_input must declare outputs. Each answer is written to its file, and a later stage can read it. A human_review stage may declare one output, which holds your note.",
                      "Reject blocks a human_review stage with REJECTED, which halts the run. Add on_fail and the run goes back to the stage it names, up to max_iterations passes, and asks again on each pass. human_input takes no loop keys and cannot sit inside a loop.",
                      "A gate takes only name, its kind key, outcome, outputs and, for human_review, the loop keys. A review's on_exhausted must be halt. A gate has no prompt and no agent.",
                      "flow run asks at the terminal, one question at a time, on standard error. An answer is one line of at most 2048 characters. A run that flow view started takes its answers in the canvas, and there an answer can have several lines. With no terminal to ask at, flow run on a real harness exits 64 and names the first gate.",
                      "A gate waits at most 60 minutes. After that its stage is blocked with TIMEOUT and the run halts. flow stop ends the wait at once, and ending input (Ctrl-D) at a question blocks the stage with NEEDS_PERSON.",
                      "What you type goes to the files and nowhere else. It is not put in a prompt or a log.",
                      "To watch a gate with no AI and no typing, copy hello-gate.yml into .konductor/workflows/ of a new, empty git project and hello-gate.fake.json into its root, then run there. The script answers the question, rejects the first draft and approves the second: konductor flow run hello-gate --harness fake --fake-script hello-gate.fake.json"],
             note="The canvas edits and answers gates too. See Answer a gate on Use the canvas."),
        _sec("wf-paths", "Where things are kept", "Where things are kept", h1="PATH", h2="WHAT IT HOLDS", rows=[
            {"k": ".konductor/workflows/<name>.yml", "v": "Recipes of this project"},
            {"k": "~/.konductor/workflows/<name>.yml", "v": "Your recipes for all projects"},
            {"k": ".konductor/runs/<run-id>/state.json", "v": "The state of one run"},
            {"k": ".konductor/runs/<run-id>/stages/", "v": "What each stage gave back, for the newest 20 runs"},
            {"k": "~/.konductor/trust.json", "v": "The recipes you trusted"},
        ], note="Kept stage output hides values that look like secrets. This is best effort, and it can miss a short secret. The values of --goal and --param show as <hidden> in ~/.konductor/logs/konductor.log."),
        _sec("wf-exit", "Exit codes", "Exit codes", h1="CODE", h2="MEANING FOR FLOW", rows=[
            {"k": "0", "v": "No errors, or the run passed"},
            {"k": "1", "v": "The run halted, flow verify said failed, or flow stop found no active run"},
            {"k": "64", "v": "A usage error, such as a name that matches no recipe, or no .konductor/ in the git project (run konductor init)"},
            {"k": "65", "v": "The recipe has errors. flow check lists them"},
            {"k": "74", "v": "flow view found no page, could not unpack the page in the program, would not serve it, or could not use the port. Also a trust record that cannot be kept, or no usable HOME"},
            {"k": "75", "v": "Another run is active in this project"},
            {"k": "77", "v": "The recipe is not trusted: you said no, there was no terminal, or a --trust hash did not match. Also a project root that is your home folder"},
        ], note="The CLI reference has the codes of every command."),
        _sec("wf-later", "Not in this build", "Not in this build",
             paras=["This build does not have the items below. flow check reports each key it does not read as NOT_SUPPORTED_BY_THIS_BUILD."],
             bullets=["parallel stages (parallel)",
                      "one recipe that uses another (uses)", "a model for each stage (model)", "resume from the terminal"],
             note="Next: Use the canvas."),
    ],
)

_CANVAS = _page(
    "wf-canvas", "WORKFLOWS / USE THE CANVAS", "Use the canvas (Preview)",
    "The canvas is a page in your browser. It draws a recipe as a column of stage cards, lets you edit it, and runs it. The page talks only to a small server that konductor flow view starts on your own machine. The canvas can change between releases.",
    ["workflows", "Workflows (Preview)"], ["agents", "Agents reference"],
    [
        _sec("cv-start", "Start the canvas", "Start the canvas",
             paras=["Install konductor with scripts/konductor-install.sh, or run konductor update --cli. The page is built into the program.",
                    "The project must be a git project with a .konductor/ folder. Run konductor init there once. Then:"],
             code="konductor flow view",
             bullets=["It prints one address, such as http://127.0.0.1:34227/#<code>. Open it in your browser within 60 seconds. No browser opens by itself. The code works once.",
                      "To open one recipe at the start, name it: konductor flow view my-recipe.",
                      "If you installed Konductor for both Kiro CLI and Claude Code, or for neither, add --harness kiro-cli or --harness claude.",
                      "Keep the terminal open. Press Ctrl+C there to end the server and any run it started."]),
        _sec("cv-home", "The start screen", "The start screen",
             paras=["The page opens on How do you want to start? It offers four ways:"],
             bullets=["Blank: press Start blank and give a name. It makes a recipe with one stage and opens it in Design.",
                      "Copy from Library opens the Library. The copy you make opens in Design.",
                      "Start from Library opens the Library too. The copy opens in Run.",
                      "Open yours lists the recipes of this project and of all your projects."],
             imgs=[_img("next-start.png", "The start screen")],
             note="The top bar has three places: Library, Canvas and Runs."),
        _sec("cv-library", "The Library", "The Library",
             paras=["The Library lists the recipes that ship with konductor. Open one to read it. A Library recipe is read-only. To change or run it on the canvas, press Copy and edit (or Copy and run, after Start from Library) and give the copy a name. The copy goes into .konductor/workflows/ of the project.",
                    "Recipes marked Upcoming do not run in this build. Each says what it waits for."],
             imgs=[_img("next-library.png", "The Library")]),
        _sec("cv-new", "Make a new recipe", "Make a new recipe",
             paras=["New recipe in the Library opens a wizard. Step 1 asks for a name, the outcome of a run, and a starter recipe. Step 2 shows the file it will write. Create writes it and opens it in Design."],
             imgs=[_img("next-new-workflow-details.png", "The New recipe wizard")],
             note="A new recipe starts untrusted. See Trust, when you press Run."),
        _sec("cv-design", "Edit in Design", "Edit in Design",
             paras=["Design shows the recipe as cards, one per stage, in run order."],
             bullets=["Pick a card to edit its stage in the side panel, such as its agent and its prompt.",
                      "Add a stage from the Components tray on the left.",
                      "The YAML tab shows the file as text, and you can edit it there too.",
                      "The pill next to Save says whether you have changes to save, such as Unsaved changes or Saved.",
                      "Save writes the file."],
             imgs=[_img("next-design.png", "The Design view")]),
        _sec("cv-loop", "Draw a loop", "Draw a loop",
             paras=["Pick the stage that judges the work, such as a review, and set on_fail in the side panel to the stage the run goes back to. max_iterations and on_exhausted turn on then; leave them alone to keep the defaults, 3 passes and halt. A dashed edge runs from the stage back to the one it names, with the most passes on it. Set on_fail to None to take all three keys out. Loops, on the Workflows page, says what each key does.",
                    "In a run, a stage of the loop says which pass it is on, such as pass 2 of 3, and lists its earlier passes with the reason each one failed. Pick a pass under Kept output to read what that pass gave back."],
             imgs=[_img("next-design-loop.png", "A loop in Design"),
                   _img("next-run-loop.png", "The passes of a loop in a run")]),
        _sec("cv-gate", "Add a gate", "Add a gate",
             paras=["In the components tray, drag Human review or Human input onto the drawing, or press Enter on one to add it at the end. To change the kind of a stage that is there, pick it and choose Agent, Human review or Human input in the side panel. The change asks first, and clears the keys that the new kind does not take. A gate has a box for the instruction the person reads, and a person mark on its card. A review has an optional note file. An input has a list of questions, each with a name and a file, up to 8.",
                    "Human input is turned off, with the reason, for a stage that is in a loop or has one, because a repeat would ask the same questions again. Human gates on the Workflows page says what each kind does."],
             imgs=[_img("next-design-gate-review.png", "A Human review stage in Design")]),
        _sec("cv-run", "Run a recipe", "Run a recipe",
             paras=["Press Run in the page header. A panel opens with a Goal box and a box for each param the recipe asks for. Defaults are filled in. Press Run in the panel to start."],
             imgs=[_img("next-run-params.png", "The Run panel with its params")],
             note="A run uses the saved file. Save your edits first."),
        _sec("cv-trust", "Trust, when you press Run", "Trust, when you press Run",
             paras=["Some recipes run only after you approve them. A recipe in your project is one of them. See Trust on the Workflows page for the full list.",
                    "When you press Run on such a recipe, the page opens Trust this recipe to run it. The terminal that runs flow view shows the recipe text and asks you to answer y or n. You have about 12 seconds. Your approval covers the recipe text only. The goal and params of each run are not covered. Read them under 'Filled in for each Run' before you answer."],
             bullets=["Answer y, and the run starts.", "Answer n, and the dialog says the recipe was not trusted.",
                      "If nobody answers, or flow view cannot ask, the dialog gives a command instead:"],
             imgs=[_img("next-run-trust-required.png", "The trust dialog")],
             note="After a timeout, press Run again to be asked again. Or run the konductor flow trust <name> command in a terminal, answer its question, and press Run again. Copy copies the command. The page itself cannot trust a recipe. If you close the dialog, Trust this recipe on the page opens it again. If you save a change, you are asked again."),
        _sec("cv-watch", "Watch a run", "Watch a run",
             paras=["Each stage card shows its state and its latest lines. Pick a card to see that stage in the Agent view on the side: what it is doing now, how long it has taken, and what its agent prints. A gate stage has no agent, so its panel shows the gate while it waits.",
                    "When an agent stage has passed or is blocked, Kept output shows what its session gave back."],
             imgs=[_img("next-run-running.png", "An active run")]),
        _sec("cv-answer", "Answer a gate", "Answer a gate",
             paras=["A run that reaches a gate shows a notice that says the run is waiting for a person, with an Open the gate button. The stage reads waiting for you, and shows the instruction and the time left of the 60 minutes. For a review, press Approve or Reject, and type a note if the stage has a note file. For an input, fill in one box for each question and press Send. An answer can have several lines. A refused answer, such as one with a control character, says why and leaves the gate waiting.",
                    "Stop run stays in the header while a run waits. A run that you started in a terminal with flow run takes its answers there, and the page says so. The runs list shows a run that waits as waiting for a person, and offers no Resume for it."],
             imgs=[_img("next-run-gate-review.png", "A run waiting for a review")]),
        _sec("cv-type", "Type to a stage", "Type to a stage",
             paras=["You can send a message to a stage while it runs, when all of these hold:"],
             bullets=["the stage sets typed_input: true in the recipe",
                      "the run uses the claude harness, with Claude Code 2.1.259 or later",
                      "the run was started from the canvas"],
             imgs=[_img("next-run-typed-input.png", "A message box under a stage")],
             note="A box then shows under the stage's output. Enter sends. Shift+Enter adds a line. The agent reads the message when its current step ends. On kiro-cli, or in a run started with flow run in a terminal, the box stays off and says why. A recipe with such a stage always needs trust."),
        _sec("cv-stop", "Stop a run", "Stop a run",
             paras=["While a run is active, Run in the header turns into Stop run. Press it to ask the run to stop. The run ends its open session, marks that stage STOPPED and halts. This can take about 12 seconds."],
             imgs=[_img("next-run-stoppable.png", "Stop run in the header")],
             note="Closing the page does not stop a run. It only stops the page from reading it."),
        _sec("cv-runs", "Past runs", "Past runs",
             paras=["Runs in the top bar lists the past runs of the open recipe, newest first. Press Open on a row to see that run as it ended. All runs goes back to the list.",
                    "Details gives the run id, the harness, the times, the exit code, the checks, the goal and the Params the run started with.",
                    "Pick a stage to read its Kept output, which starts with the prompt its session was given."],
             imgs=[_img("next-runs-list.png", "The list of runs"),
                   _img("next-runs-details-params.png", "The Details of a run"),
                   _img("next-run-stage-kept-output.png", "The kept output of a stage")]),
        _sec("cv-resume", "Resume a halted run", "Resume a halted run",
             paras=["Open a halted run in Runs. A stopped run counts as halted. Press Resume in its head.",
                    "Resume starts a new run. It begins at the first stage that did not pass, and keeps the stages that passed, with their outputs. It uses the recipe and the params the old run kept. The new run's head says Resumed from and links to the old run.",
                    "Resume is refused when the recipe file has changed since the old run, or when an output of a passed stage is gone or has changed."],
             note="Resume is off while another run is active, and says why."),
        _sec("cv-remote", "On a remote host", "On a remote host",
             paras=["The server listens on 127.0.0.1 only. To use the canvas on a remote host, forward one port over ssh, with the same number on both ends. Then run flow view on the host with that port:"],
             code="ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:8123:127.0.0.1:8123 <host>\nkonductor flow view --port 8123",
             note="Open the printed address in the browser on your own machine. Open the tunnel first, because the code in the address lasts 60 seconds. A tunnel with two different numbers is refused. A port someone else holds makes flow view exit 74."),
        _sec("cv-safe", "Keep it safe", "Keep it safe",
             bullets=["The address is a key. Anyone who opens it within 60 seconds gets the page and can run recipes. Do not paste it anywhere others can read.",
                      "An agent stage runs with your rights. Read a recipe before you trust it, as you would a script.",
                      "Secrets. Kept output hides values that look like secrets. This is best effort, and it can miss one. Do not type secrets into a goal, a param or a message.",
                      "The page folder. flow view will not serve a page folder it found itself when every user can write to it. A folder you name with KONDUCTOR_CANVAS_DIR is not checked, so keep it writable by you only."],
             note="When flow view stops with an error, see Troubleshooting, section 10."),
    ],
)

_MONO = "<span style=\"font-family:'JetBrains Mono',monospace;font-size:13px;color:var(--tx)\">{}</span>"
_HOME_MONO = "<span style=\"font-family:'JetBrains Mono',monospace;font-size:12.5px;color:var(--tx)\">{}</span>"
_CHIP = ("<span style=\"font-family:'JetBrains Mono',monospace;font-size:13px;color:var(--tx);"
         "background:rgba(124,92,255,.16);border-radius:5px;padding:1.5px 6px\">{}</span>")


def _m(t):
    return _MONO.format(t)


def _c(t):
    return _CHIP.format(t)


_PREREQ_ROW = (
    "              <div style=\"display:grid;grid-template-columns:1.2fr 1.7fr 1.1fr{border}\">\n"
    "                <div style=\"padding:13px 16px;font-size:14.5px;font-weight:600\">{k}</div>\n"
    "                <div style=\"padding:13px 16px;font-size:14.5px;line-height:1.55;color:var(--mu)\">{v}</div>\n"
    "                <div style=\"padding:13px 16px;font-family:'JetBrains Mono',monospace;font-size:12px;color:var({c})\">{x}</div>\n"
    "              </div>\n"
)

_IMG_BLOCK = (
    "              <sc-if value=\"{{ sec.hasImgs }}\" hint-placeholder-val=\"{{ false }}\">\n"
    "                <sc-for list=\"{{ sec.imgs }}\" as=\"im\" hint-placeholder-count=\"1\">\n"
    "                  <figure style=\"margin:0 0 18px\">\n"
    "                    <img src=\"{{ im.src }}\" alt=\"{{ im.alt }}\" loading=\"lazy\" style=\"display:block;width:100%;height:auto;border:1px solid var(--bd);border-radius:12px\">\n"
    "                    <figcaption style=\"margin-top:8px;font-family:'JetBrains Mono',monospace;font-size:10px;letter-spacing:.16em;text-transform:uppercase;color:var(--mu2)\">{{ im.alt }}</figcaption>\n"
    "                  </figure>\n"
    "                </sc-for>\n"
    "              </sc-if>\n"
)

_REF_NOTE_IF = (
    "              <sc-if value=\"{{ sec.note }}\" hint-placeholder-val=\"{{ false }}\">\n"
    "                <div style=\"border:1px solid rgba(61,220,151,.35);border-radius:12px;background:rgba(61,220,151,.05);padding:18px 20px;font-size:15px;line-height:1.7;color:var(--mu)\">{{ sec.note }}</div>"
)

WORKFLOW_EDITS = [
    # ---- navigation, chain and search ----------------------------------------
    ("NAV: workflows section",
     '["sop-orch","Orchestration and orientation"]]],\n',
     '["sop-orch","Orchestration and orientation"]]],\n'
     '  ["Workflows (Preview)", "workflows", [["workflows","Workflows (Preview)"],["wf-canvas","Use the canvas"]]],\n'),
    ("NAV_KEYWORDS",
     "const SUMMARY = {\n",
     "const NAV_KEYWORDS = {\n"
     "  workflows: \"recipe recipes stage run goal params trust library flow check flow trust flow run flow show flow stop flow verify exit codes k-plan k-code-review-workflow code review\",\n"
     "  \"wf-canvas\": \"recipe recipes canvas flow view design library run trust resume kept output typed input remote ssh port\"\n"
     "};\n"
     "const SUMMARY = {\n"),
    ("nav search reads NAV_KEYWORDS",
     '.filter(([id, title]) => !q || title.toLowerCase().includes(q))',
     '.filter(([id, title]) => !q || (title + " " + (NAV_KEYWORDS[id] || "")).toLowerCase().includes(q))'),
    ("known pages: workflows",
     'contributing: 1, agents: 1, skills: 1, reference: 1 };',
     'contributing: 1, agents: 1, skills: 1, reference: 1, workflows: 1, "wf-canvas": 1 };'),
    ("sop-orch next link",
     'prev: ["sop-test", "Testing, codebase analysis, specs"], next: ["agents", "Agents reference"],',
     'prev: ["sop-test", "Testing, codebase analysis, specs"], next: ["workflows", "Workflows (Preview)"],'),
    ("agents prev link",
     'prev: ["sop-orch", "Orchestration and orientation"], next: ["skills", "Skills catalog"],',
     'prev: ["wf-canvas", "Use the canvas"], next: ["skills", "Skills catalog"],'),
    # ---- sec() images, and the two pages -------------------------------------
    ("sec(): imgs",
     '    note: o.note || "", warn: o.warn || "" };\n}\nconst REF_PAGES = {\n',
     '    imgs: o.imgs || [], hasImgs: !!(o.imgs && o.imgs.length),\n'
     '    note: o.note || "", warn: o.warn || "" };\n}\nconst REF_PAGES = {\n'),
    # shortcut: the pages are swapped through strip_pages, which sync-html-content.py runs before the edits.
    ("workflow pages",
     "const REF_PAGES = {\n",
     "const REF_PAGES = {\n" + PAGES_BEGIN + _WORKFLOWS + _CANVAS + PAGES_END),
    ("ref page template: images",
     _REF_NOTE_IF,
     _IMG_BLOCK + _REF_NOTE_IF),
    # ---- home ------------------------------------------------------------------
    ("home: not a workflow runner",
     "<div>Not a workflow runner. The CLI installs, configures, and diagnoses — there is no " + _HOME_MONO.format("konductor review") + ".</div>",
     "<div>Not an SOP runner. The CLI installs, configures, and diagnoses, and there is no " + _HOME_MONO.format("konductor review")
     + ". " + _HOME_MONO.format("konductor flow run") + " runs recipes: see <a href=\"#/workflows\">Workflows</a>.</div>"),
    ("home: recipes line",
     "<div>Editable — routing rules and quality gates are files you can read and change.</div>",
     "<div>Recipes the CLI runs (Preview). A recipe is a YAML file of stages. " + _HOME_MONO.format("konductor flow run")
     + " runs each agent stage in a fresh agent session and asks you at a gate, in order, and the canvas shows it in a browser.</div>\n"
     "                <div>Editable — routing rules and quality gates are files you can read and change.</div>"),
    # ---- concepts --------------------------------------------------------------
    ("concepts: CLI command list",
     ": " + ", ".join(_m(c) for c in ["install", "update", "uninstall", "doctor", "init", "config"]) + ", and " + _m("synth") + ".</p>",
     ": " + ", ".join(_m(c) for c in ["install", "update", "uninstall", "doctor", "init", "synth", "flow", "verify-run"]) + ", and " + _m("metrics") + ".</p>"),
    ("concepts: CLI does not run SOPs",
     "It does <strong style=\"color:var(--tx);font-weight:600\">not</strong> run SDLC workflows. Running a workflow means talking to an agent, not typing a " + _m("konductor") + " subcommand.",
     "It does not run SOPs. Running an SOP means talking to an agent, not typing a " + _m("konductor")
     + " subcommand. " + _m("konductor flow run") + " runs recipes (Preview): a YAML file of stages, one fresh agent session per agent stage. See <a href=\"#/workflows\">Workflows</a>."),
    # ---- prerequisites ---------------------------------------------------------
    ("prerequisites: Rust row",
     _PREREQ_ROW.format(border=";border-bottom:1px solid var(--bd)", k="A Rust toolchain",
                        v="Built from a clone of the repository — rustup is the usual way to get a toolchain", c="--lav", x="cargo --version"),
     _PREREQ_ROW.format(border=";border-bottom:1px solid var(--bd)", k="A Rust toolchain (only to build the CLI from a clone)",
                        v="scripts/konductor-install.sh installs a release build and needs none. To build from a clone, rustup is the usual way to get one", c="--lav", x="cargo --version")),
    ("prerequisites: browser row",
     _PREREQ_ROW.format(border="", k="A terminal", v="Everything here is command-line", c="--mu2", x="—"),
     _PREREQ_ROW.format(border=";border-bottom:1px solid var(--bd)", k="A terminal", v="Everything here is command-line", c="--mu2", x="—")
     + _PREREQ_ROW.format(border="", k="A web browser (only for the workflow canvas, Preview)",
                          v="konductor flow view serves the canvas page on your own machine. See <a href=\"#/wf-canvas\">Use the canvas</a>", c="--mu2", x="None")),
    ("prerequisites: Claude Code typed input",
     " is required for the agent-teams runtime, which is what lets the orchestrator spawn specialists.</p>\n",
     " is required for the agent-teams runtime, which is what lets the orchestrator spawn specialists.</p>\n"
     "                <p style=\"margin:0 0 12px;font-size:14.5px;line-height:1.65;color:var(--mu)\">Typing to a running workflow stage from the canvas needs <strong style=\"color:var(--tx);font-weight:600\">version 2.1.259 or later</strong>.</p>\n"),
    # ---- quick start -----------------------------------------------------------
    ("quick: clone build has no canvas page",
     "add it — or pick any directory that already is. No administrator privileges are needed for any of this.</p>\n",
     "add it — or pick any directory that already is. No administrator privileges are needed for any of this.</p>\n"
     "            <p style=\"margin:0 0 22px;font-size:16px;line-height:1.75;color:var(--mu)\">A clone build has no workflow canvas page inside, so "
     + _c("konductor flow view") + " exits " + _c("74") + ". The install script, " + _c("scripts/konductor-install.sh") + ", gives a build with the page inside. To use a clone build, run "
     + _c("npm run build") + " in " + _c("workflow-canvas/") + " (it needs Node) and set " + _c("KONDUCTOR_CANVAS_DIR") + " to the full path of its " + _c("dist/") + ", or set "
     + _c("KONDUCTOR_CANVAS_DIST") + " to that path when you run " + _c("make build") + ". See <a href=\"#/troubleshooting\">Troubleshooting</a>, section 10.</p>\n"),
    # ---- CLI reference ---------------------------------------------------------
    ("reference: command count",
     '"paras":["Seven commands. konductor help [COMMAND]',
     '"paras":["Nine commands. konductor help [COMMAND]'),
    ("reference: flow and verify-run rows",
     '{"k":"konductor synth","v":"Parse agents/, skills/, and agent-sops/ and write per-runtime output to <source>/dist/"},',
     '{"k":"konductor synth","v":"Parse agents/, skills/, and agent-sops/ and write per-runtime output to <source>/dist/"},'
     '{"k":"konductor flow","v":"Work with recipes (workflow files, Preview): check, show, run, view (the canvas), verify, stop and trust. See Workflows"},'
     '{"k":"konductor verify-run","v":"Check a SOP session file (--session <path>, optional --root <dir> and --max-fix-cycles <N>) against its gates and exit through the exit-code contract; reads only, writes nothing"},'),
    ("reference: CLI does not run SOPs",
     '"warn":"The CLI does not run SDLC workflows. There is no konductor review or konductor design — the workflows are driven by the agents inside your runtime session. The CLI handles setup, content build, lifecycle, and diagnostics."',
     '"warn":"The CLI does not run SOPs. There is no konductor review or konductor design. SOPs are driven by the agents inside your runtime session. The CLI handles setup, content build, lifecycle and diagnostics, and it runs recipes with konductor flow run (see Workflows)."'),
    ("reference: flow flags",
     '{"k":"metrics --since <WINDOW>","v":"string · no · limit the report to a time window. metrics is a STUB in this release"},',
     '{"k":"flow run --goal <TEXT>","v":"string · no · what the run should achieve, at most 2048 characters. Without it the recipe\'s default goal is used"},'
     '{"k":"flow run --param <NAME=VALUE>","v":"string · no · one param the recipe declares. Give it once per param. A required param with no default must be given"},'
     '{"k":"flow run --harness <NAME>","v":"string · when both or neither harness is installed · kiro-cli or claude. Without it the one harness install recorded is used"},'
     '{"k":"flow run --trust <HASH>","v":"string · no · run once without being asked. Must equal the trust_hash that flow check --json prints. Nothing is recorded"},'
     '{"k":"flow run --end-leftovers","v":"flag · no · after a hard kill, also end processes that left the session\'s process group, such as a tmux server"},'
     '{"k":"flow view --harness <NAME>","v":"string · when both or neither harness is installed · kiro-cli or claude, for runs started from the canvas"},'
     '{"k":"flow view --port <N>","v":"number · no · listen on this port of 127.0.0.1, 1 to 65535, for use over ssh -L"},'
     '{"k":"flow view --end-leftovers","v":"flag · no · as for flow run, for an abandoned run the canvas settles"},'
     '{"k":"flow verify --trust <HASH>","v":"string · no · as for flow run"},'
     '{"k":"flow trust --yes","v":"flag · no · record trust without showing the summary or asking"},'
     '{"k":"flow trust --revoke <NAME>","v":"string · no · remove the trust record of this recipe"},'
     '{"k":"metrics --since <WINDOW>","v":"string · no · limit the report to a time window. metrics is a STUB in this release"},'),
    ("reference: flow exit codes",
     'or a run still in progress without --allow-running"},',
     'or a run still in progress without --allow-running"},'
     '{"k":"74 (EXIT_RECORD)","v":"flow only. flow view found no page folder, could not unpack the page in the program, would not serve it, or could not use the port. Also a trust record that cannot be kept, or no usable HOME"},'
     '{"k":"75 (EXIT_ALREADY_RUNNING)","v":"flow only. Another run (or flow verify) is active in the workspace"},'
     '{"k":"77 (EXIT_NOT_TRUSTED)","v":"flow only. The recipe is not trusted and you said no, there was no terminal, or a --trust hash did not match. Also a project root that would be the home folder"},'
     '{"k":"1 and 65 under flow","v":"1 is a run that halted, a flow verify that says failed, or a flow stop for a run that is not active. 65 is a recipe with errors. The Workflows page has the flow codes on one page"},'),
    ("reference: invocation log hides goal and param",
     'exit_code=0","codeLang":"EXAMPLE LINES","note":"The restrictive permissions',
     'exit_code=0\\n2026-08-13T20:16:40Z argv=[\\"konductor\\", \\"flow\\", \\"run\\", \\"review\\", \\"--goal\\", \\"<hidden>\\", \\"--param=<hidden>\\"] exit_code=0",'
     '"codeLang":"EXAMPLE LINES","paras":["The values of --goal and --param are logged as <hidden>, because they are text you type and can hold a secret. The flag names stay. Lines written by older versions still hold those values. To clear them, run : > ~/.konductor/logs/konductor.log. A mistyped flag is not hidden, so its value is logged as typed."],'
     '"note":"The restrictive permissions'),
    ("reference: layout tree",
     '│       └── sop-orchestration.yml Gated SOP list, repository lint input\\n├── mcp/',
     '│       └── sop-orchestration.yml Gated SOP list, repository lint input\\n'
     '├── workflow-engine/              The engine `konductor flow` runs recipes with, and the Library recipes\\n'
     '├── workflow-canvas/              The canvas page that `konductor flow view` serves\\n├── mcp/'),
    ("reference: run-time paths",
     '{"k":".kiro/specs/<feature>/","v":"the kiro-spec-workflow SOP · no"}]',
     '{"k":".kiro/specs/<feature>/","v":"the kiro-spec-workflow SOP · no"},'
     '{"k":".konductor/workflows/<name>.yml","v":"you, or the canvas (a new recipe or a Library copy) · no"},'
     '{"k":".konductor/runs/<run-id>/","v":"konductor flow run, and runs started from the canvas · YES, by the runs/ line the run adds to .konductor/.gitignore"},'
     '{"k":"~/.konductor/workflows/<name>.yml","v":"you, by hand · outside the repo"},'
     '{"k":"~/.konductor/trust.json","v":"konductor flow trust, and an approval at a trust question · outside the repo"}]'),
    # ---- troubleshooting -------------------------------------------------------
    ("troubleshooting: section 10",
     '        code: "konductor doctor" })\n    ]\n  },\n  help: {',
     '        code: "konductor doctor" }),\n'
     + _sec("t-10", "10: konductor flow exits 64, 74, 75 or 77", "10. konductor flow exits 64, 74, 75 or 77",
            paras=["Exit 74 from flow view. Find the message in the table."],
            h1="MESSAGE SAYS", h2="CAUSE · FIX", rows=[
                {"k": "The canvas page was not found", "v": "KONDUCTOR_CANVAS_DIR is set to a folder with no index.html. When it is set, flow view looks nowhere else. Or this konductor has no page in it, as in a build from a checkout, or HOME is not set to a usable folder. · If you set KONDUCTOR_CANVAS_DIR, point it at a built page or unset it. Otherwise install konductor with scripts/konductor-install.sh, or run konductor update --cli. The page is built into the program. For a checkout build only, run npm run build in workflow-canvas/ and set KONDUCTOR_CANVAS_DIR to the full path of its dist/"},
                {"k": "The canvas page in this program could not be unpacked", "v": "~/.konductor/canvas/, or a folder in it, is a link, is open to other users, or cannot be written. · Remove the folder the message names, then run flow view again"},
                {"k": "The page folder ... is not served", "v": "A file or folder of the page can be written by every user, cannot be read, or the folder holds more than 10,000 entries. · Make the page folder writable by you only, or set KONDUCTOR_CANVAS_DIR to a built page"},
                {"k": "The canvas server could not bind", "v": "The port is taken. · Pick another port with --port"},
                {"k": "The canvas server could not start", "v": "The system gave no port. · Try again, or name one with --port"},
            ],
            bullets=["Exit 64, \"no .konductor/ found, run konductor init\". The git project has no .konductor/ folder. Run konductor init at the top of the project, then run the command again.",
                     "Exit 75. Another run is active in this project. Only one runs at a time. Wait for it to end, or stop it with konductor flow stop <run-id>.",
                     "Exit 77. The recipe needs your trust, and you said no or there was no terminal. Run konductor flow trust <name> in a terminal and answer y. A run from your home folder also exits 77; run it inside a project."],
            note="See Trust on the Workflows page for which recipes need trust.")
     + "\n    ]\n  },\n  help: {"),
    # ---- getting help ----------------------------------------------------------
    ("help: log lines without goal or param",
     "the relevant lines from ~/.konductor/logs/konductor.log, and — if the problem is with an agent rather than the CLI — which agent and which runtime you were using.",
     "the relevant lines from ~/.konductor/logs/konductor.log, with any goal or param text taken out, and, if the problem is with an agent rather than the CLI, which agent and which runtime you were using."),
    ("help: workflow docs rows",
     '          { k: "docs/guides/asana-integration.md", v: "Optional Asana MCP setup for k-product-manager" }\n',
     '          { k: "docs/guides/asana-integration.md", v: "Optional Asana MCP setup for k-product-manager" },\n'
     '          { k: "docs/guides/your-first-workflow.md", v: "Check and run a workflow file with konductor flow, with no AI" },\n'
     '          { k: "workflow-canvas/README.md", v: "The canvas page in depth: every view, its API, and how to build and test it" },\n'
     '          { k: "workflow-engine/README.md", v: "The engine that runs recipes, and the Library recipes" }\n'),
    # ---- glossary --------------------------------------------------------------
    ("glossary: Canvas",
     '        { k: "Claude Code", v: "Anthropic\'s',
     '        { k: "Canvas", v: "The workflow canvas: a page in your browser that draws a recipe as stage cards, edits it and runs it. konductor flow view starts it. See Use the canvas." },\n'
     '        { k: "Claude Code", v: "Anthropic\'s'),
    ("glossary: Invocation log",
     "recording an ISO-8601 UTC timestamp, the argument vector, and the exit code. Directory mode 0700",
     "recording an ISO-8601 UTC timestamp, the argument vector (with the values of --goal and --param hidden), and the exit code. Directory mode 0700"),
    ("glossary: Konductor CLI and Library",
     'install, update, uninstall, doctor, init, synth, and metrics. It does not run SDLC workflows — that is the agents\' job." },\n',
     'install, update, uninstall, doctor, init, synth, flow, verify-run, and metrics. It does not run SOPs; that is the agents\' job. konductor flow run runs recipes." },\n'
     '        { k: "Library", v: "The recipes built into konductor. You name one as library/<name>, such as library/k-plan." },\n'),
    ("glossary: Recipe",
     '        { k: "RFC 2119", v:',
     '        { k: "Recipe", v: "A YAML file that lists stages, which konductor flow runs in order. The command line and the file paths call it a workflow. See Workflows." },\n'
     '        { k: "RFC 2119", v:'),
    ("glossary: Run",
     '        { k: "Runtime", v: "The program that executes',
     '        { k: "Run", v: "One start of a recipe, from its first stage, or the stage a resume starts at, to its end. Its state is kept in .konductor/runs/<run-id>/." },\n'
     '        { k: "Runtime", v: "The program that executes'),
    ("glossary: Stage",
     '        { k: "STRIDE", v:',
     '        { k: "Stage", v: "One step of a recipe. An agent stage hands its prompt to one agent, in a fresh session. A gate stage asks a person." },\n'
     '        { k: "STRIDE", v:'),
    ("glossary: Trust",
     '        { k: "tmux / zellij", v: "Terminal multiplexers supported by konductor-mux-orchestrator, which auto-detects whichever is active and dispatches specialists into separate panes." }\n',
     '        { k: "tmux / zellij", v: "Terminal multiplexers supported by konductor-mux-orchestrator, which auto-detects whichever is active and dispatches specialists into separate panes." },\n'
     '        { k: "Trust", v: "Your approval of a recipe before it runs. konductor flow trust <name> asks for it and keeps it in ~/.konductor/trust.json, for this project only." }\n'),
    # ---- contributing ----------------------------------------------------------
    ("contributing: working on workflows",
     '      sec("cb-back", "Contributing changes back", "Contributing changes back", {',
     _sec("cb-workflows", "Working on workflows", "Working on workflows",
          paras=["The workflow engine and the canvas page each have a developer guide, on GitHub at github.com/aws-solutions/konductor:"],
          h1="FILE", h2="COVERS", rows=[
              {"k": "workflow-engine/README.md", "v": "The engine that konductor flow runs recipes with, and the Library recipes"},
              {"k": "workflow-canvas/README.md", "v": "The canvas page, its API, and how to build and test it"},
          ],
          note="To use recipes rather than change them, see Workflows.")
     + ",\n"
     '      sec("cb-back", "Contributing changes back", "Contributing changes back", {'),
]
