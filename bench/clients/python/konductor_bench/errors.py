# SPDX-License-Identifier: Apache-2.0
"""Errors of konductor_bench. Exit-code meanings are the ones in bench/docs/cli-contract.md."""

EXIT_MEANING = {
    1: "error the command did not expect",
    2: "bad arguments, an unknown flag, or a refused input",
    3: "credit guard hard stop",
    4: "isolation failure",
    5: "infrastructure failure",
    6: "login or launch failure stop",
    64: "bad usage of an outside arm (--arms name=agent:... or name=plugin:...)",
}


class BenchError(Exception):
    """The bench CLI exited with a code that is not a result. Holds the code, its meaning and stderr."""

    def __init__(self, exit_code, stderr=""):
        self.exit_code = exit_code
        self.meaning = EXIT_MEANING.get(exit_code, "unknown exit code")
        self.stderr = stderr
        super().__init__(f"bench exited {exit_code} ({self.meaning}): {stderr.strip()[-500:]}")


class RunStopped(BenchError):
    """`run` ended early (exit 3, 4, 5 or 6) but still printed its summary, kept in `summary`."""

    def __init__(self, exit_code, stderr, summary):
        super().__init__(exit_code, stderr)
        self.summary = summary


class InvalidOutput(Exception):
    """stdout was not one JSON object that matches verdict-schema.json."""
