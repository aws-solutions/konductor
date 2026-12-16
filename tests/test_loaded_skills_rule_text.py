# SPDX-License-Identifier: Apache-2.0
"""Pins the Loaded skills rule of k-core-rules.md: the deliverable, numbers and structure the user names take precedence
over a loaded skill's defaults; a fixed number is kept and a checked one is reported with its gap; draft-first applies
only when the user did not ask to be questioned first and never where a write, a cost, an outside action or the
correctness of the result hangs on the answer; and nothing lifts a NEVER rule, an SOP or a confirmation gate."""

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


def test_the_named_deliverable_numbers_and_structure_take_precedence():
    assert (
        "When the user names the deliverable, numbers or structure, those take precedence over the skill's defaults; "
        "apply the skill inside them." in _section()
    )


def test_a_fixed_number_is_kept_and_a_checked_one_reported_with_its_gap():
    section = _section()
    assert "When a number is a fixed constraint, keep it and report any conflict." in section
    assert (
        "When it is an estimate or an input to check, report the checked value and the gap; do not silently replace it."
        in section
    )


def test_draft_first_only_when_the_user_did_not_ask_to_be_questioned_first():
    section = _section()
    assert (
        "When a skill's own default is to ask first and the user has not asked to be questioned first, draft with "
        "stated assumptions and then ask." in section
    )
    assert "Draft only what needs no write, incurred cost, or external action." in section


def test_missing_answers_that_guard_a_result_are_asked_first_and_a_draft_is_never_consent():
    assert (
        "If missing answers guard a write, incurred cost, external action, or the correctness of the result, ask before "
        "proceeding; drafting is never consent." in _section()
    )


def test_the_rule_lifts_no_gate():
    assert "This section never lifts a NEVER rule, an SOP, or an approval or confirmation gate." in _section()


def test_the_rule_is_not_a_house_rule():
    core = (REPO_ROOT / "context/k-core-rules.md").read_text(encoding="utf-8")
    assert core.index("## Loaded skills") > core.index("## House rules")
