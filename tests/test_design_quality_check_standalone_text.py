# SPDX-License-Identifier: Apache-2.0
"""design-quality-check picks its output by who is asking. An SOP gets the score block only, as before. A person who
asks if the doc is ready gets the block, a gate line labelled writing and structure only, a `Ready for review:` answer
and design gaps with a reason and a fix each. A person who asks only for a grade gets the block and at most three
unscored notes, with no readiness verdict. The score, the rubric and the SOP gate (score 3 or more advances) are
unchanged."""

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SKILL = ROOT / "skills" / "design-quality-check" / "SKILL.md"


def _text():
    return SKILL.read_text(encoding="utf-8")


def test_an_sop_gets_only_the_score_block():
    assert "- **An SOP drives the check:** return only this block. The SOP's later steps review the design itself." in _text()


def test_a_readiness_ask_gets_a_labelled_gate_a_verdict_and_gaps_with_fixes():
    text = _text()
    # The Rubric's gate name "Review-ready" means the writing only, so the readiness answer does not copy it.
    assert "Add `Gate (writing and structure only):` with `passes` (score 3 or more) or `blocks` (under 3)." in text
    assert 'Never write "Review-ready" or "ready" for the doc as a whole in this line.' in text
    assert "Say `No` while any blocker is open, even at score 5." in text
    assert "Each line: the gap, why a reviewer will stop on it (name the requirement or failure it touches), and the fix that closes it." in text
    assert "keep a short list of design gaps outside the step 3 types (used in step 6)" in text


def test_a_writing_only_ask_gets_at_most_three_notes_and_no_verdict():
    text = _text()
    assert "add at most 3 lines under `Also noticed (not scored):`, each with its fix. Do not add a readiness verdict." in text


def test_the_hand_score_note_does_not_open_the_answer():
    assert 'Say so in a few words after the score line (for example "scored by hand"); do not open the answer with it.' in _text()


def test_the_score_and_the_sop_gate_stay_as_they_were():
    text = _text()
    assert "Only the issue types in step 3 count toward the score." in text
    assert "**Quality gate:** Score ≥ 3 required to advance to adversarial review." in text
    for row in ("| 5     | No issues", "| 3     | More than 3 SUGGESTION issues, or 1-2 IMPORTANT issues"):
        assert row in text
