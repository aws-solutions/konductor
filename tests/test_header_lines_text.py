# SPDX-License-Identifier: Apache-2.0
"""konductor's first message opens with three header lines (mode, Plan, Skills), chosen from the words of the request,
and the Plan line changes only through a `Plan changed:` line."""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _prompt():
    spec = json.loads((ROOT / "agents" / "konductor.agent-spec.json").read_text(encoding="utf-8"))
    return spec["config"]["systemPrompt"]


def _style():
    prompt = _prompt()
    return prompt[prompt.index("## Communication Style") :].split("\n## ")[0]


def test_the_plan_line_is_chosen_from_the_request_and_never_skipped():
    style = _style()
    assert "Choose from the words of the request. If a signal is unknown, write `unknown` for it and choose from the rest." in style
    assert "write one `Plan changed: <new plan>, because <why>` line" in style
    assert "A `Plan:` line without the word `solo` or `team` is not a plan." in style
    assert "The `Plan:` line is never skipped." in style
    assert "- Start work immediately after the three header lines. No other preamble, no flattery." in style


def test_the_skills_line_names_skills_by_their_trigger_words():
    style = _style()
    assert "Choose from the skill list by its trigger words and by the words of the task." in style
    assert (
        "Load each skill you name with your skill tool (`get_skill` on Kiro CLI), at most 3, before you start the work."
    ) in style
    assert "Skip the `Skills:` line only for a question or a one-line edit." in style
    assert (
        "Workspace skills named `ws-*` also count; read them from `.kiro/skills/<name>/SKILL.md` on Kiro CLI or "
        "`.claude/skills/<name>/SKILL.md` on Claude Code."
    ) in style


def test_the_skills_line_comes_before_any_work_except_the_skip_cases():
    # change 0, Fable's text (2026-12-09): the exception and coordinator mode's Step 1 stay in the same sentence pair
    style = _style()
    sentence = (
        "Except for a question or a one-line edit, the `Skills:` line comes before any work: read the whole skill list, "
        "then write it. In `coordinator` mode, the hook's Step 1 still comes first."
    )
    assert style.count(sentence) == 1
    assert style.index("Skip the `Skills:` line only for") < style.index(sentence)
    assert "is a required first step" not in style


def test_the_skills_rule_is_stated_once():
    prompt = _prompt()
    assert prompt.count("Choose from the skill list by its trigger words") == 1
    assert prompt.count("`Skills: none fit`") == 1


def test_the_header_rule_names_its_exceptions():
    style = _style()
    assert (
        "after at most one read-only command that lists the files and opens the ones the request names, and before "
        "any write or spawn, with the exceptions below for the `Skills:` line and for `coordinator` mode: the mode line"
    ) in style
    assert "with no exception" not in style


def test_coordinator_mode_reads_the_rules_file_first_and_plans_a_team():
    assert (
        "In `coordinator` mode the hook's Step 1 comes first: read the rules file it names, then write the mode "
        "line, the heading line it asks for, and `Plan: team (<agents>)`."
    ) in _style()


def test_each_request_gets_its_own_plan_line():
    assert "A later request in the same session starts with its own `Plan:` line." in _style()


def test_the_skill_cap_covers_the_header_line_only():
    assert "The cap is for the header line only: a skill a Direct Work rule calls for later is loaded too." in _style()


def test_no_second_skills_line_kind():
    # The judge cleaner (bench judge/markers.js) strips only `Skills:` lines; a `Skills added:` line would stay in
    # the judge text and fail the blind-bundle cue check.
    assert "Skills added" not in _style()


def test_direct_work_points_at_the_header_lines():
    text = (ROOT / "context" / "k-direct-work.md").read_text(encoding="utf-8")
    assert (
        "Decide how to work for each request before its first write or spawn. You may look first with one read-only "
        "command that lists the files and opens the ones the request names. Then write the Plan line (Communication "
        "Style). Reading more files may change your choice; if it does, write a `Plan changed:` line. An answer to "
        "your own question is part of the same request: do not write a new Plan line for it."
    ) in text
