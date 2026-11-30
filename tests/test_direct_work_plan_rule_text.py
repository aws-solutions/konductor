# SPDX-License-Identifier: Apache-2.0
"""The Direct Work plan rule: `konductor` in `auto` mode picks solo or team per task, says which in a `Plan:` line,
and a team is spawned writers, one per part."""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _direct_work():
    return (ROOT / "context" / "k-direct-work.md").read_text(encoding="utf-8")


def _prompt():
    spec = json.loads((ROOT / "agents" / "konductor.agent-spec.json").read_text(encoding="utf-8"))
    return spec["config"]["systemPrompt"]


def test_small_work_is_solo_and_parts_or_phases_make_a_team():
    text = _direct_work()
    assert "Small work is always solo: one part, or three files or fewer and about 150 lines or fewer." in text
    assert "Two or more independent parts that each have about 40 lines or 2 files or more are a team" in text
    assert "A request for three or more phases end to end is a team: the owner of each phase in order. Anything else is solo." in text
    assert (
        "Anything else is solo. When work of three files or fewer and about 150 lines or fewer names three or "
        "more phases, size wins: it stays solo, and you do each phase yourself, in order."
    ) in text
    assert "Risk does not make a team; it decides the review." in text
    assert 'What the user says wins ("work alone", "use agents").' in text


def test_a_reply_that_stops_at_an_sop_command_still_has_a_plan_line():
    assert (
        "When the SOP check stops at an SOP's command, write `Plan: solo, because the SOP runs from its command` "
        "and stop there."
    ) in _direct_work()


def test_a_team_is_spawned_writers_not_a_script():
    text = _direct_work()
    assert "A team of parts means one `k-developer` spawned per part, each with its own brief." in text
    assert "Do not write the fix yourself and call a script a worker." in text
    assert "spawn a specialist in two cases only: your plan is `team`, or a step needs" in text


def test_team_writers_own_disjoint_files_with_or_without_git():
    text = _direct_work()
    assert "Under a team plan each writer owns files no other writer touches." in text
    assert (
        "With no git, or with uncommitted changes in a git repo, give each its own directory or file list in this "
        "tree, and check afterwards that no file was touched twice."
    ) in text
    assert (
        "Under a team plan you write nothing but the integration: you brief, merge the parts, resolve conflicts "
        "and rerun the checks."
    ) in text
    assert "Under a solo plan you are the only writer, so stage only the paths you changed." in text


def test_the_prompt_asks_for_the_plan_line_after_the_sop_check():
    # Mode-neutral: in coordinator mode the Direct Work rules are not loaded, so the prompt points at them.
    assert (
        "Run your Direct Work rules' SOP check on every request before you start or route any work. "
        "Then write your Plan line when your Direct Work rules ask for one."
    ) in _prompt()


def test_docs_describe_the_adaptive_shape():
    readme = (ROOT / "cli" / "README.md").read_text(encoding="utf-8")
    concepts = (ROOT / "docs" / "user-guide" / "concepts.md").read_text(encoding="utf-8")
    assert "chooses per task whether to work alone or use specialists" in readme
    assert "`konductor` ships in its adaptive shape" in concepts
    assert "single-writer shape" not in concepts


TEAM_CLAUSE = (
    "only for a tool, skill or SOP it lacks or for work it splits into a team (one writer per independent "
    "part, or the owner of each phase for a request of three or more phases"
)
SPAWN_SUMMARY_PAGES = (
    "README.md",
    "docs/user-guide/concepts.md",
    "docs/user-guide/quick-start.md",
    "docs/user-guide/use-cases/plan-and-verify-work.md",
    "docs/index.html",
    "docs/site/user-guide.html",
)


def test_docs_name_the_team_plan_wherever_they_sum_up_spawning():
    for rel in SPAWN_SUMMARY_PAGES:
        text = " ".join((ROOT / rel).read_text(encoding="utf-8").split())
        assert TEAM_CLAUSE in text, rel
        assert "small work stays solo, even across phases" in text, rel
        assert "or for parallel work on disjoint files" not in text, rel
        assert "or for independent work on disjoint files" not in text, rel
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    assert "`auto`, the default, is the adaptive shape described" in readme
    concepts = (ROOT / "docs" / "user-guide" / "concepts.md").read_text(encoding="utf-8")
    assert (
        "spawns specialists for tools it lacks or for a team (one writer per part, or each phase's owner in order; "
        "small work stays solo, even across phases)."
    ) in concepts
    assert "single-writer shape" not in readme
    agents = (ROOT / "docs" / "user-guide" / "agents.md").read_text(encoding="utf-8")
    assert "| `konductor` | Works solo or with a team. Does the work, reviews at each phase gate. |" in agents
    for rel in ("docs/index.html", "docs/site/user-guide.html"):
        text = (ROOT / rel).read_text(encoding="utf-8")
        assert "HUB: SOLO OR TEAM" in text, rel
        assert "SINGLE WRITER" not in text and "Single writer." not in text, rel


def test_small_multi_phase_work_names_the_sop_and_does_the_phases():
    text = _direct_work()
    assert (
        "and you stop there: typing the command is the consent. Work of three files or fewer and about 150 lines "
        "or fewer that names phases gets the SOP's name in one line, and you do each phase yourself, in order."
    ) in text
    assert "The SOP check still comes first." not in text


def test_the_prompt_lets_small_multi_phase_work_run_the_phases():
    assert 'Work through the chain only when no SOP matches, the matched SOP is unavailable, or your Direct Work rules have you do each phase yourself.' in _prompt()
