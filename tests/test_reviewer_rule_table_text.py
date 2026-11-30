# SPDX-License-Identifier: Apache-2.0
"""The reviewer brief asks for a table of every rule in the request and its documents, each marked met, unmet or not
testable, and treats a rule the reviewer cannot find as a finding."""

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def test_the_reviewer_checks_the_request_rule_by_rule():
    text = (ROOT / "context" / "k-direct-work.md").read_text(encoding="utf-8")
    assert (
        "Tell it to build a table of every rule or requirement in the request and its documents, mark each one met, "
        "unmet or not testable with the file and line, and to treat a rule it cannot find as a finding."
    ) in text
