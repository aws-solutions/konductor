# SPDX-License-Identifier: Apache-2.0
"""konductor stops to ask only when a person can answer: at an SOP name, for a missing tool, and for an ambiguous task."""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _direct_work():
    return (ROOT / "context" / "k-direct-work.md").read_text(encoding="utf-8")


def _prompt():
    spec = json.loads((ROOT / "agents" / "konductor.agent-spec.json").read_text(encoding="utf-8"))
    return spec["config"]["systemPrompt"]


def test_sop_check_stops_only_when_a_person_can_answer():
    text = _direct_work()
    assert "Stop only when a person can answer." in text
    assert (
        "If the request already says to go ahead, gives the parameters, or nobody can answer, do not stop at the name: "
        "do the task now, use the SOP's steps as your checklist, and say in one line why you did not stop."
    ) in text
    assert "with `reply_channel_available=false` where the SOP has it" in text


def test_a_missing_tool_is_a_plan_change_not_a_stop():
    text = _direct_work()
    assert "say so plainly and offer an alternative" not in text
    assert "then do the closest thing you can do now" in text
    assert "say so in a `Plan changed:` line" in text
    assert "Stop and ask only when every alternative would change what the user asked for" in text


def test_an_ambiguous_task_asks_only_when_a_wrong_guess_costs():
    prompt = _prompt()
    assert "- If a task is ambiguous, ask ONE clarifying question. Do not guess." not in prompt
    assert "Otherwise pick the most likely reading, say it in one line, and go on." in prompt
    assert "If nobody can answer, do not stop to ask." in prompt
