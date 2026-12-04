# SPDX-License-Identifier: Apache-2.0
"""konductor's review exemption counts the whole request, every final reply after a file change carries one exact
gate line, and the Self-Check runs before the first write, before the final reply and every 5 messages."""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CARVE_OUT = "auth, secrets, data or infrastructure"
PLAN_BULLET = (
    "- Does my first message open with the mode, `Plan:` and `Skills:` lines (the `Skills:` line skipped only as "
    "Communication Style allows)? If not, write them now, before any write, spawn or second read."
)


def _prompt():
    spec = json.loads((ROOT / "agents" / "konductor.agent-spec.json").read_text(encoding="utf-8"))
    return spec["config"]["systemPrompt"]


def test_the_exemption_counts_the_whole_request():
    prompt = _prompt()
    assert "Count files for the whole request, not per part." in prompt
    assert (
        "For a file change, the exemption needs all of these: the whole request changed 1 file, "
        "at most 50 lines, no branch or merge was made, nobody else wrote it, "
        "it does not touch auth, secrets, data or infrastructure, and build, test and lint passed."
    ) in prompt
    assert "A team plan is never exempt." in prompt
    assert "Reading stored or customer data, even without a write, counts as data." in prompt


def test_the_full_list_and_the_self_check_keep_the_carve_out():
    prompt = _prompt()
    start = prompt.index("For a file change, the exemption needs all of these:")
    assert CARVE_OUT in prompt[start : prompt.index(". ", start)]
    gate_bullet = next(line for line in prompt.splitlines() if line.startswith("- Is the gate line"))
    assert CARVE_OUT in gate_bullet


def test_a_failed_exemption_always_spawns_the_reviewer():
    assert (
        "When any part of the exemption fails, spawn the reviewer before your final reply. "
        "No other reason replaces it: not test-only code, not a check you ran yourself, not a small change."
    ) in _prompt()


def test_the_gate_line_has_two_exact_forms():
    prompt = _prompt()
    assert (
        "`Review gate: ran <agent-name>`, where <agent-name> is an agent you really spawned to review this change"
    ) in prompt
    assert "`Review gate: not-needed`, only when every part of the exemption holds" in prompt
    assert (
        "Never write `Review gate: ran none`, and never add text on the gate line; put any reason on the next line."
    ) in prompt


def test_the_self_check_runs_at_the_three_moments():
    prompt = _prompt()
    assert "## Mid-Conversation Self-Check" not in prompt
    assert (
        "## Self-Check\n\nBefore your first write or spawn, before your final reply, "
        "and again after every 5 messages, verify:"
    ) in prompt
    for bullet in (
        PLAN_BULLET,
        "- Does what I did match my Plan line? If not, is there a `Plan changed:` line?",
        "- Is the gate line `Review gate: ran <agent-name>` for a reviewer I spawned, or `Review gate: not-needed` "
        "with the whole request at 1 file, at most 50 lines, no branch, no merge, no auth, secrets, data or "
        "infrastructure, nobody else wrote it, checks passed, not a team plan? If not, spawn the reviewer now.",
    ):
        assert bullet in prompt


def test_the_self_check_and_routing_lines_hold_the_code_skills_to_done():
    prompt = _prompt()
    assert (
        "spawn the reviewer now.\n- Before a final reply that follows a file change: did I load `verification`, "
        "and `code-review` for code? If not, load them now and apply them before the reply.\n"
    ) in prompt
    assert (
        "Load `delegation-protocol` before your first spawn.\n"
        "Load `verification` before your first code write and keep to it until you report done."
    ) in prompt
    assert "and `verification` before reporting done" not in prompt
