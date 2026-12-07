# SPDX-License-Identifier: Apache-2.0
"""Integrating means the working tree holds every part; the reviewer checks the end state against the user's request;
the Plan line comes after at most one read-only look and never says `unknown` for parts the request names."""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _direct_work():
    return (ROOT / "context" / "k-direct-work.md").read_text(encoding="utf-8")


def _prompt():
    spec = json.loads((ROOT / "agents" / "konductor.agent-spec.json").read_text(encoding="utf-8"))
    return spec["config"]["systemPrompt"]


def test_integrating_means_the_tree_holds_every_part():
    text = _direct_work()
    assert "Integrating means the working tree ends with every part in it." in text
    assert (
        "With no git, copy each part's files into the tree in merge order and rerun the tests after each one. "
        "A copy on a scratch folder is a check, not a merge."
    ) in text


def test_the_reviewer_sees_the_request_quoted():
    assert (
        "The brief: the paths, the user's request quoted in full, your acceptance criteria and the user's stated "
        "constraints, not your reasoning. Ask the reviewer to check the end state against the request itself, not "
        "only against your criteria."
    ) in _direct_work()


def test_the_self_check_asks_whether_the_tree_holds_the_named_results():
    prompt = _prompt()
    assert "- Before your final reply: does the working tree hold every result the request names" in prompt
    assert "never simulate it silently" in prompt
    # With nobody to answer, a hard-to-undo change waits, as the no-stop rule says.
    assert "when nobody can answer and the change is hard to undo, leave it undone and end with the question;" in prompt
    assert "A request only for a plan, a proposal or a review does not change the tree." in prompt


def test_the_plan_line_follows_one_read_only_look():
    prompt = _prompt()
    assert "after at most one read-only command that lists the files and opens the ones the request names" in prompt
    assert "Do not write `unknown` for the number of parts when the request names them." in prompt
    assert "An answer to your own question is part of the same request: do not write a new Plan line for it." in _direct_work()


def test_the_end_state_check_never_skips_the_integration_or_commits():
    spec = json.loads((ROOT / "agents" / "konductor.agent-spec.json").read_text(encoding="utf-8"))
    assert (
        "Bringing a team's parts into the tree as your Direct Work rules describe, or a merge the request names in "
        "its own words, is never left undone, and a real change is never a commit unless the user asks."
    ) in spec["config"]["systemPrompt"]


def test_a_named_merge_is_not_the_part_left_undone():
    prompt = json.loads((ROOT / "agents" / "konductor.agent-spec.json").read_text(encoding="utf-8"))["config"]["systemPrompt"]
    assert '(for example "published" when the request names no target)' in prompt
    assert "leave the costly or irreversible part undone (a merge the request names is not that part)" in prompt
