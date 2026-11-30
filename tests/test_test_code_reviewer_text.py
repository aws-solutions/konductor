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
        "test code,"
    ) in prompt


def test_quality_assurance_declares_the_e2e_skills():
    spec = json.loads((ROOT / "agents" / "k-quality-assurance.agent-spec.json").read_text(encoding="utf-8"))
    names = spec["dependencies"]["skills"]["skillNames"]
    assert any("e2e" in name for name in names), names
