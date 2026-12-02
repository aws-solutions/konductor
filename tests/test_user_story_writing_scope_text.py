# SPDX-License-Identifier: Apache-2.0
"""A requirements document keeps its own shape and opens with one scope line in and one out."""

from pathlib import Path

SKILL = Path(__file__).resolve().parent.parent / "skills" / "user-story-writing" / "SKILL.md"


def _text():
    return SKILL.read_text(encoding="utf-8")


def test_a_requirements_document_keeps_its_shape_and_uses_the_checks_only():
    assert (
        "When the request asks for a requirements document and not for stories, keep the shape the "
        "request asks for and use this skill's checks only." in _text()
    )


def test_a_requirements_document_opens_with_two_scope_requirements():
    text = _text()
    assert "Open the document with two scope requirements: one sentence that names everything in scope" in text
    assert "and one that names everything out of scope. Then write the detailed requirements." in text
    assert text.index("two scope requirements") < text.index("Then write the detailed requirements.")


def test_the_scope_rule_names_no_example_a_task_could_check_for():
    # A named example would steer every document toward the same out-of-scope items.
    text = _text()
    rule = text[text.index("When the request asks for a requirements document"):text.index("Then write the detailed requirements.")]
    for word in ("secret", "tenant", "such as", "e.g."):
        assert word not in rule.lower()


def test_the_rule_sits_before_the_story_template():
    text = _text()
    assert text.index("two scope requirements") < text.index("### Artifact Structure")
