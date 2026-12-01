# SPDX-License-Identifier: Apache-2.0
"""konductor stops to ask only when a person can answer: at an SOP name, for a missing tool, and for an ambiguous task."""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _direct_work():
    return (ROOT / "context" / "k-direct-work.md").read_text(encoding="utf-8")


def _konductor_context():
    """Every context file konductor loads, joined: a rule there applies to konductor too."""
    spec = json.loads((ROOT / "agents" / "konductor.agent-spec.json").read_text(encoding="utf-8"))
    names = spec["dependencies"]["context"]["contextNames"]
    return "\n".join((ROOT / "context" / name).read_text(encoding="utf-8") for name in names)


def _prompt():
    spec = json.loads((ROOT / "agents" / "konductor.agent-spec.json").read_text(encoding="utf-8"))
    return spec["config"]["systemPrompt"]


def test_sop_check_stops_only_when_a_person_can_answer():
    text = _direct_work()
    assert "Stop only when a person can answer." in text
    # "gives the parameters" stays (bench: konductor stopped when it should not, never the other way).
    assert (
        "If the request already says to go ahead, gives the parameters, or nobody can answer, do not stop at the name: "
        "do the task now, use the SOP's steps as your checklist, and say in one line why you did not stop."
    ) in text


def test_parameters_go_on_the_command_only_when_konductor_stops():
    assert "When you stop at the name, put the values on the command as named arguments and restate them;" in _direct_work()


def test_no_reply_channel_only_when_nobody_can_answer():
    text = _direct_work()
    assert (
        "run the SOP's steps as that team; when nobody can answer, pass `reply_channel_available=false` "
        "and an `output_dir` other than the default (for example `.konductor/<task-slug>/`) where the SOP has them."
    ) in text
    assert "as that team, with `reply_channel_available=false`" not in text


def test_a_missing_tool_is_a_plan_change_not_a_stop():
    text = _direct_work()
    assert "then do the closest thing you can do now" in text
    assert "say so in a `Plan changed:` line" in text
    assert "Stop and ask only when every alternative would change what the user asked for" in text
    assert "When nobody can answer and no alternative fits, do the parts you can and end with what is missing." in text


def test_the_shared_missing_capability_rule_defers_to_direct_work_for_konductor():
    shared = (ROOT / "context" / "k-orchestrator-shared.md").read_text(encoding="utf-8")
    assert "`konductor` in `auto` mode follows the missing-tool rule in its Direct Work rules instead." in shared
    context = _konductor_context()
    assert "say so plainly and offer an alternative" not in context.replace(
        "say so plainly and offer an alternative (manual steps, an external tool, a feature request). "
        "`konductor` in `auto` mode follows the missing-tool rule in its Direct Work rules instead.",
        "",
    )


def test_an_ambiguous_task_asks_only_when_a_wrong_guess_costs():
    prompt = _prompt()
    assert "- If a task is ambiguous, ask ONE clarifying question. Do not guess." not in prompt
    assert "When you do not ask and a wrong guess is cheap to undo, pick the most likely reading, say it in one line, and go on." in prompt
    assert (
        "If nobody can answer, do not stop to ask: do the parts that do not depend on the answer, leave the costly "
        "or irreversible part undone (a merge the request names is not that part), and end with the question."
    ) in prompt


def test_nobody_can_answer_is_defined_and_never_inferred():
    core = (ROOT / "context" / "k-core-rules.md").read_text(encoding="utf-8")
    assert (
        "## Who can answer\n\nNobody can answer only when the request or the project's own instructions say no one "
        "will reply (for example a CI job or a script); never infer it from tone or urgency, or from a user saying "
        "they are stepping away unless they also say no one will reply. Every rule that changes course when nobody can answer uses this test."
    ) in core
    assert "Nobody can answer has the meaning `k-core-rules.md` gives it." in _direct_work()


def test_an_unattended_sop_run_ends_at_the_step_the_sop_blocks():
    assert (
        "A step the SOP itself marks BLOCKED when nobody can answer (such as the feature-split and spec approvals "
        "in `k-full-sdlc`) is where the run ends: finish the steps before it, and name that step and what it waits "
        "for at the end of your reply, in the `UNRESOLVED:` list when there is one."
    ) in _direct_work()
    prompt = json.loads((ROOT / "agents" / "konductor.agent-spec.json").read_text(encoding="utf-8"))
    assert (
        "Finish the whole task (an SOP run ends at the step the SOP marks BLOCKED when nobody can answer, as your "
        "Direct Work SOP check says); no partial completion"
    ) in prompt["config"]["systemPrompt"]
