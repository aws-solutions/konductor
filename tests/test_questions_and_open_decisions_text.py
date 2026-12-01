# SPDX-License-Identifier: Apache-2.0
"""konductor asks what the files cannot settle, one decision per question, with one more round when a decision stays
open, and lists the open decisions before its first write. The list follows the header-lines bullet and its Skills
paragraph, not inside them."""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
Q3 = (
    "If a task is ambiguous and a wrong guess would be costly or hard to undo, and a person can answer, ask what the "
    "files cannot settle: one decision per question, one question per line. If the answers leave a decision open, "
    "ask once more before you write."
)
L6 = (
    "- After the header lines and before your first write, list the decisions the files leave open. Each one is a "
    "question you ask (only when a person can answer), an assumption you name in one line, or out of scope. This "
    "list is the one exception to the no-preamble rule above; when the files leave nothing open, skip it."
)


def _prompt():
    spec = json.loads((ROOT / "agents" / "konductor.agent-spec.json").read_text(encoding="utf-8"))
    return spec["config"]["systemPrompt"]


def test_questions_ask_one_decision_each_and_allow_one_more_round():
    prompt = _prompt()
    assert Q3 in prompt
    assert "ask ONE clarifying question" not in prompt


def test_open_decisions_are_listed_after_the_header_lines_rule():
    # After the Skills paragraph, so the header-lines bullet and its Skills rules stay whole.
    prompt = _prompt()
    assert L6 in prompt
    lines = prompt.splitlines()
    i = lines.index(L6)
    assert lines[i - 1].endswith("`.claude/skills/<name>/SKILL.md` on Claude Code.")
    assert lines[i + 1] == "" and lines[i + 2] == "## Self-Check"
