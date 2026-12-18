<!-- SPDX-License-Identifier: Apache-2.0 -->
# Paid steps: what each costs, and its cap

[← bench home](../README.md) · [safety and caps](safety-and-caps.md) · [owner scripts](../ops/README.md)

This page is for the person who approves and starts paid work. Every paid step is approved first, with a cap, and
each one has a free plan that shows its cost before you spend anything.

## See what is waiting

Every paid step is a row in one list, the run sheet (`bench/ops/rows.json`). Each row names its script, its cap
and what it waits for. Run from the owner workspace:

```bash
<workspace>/scripts/bench rows
```

You see one line a row: its id, its state (`ready`, `waiting`, `running`, `stopped`, `done`, `locked`), its cap and
what it waits for. The last line names the next row to run.

## Plan a row (free)

```bash
<workspace>/scripts/bench run-row <id> --plan
```

You see the calls, the worst-case spend against the cap, and any reason a start would refuse. Nothing is spent.

## Start a row (paid)

```bash
<workspace>/scripts/bench run-row <id>
```

The row runs its own script from its own checkout. A start refuses, and runs nothing, when:

- the row's cap is not approved,
- a row it needs has not finished,
- a file it needs is missing,
- this row or any other paid row is running (one paid row at a time),
- the row is done already (`--again` runs it once more).

A stopped row keeps its saved work. Run the same command to resume it. What each exit code means is in
[troubleshooting](troubleshooting.md#a-paid-step-ended-with-an-exit-code).

## Run several rows in a row (paid)

```bash
<workspace>/scripts/bench run-queue <id> <id> ... --plan
<workspace>/scripts/bench run-queue <id> <id> ...
```

An entry `<id>:again` runs that row as `run-row <id> --again`, for a row that is done but must run once more.
`--plan` lists the rows with each cap, the expected spend (row field `expected`) and the expected hours, adds them up,
and runs each row's own plan. It spends nothing.

Without `--plan` the queue first waits for any paid row that is already running, and stops unless that row ends with
exit 0. Then it runs the rows one at a time, in order. Each row goes through `run-row`: the same refusals, caps, ledger
and run record. Before each row, the queue:

1. runs the free step that writes a file the row needs, when the row names one (`needsFile` `make`, a step with no model call);
2. checks the AWS sign-in with `aws sts get-caller-identity`, and stops with "run mwinit" when it fails;
3. runs the row's plan, and stops when it fails.

The queue stops at the first row that is refused, or that does not end with exit 0, and starts nothing after it. Its
state is in `<workspace>/reports/rows/queue.json`: the rows, the one in progress, each exit, when it ended, and why it
stopped. A second queue refuses to start while one runs.

## How a cap is counted

Before each call, the step reserves the call's worst case in its spend ledger and refuses the call if the reserve
would pass the cap. After the call, it settles the real cost. So a cap is never passed by a call that has started.
The details per unit (credits or USD) are in [safety and caps](safety-and-caps.md).

**A resume after a killed call.** A call killed mid-flight (a restart, a closed host) keeps its reservation, but its
reply is lost, so the resume makes it again. That call is counted twice, so a resume may need the cap raised by one
call's worst case, with the owner's approval. The row's `--plan` shows whether it still fits.

## Where results live

Each script prints where it writes: its work and records under a work folder in `/var/tmp/` (outside the home
folder), and its log under `<workspace>/reports/`. A bench command you run yourself writes under the `--out DIR` you
give it. Every owner script, paid or free, is listed in [bench/ops/README.md](../ops/README.md).
