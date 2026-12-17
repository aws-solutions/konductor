# SPDX-License-Identifier: Apache-2.0
"""Pins the Maker-Checker lists of k-architect and k-product-manager: each checker skill has a clause of its own, so one
skill can be loaded or tested without the other."""

import json
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent

CLAUSES = {
    "k-architect": [
        "- After technical research \u2192 apply doc-accuracy-analyzer to verify claims",
        "- After technical research \u2192 apply decision-research to surface prior art",
    ],
    "k-product-manager": [
        "- After rubric checks pass \u2192 apply doc-accuracy-analyzer to verify factual claims",
        "- After rubric checks pass \u2192 apply decision-research to surface missing context",
    ],
}


def _prompt_lines(agent: str) -> list:
    spec = json.loads((REPO_ROOT / f"agents/{agent}.agent-spec.json").read_text(encoding="utf-8"))
    return spec["config"]["systemPrompt"].splitlines()


@pytest.mark.parametrize("agent", sorted(CLAUSES))
def test_no_line_names_both_research_checkers(agent):
    both = [l for l in _prompt_lines(agent) if "doc-accuracy-analyzer" in l and "decision-research" in l]
    assert both == []


@pytest.mark.parametrize("agent", sorted(CLAUSES))
def test_each_research_checker_has_its_own_clause(agent):
    lines = _prompt_lines(agent)
    for clause in CLAUSES[agent]:
        assert clause in lines
