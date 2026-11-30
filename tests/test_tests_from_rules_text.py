# SPDX-License-Identifier: Apache-2.0
"""Code with listed rules starts from one failing test per rule, solo or in each writer's brief, unless the request
rules out new tests or new files."""

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _direct_work():
    return (ROOT / "context" / "k-direct-work.md").read_text(encoding="utf-8")


def test_solo_code_starts_from_a_failing_test_per_rule():
    assert (
        "When the work is code and the request or its documents list rules or requirements, write one test per rule "
        "first, see it fail, then write the code, unless the request rules out new tests or new files; then say so in "
        "one line."
    ) in _direct_work()


def test_each_writer_brief_asks_for_the_same():
    assert (
        "Each brief tells the writer to write one test per rule of its part first, see it fail, then write the code, "
        "unless the request rules out new tests or new files for that part."
    ) in _direct_work()
