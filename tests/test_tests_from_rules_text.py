# SPDX-License-Identifier: Apache-2.0
"""Solo code runs the verification RED phase before its first code write; each writer brief asks for one failing test
per rule first, unless the request rules out new tests or new files."""

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _direct_work():
    return (ROOT / "context" / "k-direct-work.md").read_text(encoding="utf-8")


def test_solo_code_runs_the_red_phase_before_the_first_code_write():
    assert (
        "follow `verification` up to your final reply, and use `code-review` on your own change before the gate line. "
        "The `verification` RED phase comes before your first code write: write the test that fails on the code as it "
        "is (for a bug, the one that reproduces it; for listed rules, one per rule), run it, show the failure, unless "
        "the request rules out new tests or new files; then say in one line that you skipped it."
    ) in _direct_work()


def test_solo_rule_is_not_restated_outside_the_verification_sentence():
    assert "When the work is code and the request or its documents list rules" not in _direct_work()


def test_each_writer_brief_asks_for_the_same():
    assert (
        "Each brief tells the writer to run the `verification` RED phase first: one test per rule of its part, seen "
        "failing, then the code, unless the request rules out new tests or new files for that part."
    ) in _direct_work()
