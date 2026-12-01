# SPDX-License-Identifier: Apache-2.0
"""A review SUGGESTION that says a requirement of the request is unmet counts as IMPORTANT, in all three orchestrators."""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SENTENCE = (
    "List SUGGESTIONs for the user; never put them in a fix brief. "
    "A SUGGESTION that says a requirement of the request is unmet is IMPORTANT."
)


def test_the_delegation_protocol_lets_that_suggestion_into_the_fix_brief():
    # konductor loads this skill before its first spawn; without the exception it would keep the finding out.
    text = (ROOT / "skills" / "delegation-protocol" / "SKILL.md").read_text(encoding="utf-8")
    assert (
        "Never put SUGGESTIONs in a fix brief, except one that says a requirement of the request is unmet: "
        "that one is IMPORTANT."
    ) in text


def test_every_orchestrator_raises_an_unmet_requirement_to_important():
    for name in ("konductor", "konductor-mux-orchestrator", "konductor-cmux-orchestrator"):
        spec = json.loads((ROOT / "agents" / f"{name}.agent-spec.json").read_text(encoding="utf-8"))
        assert SENTENCE in spec["config"]["systemPrompt"], name
