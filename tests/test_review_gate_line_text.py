# SPDX-License-Identifier: Apache-2.0
"""konductor's review exemption counts the whole request, every final reply after a file change carries one exact
gate line, and the Self-Check runs before the first write, before the final reply and every 5 messages. Each
Self-Check and routing line that loads a skill names one skill, in konductor and in both orchestrators, and no sentence
of any agent's prompt or loaded context files loads two skills of a split pair."""

import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
CARVE_OUT = "auth, secrets, data or infrastructure"
PLAN_BULLET = (
    "- Does my first message open with the mode, `Plan:` and `Skills:` lines (the `Skills:` line skipped only as "
    "Communication Style allows)? If not, write them now, before any write, spawn or second read."
)


def _prompt():
    spec = json.loads((ROOT / "agents" / "konductor.agent-spec.json").read_text(encoding="utf-8"))
    return spec["config"]["systemPrompt"]


def test_the_exemption_counts_the_whole_request():
    prompt = _prompt()
    assert "Count files for the whole request, not per part." in prompt
    assert (
        "For a file change, the exemption needs all of these: the whole request changed 1 file, "
        "at most 50 lines, no branch or merge was made, nobody else wrote it, "
        "it does not touch auth, secrets, data or infrastructure, and build, test and lint passed."
    ) in prompt
    assert "A team plan is never exempt." in prompt
    assert "Reading stored or customer data, even without a write, counts as data." in prompt


def test_the_full_list_and_the_self_check_keep_the_carve_out():
    prompt = _prompt()
    start = prompt.index("For a file change, the exemption needs all of these:")
    assert CARVE_OUT in prompt[start : prompt.index(". ", start)]
    gate_bullet = next(line for line in prompt.splitlines() if line.startswith("- Is the gate line"))
    assert CARVE_OUT in gate_bullet


def test_a_failed_exemption_always_spawns_the_reviewer():
    assert (
        "When any part of the exemption fails, spawn the reviewer before your final reply. "
        "No other reason replaces it: not test-only code, not a check you ran yourself, not a small change."
    ) in _prompt()


def test_the_gate_line_has_two_exact_forms():
    prompt = _prompt()
    assert (
        "`Review gate: ran <agent-name>`, where <agent-name> is an agent you really spawned to review this change"
    ) in prompt
    assert "`Review gate: not-needed`, only when every part of the exemption holds" in prompt
    assert (
        "Never write `Review gate: ran none`, and never add text on the gate line; put any reason on the next line."
    ) in prompt


def test_the_self_check_runs_at_the_three_moments():
    prompt = _prompt()
    assert "## Mid-Conversation Self-Check" not in prompt
    assert (
        "## Self-Check\n\nBefore your first write or spawn, before your final reply, "
        "and again after every 5 messages, verify:"
    ) in prompt
    for bullet in (
        PLAN_BULLET,
        "- Does what I did match my Plan line? If not, is there a `Plan changed:` line?",
        "- Is the gate line `Review gate: ran <agent-name>` for a reviewer I spawned, or `Review gate: not-needed` "
        "with the whole request at 1 file, at most 50 lines, no branch, no merge, no auth, secrets, data or "
        "infrastructure, nobody else wrote it, checks passed, not a team plan? If not, spawn the reviewer now.",
    ):
        assert bullet in prompt


def test_the_self_check_and_routing_lines_hold_the_code_skills_to_done():
    prompt = _prompt()
    # One self-check line per skill, so each skill can be loaded, tested or removed on its own (as #689).
    assert (
        "spawn the reviewer now.\n"
        "- Before a final reply that follows a file change: did I load `verification`? If not, load it now and "
        "apply it before the reply.\n"
        "- Before a final reply that follows a file change: did I load `code-review` for code? If not, load it now "
        "and apply it before the reply.\n"
    ) in prompt
    assert not [l for l in prompt.splitlines() if "`verification`" in l and "`code-review`" in l]
    assert (
        "Load `delegation-protocol` before your first spawn.\n"
        "Load `verification` before your first code write and keep to it until you report done."
    ) in prompt
    assert "and `verification` before reporting done" not in prompt


@pytest.mark.parametrize("agent", ["konductor-mux-orchestrator", "konductor-cmux-orchestrator"])
def test_the_orchestrator_routing_line_loads_one_skill_per_sentence(agent):
    spec = json.loads((ROOT / "agents" / f"{agent}.agent-spec.json").read_text(encoding="utf-8"))
    prompt = spec["config"]["systemPrompt"]
    assert (
        "See the delegation-protocol skill for the full agent registry. "
        "Load `delegation-protocol` before your first spawn.\n"
        "Load `verification` before reporting done.\n"
    ) in prompt
    assert not [l for l in prompt.splitlines() if "`delegation-protocol`" in l and "`verification`" in l]


# Every agent, specialists too, since each loads its own context files (k-specialist-rules is specialist-only).
AGENTS = sorted(p.name[: -len(".agent-spec.json")] for p in (ROOT / "agents").glob("*.agent-spec.json"))
# The pairs split so far: #696's two, and #689's research checkers.
SKILL_PAIRS = [
    ("`verification`", "`code-review`"),
    ("`delegation-protocol`", "`verification`"),
    ("doc-accuracy-analyzer", "decision-research"),
]


def _prompt_and_context_texts(agent):
    """The agent's system prompt and each context file it loads (contextNames), as (source, text) pairs."""
    spec = json.loads((ROOT / "agents" / f"{agent}.agent-spec.json").read_text(encoding="utf-8"))
    texts = [(f"{agent} systemPrompt", spec["config"]["systemPrompt"])]
    for name in spec["dependencies"].get("context", {}).get("contextNames", []):
        texts.append((f"context/{name}", (ROOT / "context" / name).read_text(encoding="utf-8")))
    return texts


def test_the_pair_check_covers_every_agent_and_its_context_files():
    assert {"konductor", "konductor-mux-orchestrator", "konductor-cmux-orchestrator", "k-developer"} <= set(AGENTS)
    assert any(src == "context/k-specialist-rules.md" for src, _ in _prompt_and_context_texts("k-developer"))


@pytest.mark.parametrize("agent", AGENTS)
def test_no_sentence_of_the_prompt_or_its_context_files_loads_two_skills_of_a_pair(agent):
    # As #689: each skill step sits in a sentence of its own, so one skill can be loaded, tested or removed alone.
    # Context files hold whole paragraphs on one line, so this splits on sentence ends, not only on lines.
    both = []
    for source, text in _prompt_and_context_texts(agent):
        for line in text.splitlines():
            for sentence in line.split(". "):
                both += [f"{source}: {sentence[:90]}" for a, b in SKILL_PAIRS if a in sentence and b in sentence]
    assert both == []
