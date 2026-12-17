# SPDX-License-Identifier: Apache-2.0
"""design-quality-check run on its own (no SOP driving it) answers a person who asked whether the doc is ready: it
says the score is a writing and structure gate, lists the design gaps it noticed with what would close each, and does
not call a doc ready while one of them leaves a stated requirement unshown. The score, the rubric and the SOP gate
(score 3 or more advances) are unchanged."""

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SKILL = ROOT / "skills" / "design-quality-check" / "SKILL.md"


def _text():
    return SKILL.read_text(encoding="utf-8")


def test_a_standalone_answer_leads_with_what_the_score_covers_and_lists_design_gaps():
    text = _text()
    assert "When no SOP drives the check, the person asked whether the doc is ready" in text
    assert "a writing and structure gate, not a design approval" in text
    assert "`Design gaps a reviewer will raise:`" in text
    assert "Do not call the doc ready for review while one of these gaps leaves a stated requirement unshown" in text


def test_the_score_and_the_sop_gate_stay_as_they_were():
    text = _text()
    assert "Only the issue types in step 3 count toward the score." in text
    assert "**Quality gate:** Score ≥ 3 required to advance to adversarial review." in text
    for row in ("| 5     | No issues", "| 3     | More than 3 SUGGESTION issues, or 1-2 IMPORTANT issues"):
        assert row in text
    # The SOP's run keeps its output: score, IMPORTANT and SUGGESTION lists only.
    assert "When an SOP drives the check, return only this block" in text
