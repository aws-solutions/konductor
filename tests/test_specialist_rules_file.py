# SPDX-License-Identifier: Apache-2.0
"""The specialist handoff rules live in context/k-specialist-rules.md, which only the k-* specialists load, so the
orchestrators do not carry them. konductor's prompt no longer has the k-light-ui-testing exception."""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SPECIALISTS = ["k-architect", "k-browser", "k-developer", "k-media-analyzer", "k-product-manager",
               "k-quality-assurance", "k-researcher", "k-tpm"]
ORCHESTRATORS = ["konductor", "konductor-mux-orchestrator", "konductor-cmux-orchestrator"]


def _spec(name):
    return json.loads((ROOT / "agents" / f"{name}.agent-spec.json").read_text(encoding="utf-8"))


def _context_names(name):
    return _spec(name)["dependencies"]["context"]["contextNames"]


def test_every_agent_spec_is_a_specialist_or_an_orchestrator():
    names = sorted(p.name.removesuffix(".agent-spec.json") for p in (ROOT / "agents").glob("*.agent-spec.json"))
    assert names == sorted(SPECIALISTS + ORCHESTRATORS), (
        "new agent spec: add it to SPECIALISTS or ORCHESTRATORS, and give a specialist k-specialist-rules.md"
    )


def test_specialists_load_the_specialist_rules_after_the_core_rules():
    for name in SPECIALISTS:
        names = _context_names(name)
        assert names.index("k-specialist-rules.md") == names.index("k-core-rules.md") + 1


def test_orchestrators_do_not_load_the_specialist_rules():
    for name in ORCHESTRATORS:
        assert "k-specialist-rules.md" not in _context_names(name)


def test_handoff_section_moved_out_of_the_core_rules():
    core = (ROOT / "context" / "k-core-rules.md").read_text(encoding="utf-8")
    rules = (ROOT / "context" / "k-specialist-rules.md").read_text(encoding="utf-8")
    assert "## Specialist handoffs" not in core
    assert rules.startswith("## Specialist handoffs\n")
    assert "If you are a `k-*` specialist, never spawn another agent" in rules


def test_konductor_prompt_drops_the_light_ui_exception_and_keeps_the_todo_block():
    prompt = _spec("konductor")["config"]["systemPrompt"]
    assert "## Direct-Execution Exception" not in prompt
    assert "## TODO Tracking" in prompt


def test_the_routing_row_is_the_whole_light_ui_rule_for_coordinator_konductor():
    # konductor in coordinator mode has no prompt carve-out left, so this row must keep the shell-state steps.
    routing = (ROOT / "context" / "k-orchestrator-routing-rules.md").read_text(encoding="utf-8")
    row = next(line for line in routing.splitlines() if line.startswith("| `k-light-ui-testing` SOP, Steps 1, 3, 5, and 7"))
    assert "run in your own shell so the steps share state" in row
    assert "for `konductor` in `coordinator` mode this row is the whole rule" in row
    for name in ("konductor-mux-orchestrator", "konductor-cmux-orchestrator"):
        assert "## Direct-Execution Exception: `k-light-ui-testing`" in _spec(name)["config"]["systemPrompt"], name


def test_specialist_rules_name_the_core_rule_they_point_at():
    rules = (ROOT / "context" / "k-specialist-rules.md").read_text(encoding="utf-8")
    assert "a core rule 9 confirmation" in rules
