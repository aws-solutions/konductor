# SPDX-License-Identifier: Apache-2.0
"""Pins the Loaded skills rule of k-core-rules.md: a loaded skill works inside the user's named deliverable and numbers,
and never lifts a NEVER rule, an SOP or a confirmation gate."""

import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
MAX_LOADED_SKILLS_WORDS = 100


def _section() -> str:
    core = (REPO_ROOT / "context/k-core-rules.md").read_text(encoding="utf-8")
    match = re.search(r"^## Loaded skills\n(.*?)(?=^## )", core, re.S | re.M)
    assert match, "context/k-core-rules.md has no Loaded skills section"
    return match.group(1)


def test_loaded_skills_section_stays_short():
    assert len(_section().split()) < MAX_LOADED_SKILLS_WORDS


def test_the_named_deliverable_and_numbers_come_first():
    section = _section()
    assert "When the request names the deliverable, numbers or structure, produce those as given" in section
    assert "do not replace a number the user gave with one the skill suggests" in section


def test_the_rule_lifts_no_gate():
    assert "This never lifts a NEVER rule, an SOP, or an approval or confirmation gate before a write." in _section()


def test_the_rule_is_not_a_house_rule():
    core = (REPO_ROOT / "context/k-core-rules.md").read_text(encoding="utf-8")
    assert core.index("## Loaded skills") > core.index("## House rules")
