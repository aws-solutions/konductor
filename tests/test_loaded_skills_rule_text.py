# SPDX-License-Identifier: Apache-2.0
"""Pins the Loaded skills rule of k-core-rules.md: a loaded skill works inside the deliverable and numbers the user names,
keeps a given number its check finds does not fit and says so, drafts first only where no write, cost or outside action
hangs on the answer, and never lifts a NEVER rule, an SOP or a confirmation gate."""

import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
MAX_LOADED_SKILLS_WORDS = 145


def _section() -> str:
    core = (REPO_ROOT / "context/k-core-rules.md").read_text(encoding="utf-8")
    match = re.search(r"^## Loaded skills\n(.*?)(?=^## )", core, re.S | re.M)
    assert match, "context/k-core-rules.md has no Loaded skills section"
    return match.group(1)


def test_loaded_skills_section_stays_short():
    assert len(_section().split()) < MAX_LOADED_SKILLS_WORDS


def test_the_named_deliverable_and_numbers_come_first():
    section = _section()
    assert "When the user names the deliverable, numbers or structure, produce those as given" in section
    assert "do not replace a number the user gave with one the skill suggests" in section


def test_a_given_number_that_does_not_fit_is_kept_and_named():
    assert "If the skill's check shows a given number does not fit, keep the number and say so." in _section()


def test_draft_first_never_skips_a_question_that_guards_a_write_a_cost_or_an_outside_action():
    section = _section()
    assert "When a skill says to ask first and the user's request already gives the deliverable, draft with stated assumptions and then ask." in section
    assert "Do not do this when the answer would change a write, a cost, or an external action." in section


def test_the_rule_lifts_no_gate():
    assert (
        "This never lifts a NEVER rule, an SOP, or an approval or confirmation gate before a write, a cost or an external action."
        in _section()
    )


def test_the_rule_is_not_a_house_rule():
    core = (REPO_ROOT / "context/k-core-rules.md").read_text(encoding="utf-8")
    assert core.index("## Loaded skills") > core.index("## House rules")
