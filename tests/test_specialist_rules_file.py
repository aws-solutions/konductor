# SPDX-License-Identifier: Apache-2.0
"""The specialist handoff rules live in context/k-specialist-rules.md, which only the k-* specialists load, so the
orchestrators do not carry them. konductor's prompt no longer has the k-light-ui-testing exception or the TODO block."""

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
    assert names == sorted(SPECIALISTS + ORCHESTRATORS)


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


def test_konductor_prompt_drops_the_light_ui_exception_and_the_todo_block():
    prompt = _spec("konductor")["config"]["systemPrompt"]
    assert "## Direct-Execution Exception" not in prompt
    assert "## TODO Tracking" not in prompt
