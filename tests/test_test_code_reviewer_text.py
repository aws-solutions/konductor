# SPDX-License-Identifier: Apache-2.0
"""konductor sends E2E or browser test code to k-quality-assurance, the agent that declares the test skills, for its
phase review; other code still goes to k-developer."""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def test_e2e_and_browser_test_code_goes_to_quality_assurance():
    spec = json.loads((ROOT / "agents" / "konductor.agent-spec.json").read_text(encoding="utf-8"))
    prompt = spec["config"]["systemPrompt"]
    assert (
        "`k-developer` for code (review the git diff yourself first), `k-quality-assurance` for E2E or browser "
        "test code (a diff with both is split: each reviews its own files and may read the others for context),"
    ) in prompt


def test_the_mux_orchestrators_route_test_code_the_same_way():
    for name in ("konductor-mux-orchestrator", "konductor-cmux-orchestrator"):
        spec = json.loads((ROOT / "agents" / f"{name}.agent-spec.json").read_text(encoding="utf-8"))
        assert (
            "then spawn `k-developer` for code review (`k-quality-assurance` for E2E or browser test code; a diff "
            "with both is split, each reviewing its own files and reading the others for context)."
        ) in spec["config"]["systemPrompt"], name


def test_quality_assurance_declares_the_e2e_skills():
    spec = json.loads((ROOT / "agents" / "k-quality-assurance.agent-spec.json").read_text(encoding="utf-8"))
    names = spec["dependencies"]["skills"]["skillNames"]
    assert any("e2e" in name for name in names), names


def test_a_split_diff_gets_two_reviewers_and_names_both_in_the_gate_line():
    prompt = json.loads((ROOT / "agents" / "konductor.agent-spec.json").read_text(encoding="utf-8"))["config"]["systemPrompt"]
    assert "spawn a fresh reviewer, once, for everything under review:" in prompt
    assert "(two names, comma-separated, for a diff split between two reviewers)" in prompt
    direct = (ROOT / "context" / "k-direct-work.md").read_text(encoding="utf-8")
    assert (
        "once, on that phase's whole output (two for a diff with both app code and E2E or browser tests, as "
        "Verification Protocol item 1 says)."
    ) in direct


def test_team_integration_and_shared_briefs_allow_the_split_diff():
    direct = " ".join((ROOT / "context" / "k-direct-work.md").read_text(encoding="utf-8").split())
    assert "and the reviewer (two for a split diff) reads the combined result" in direct
    assert "and brief the reviewer (each of the two for a split diff) on the combined diff." in direct
    prompt = json.loads((ROOT / "agents" / "konductor.agent-spec.json").read_text(encoding="utf-8"))["config"]["systemPrompt"]
    assert "share the reviewer brief item 1 describes (one per reviewer for a split diff)." in prompt
