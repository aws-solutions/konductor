# SPDX-License-Identifier: Apache-2.0
"""The three most-loaded skills keep their rules in SKILL.md and their long detail in references/."""

from pathlib import Path

SKILLS = Path(__file__).resolve().parent.parent / "skills"


def _read(rel):
    return (SKILLS / rel).read_text(encoding="utf-8")


def test_code_review_keeps_its_rules_and_points_to_the_pr_steps():
    core = _read("code-review/SKILL.md")
    ref = _read("code-review/references/pr-workflow.md")
    assert "Read `references/pr-workflow.md` before you create a PR" in core
    for rule in ("## Explicit Publish Authorization", "### Review a Source Tree", "## Post-Implementation Review"):
        assert rule in core, rule
    for step in ("## Create PR", "## Review Diff", "## Address Feedback"):
        assert step in ref and step.replace("## ", "### ") not in core, step
    assert "gh pr create --draft" in ref


def test_delegation_protocol_keeps_the_sop_rules_and_points_to_the_tables():
    core = _read("delegation-protocol/SKILL.md")
    ref = _read("delegation-protocol/references/agent-registry.md")
    # One cue covers both moved tables: the Agents table and the SOP registrations (Fable, 2026-12-02).
    assert (
        "Read `references/agent-registry.md` when you choose which specialist owns a task (its Agents table gives each "
        "one's purpose and when to spawn it), or when a step names an SOP to run and you need the agent that declares it."
    ) in core
    assert "## Per-Agent SOP Registrations" in core
    assert "When a SOP is registered on more than one agent" in core
    assert "MUST be invoked directly rather than routed through a specialist-agent lookup" in core
    assert "### Tool-to-Agent Routing" in core
    for agent in ("k-product-manager", "k-architect", "k-developer", "k-media-analyzer"):
        assert f"`{agent}`" in core, agent
    assert "| `k-architect`" in ref and "| `k-architect`" not in core
    assert "Registered SOPs (own `agentSopNames`)" in ref


def test_delegation_protocol_names_the_file_of_any_moved_table_it_mentions():
    core = _read("delegation-protocol/SKILL.md")
    for line in core.splitlines():
        if "When to Spawn" in line or "Agents table" in line:
            assert "references/agent-registry.md" in line, line


def test_user_story_writing_keeps_the_template_and_points_to_the_examples():
    core = _read("user-story-writing/SKILL.md")
    ref = _read("user-story-writing/references/examples.md")
    assert "### Artifact Structure" in core and "## Quality Gate" in core
    assert "Read `references/examples.md` when you want to see two finished epics" in core
    assert "<examples>" in ref and "<examples>" not in core
