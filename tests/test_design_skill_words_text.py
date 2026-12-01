# SPDX-License-Identifier: Apache-2.0
"""Direct Work maps the words of a design-doc request to the skill that does that job, and konductor declares each one."""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SKILLS = {
    "adversarial-design-review": '("review the design", "stress-test", "challenge")',
    "design-quality-check": '("ready for review", "is this clear")',
    "doc-accuracy-analyzer": '("verify", "fact-check", "are the numbers right")',
    "system-design-patterns": "to write a design for a new service or feature from requirements",
}


def test_each_design_doc_skill_has_its_trigger_words():
    text = (ROOT / "context" / "k-direct-work.md").read_text(encoding="utf-8")
    assert "Before you review, check or write a design doc, also load the skill that matches the words of the request:" in text
    for name, words in SKILLS.items():
        assert f"`{name}`" in text
        assert words in text


def test_konductor_declares_and_ships_each_named_skill():
    spec = json.loads((ROOT / "agents" / "konductor.agent-spec.json").read_text(encoding="utf-8"))
    declared = spec["dependencies"]["skills"]["skillNames"]
    for name in SKILLS:
        assert (ROOT / "skills" / name / "SKILL.md").is_file()
        assert name in declared, name
