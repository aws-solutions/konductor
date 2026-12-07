# SPDX-License-Identifier: Apache-2.0
"""Calls the bench CLI (`node bench/bench.js ...`) and checks what it prints against verdict-schema.json."""
import json
import os
import subprocess
from collections import namedtuple

from .errors import BenchError, InvalidOutput, RunStopped
from .schema import load_schema, validate

# Exit codes of `run` that still print a summary (the batch reached its end).
_RUN_STOPS = (3, 4, 5, 6)

CompareResult = namedtuple("CompareResult", "exit_code text regressed")


def flag_args(**flags):
    """Turns keyword arguments into CLI flags: snake_case to --kebab-case, True to a bare flag, lists joined by commas.

    None and False are left out.
    """
    args = []
    for name, value in flags.items():
        if value is None or value is False:
            continue
        args.append("--" + name.replace("_", "-"))
        if value is True:
            continue
        args.append(",".join(map(str, value)) if isinstance(value, (list, tuple)) else str(value))
    return args


class Bench:
    """A handle on one bench checkout.

    bench_dir: the `bench/` folder (default: the one this file sits in, or KONDUCTOR_BENCH_DIR).
    node: the Node executable (default `node`). env: extra environment for every call (BENCH_* variables).
    """

    def __init__(self, bench_dir=None, node="node", env=None):
        here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..")
        self.bench_dir = os.path.abspath(bench_dir or os.environ.get("KONDUCTOR_BENCH_DIR") or here)
        self.node = node
        self.env = {**os.environ, **(env or {})}
        self._schema = None

    def _exec(self, args):
        cmd = [self.node, os.path.join(self.bench_dir, "bench.js"), *args]
        return subprocess.run(cmd, capture_output=True, text=True, env=self.env, check=False)

    def _check(self, stdout):
        if self._schema is None:
            self._schema = load_schema(os.path.join(self.bench_dir, "docs", "verdict-schema.json"))
        try:
            obj = json.loads(stdout)
        except ValueError as e:
            raise InvalidOutput(f"stdout is not one JSON document: {e}; starts with {stdout[:80]!r}") from e
        errs = validate(self._schema, obj)
        if errs:
            raise InvalidOutput("stdout does not match verdict-schema.json: " + "; ".join(errs[:5]))
        return obj

    def _json_command(self, args, ok_codes=(0,)):
        done = self._exec([*args, "--json"])
        if done.returncode in _RUN_STOPS and args[0] == "run" and done.stdout.strip():
            raise RunStopped(done.returncode, done.stderr, self._check(done.stdout))
        if done.returncode not in ok_codes:
            raise BenchError(done.returncode, done.stderr)
        return self._check(done.stdout)

    def _text_command(self, args, ok_codes=(0,)):
        done = self._exec(args)
        if done.returncode not in ok_codes:
            raise BenchError(done.returncode, done.stderr)
        return done

    def run(self, **flags):
        """`run`: returns the run summary. Raises RunStopped (with the summary) on exit 3 to 6, BenchError otherwise."""
        return self._json_command(["run", *flag_args(**flags)])

    def report(self, **flags):
        """`report` (add verdict="platform" for a verdict): returns the report or verdict object."""
        return self._json_command(["report", *flag_args(**flags)])

    def plant_report(self, **flags):
        """`plant-report`: returns the plant report object."""
        return self._json_command(["plant-report", *flag_args(**flags)])

    def keep_prune(self, **flags):
        """`cap keep-prune`: returns the keep-or-prune record. A dry run prints text: use keep_prune_plan."""
        return self._json_command(["cap", "keep-prune", *flag_args(**flags)])

    def keep_prune_plan(self, **flags):
        """`cap keep-prune --dry-run` (needs provider="kiro"): returns the plan text. Free, calls no model."""
        return self._text_command(["cap", "keep-prune", *flag_args(**flags), "--dry-run"]).stdout

    def judge_plan(self, **flags):
        """`judge --plan`: returns the plan text (runs, calls, cuts). Free, calls no model."""
        return self._text_command(["judge", *flag_args(**flags), "--plan"]).stdout

    def compare(self, **flags):
        """`compare`: returns CompareResult. Exit 1 (a regression) is a result; exit 2 (refused) raises BenchError."""
        done = self._text_command(["compare", *flag_args(**flags)], ok_codes=(0, 1))
        return CompareResult(done.returncode, done.stdout, done.returncode == 1)
