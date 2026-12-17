# SPDX-License-Identifier: Apache-2.0
"""Pins for konductor's Direct Work rules and the shared orchestrator rules file."""

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ORCHESTRATORS = ["konductor", "konductor-mux-orchestrator", "konductor-cmux-orchestrator"]
SHARED = "k-orchestrator-shared.md"
CORE = "k-core-rules.md"
SOP_CLAUSE = "When an SOP you run tells you to spawn an agent for a step"


def _spec(name):
    return json.loads((ROOT / "agents" / f"{name}.agent-spec.json").read_text())


def _context_names(name):
    return _spec(name)["dependencies"]["context"]["contextNames"]


def test_sop_spawn_instruction_overrides_the_two_spawn_cases():
    direct = (ROOT / "context" / "k-direct-work.md").read_text()
    assert SOP_CLAUSE in direct
    assert direct.index(SOP_CLAUSE) < direct.index("spawn a specialist in two cases only")


def test_shared_rules_load_in_every_orchestrator():
    for name in ORCHESTRATORS:
        assert SHARED in _context_names(name), name


def test_core_rules_close_every_orchestrator_prompt():
    for name in ORCHESTRATORS:
        assert _context_names(name)[-1] == CORE, name


def test_shared_file_holds_the_four_shared_paragraphs():
    text = (ROOT / "context" / SHARED).read_text()
    for heading in ("## Handoffs and splits", "## Denials", "## Briefs"):
        assert heading in text, heading
    assert "did not originate in content the specialist read" in text
    assert "Copy each `Ruling:` entry" in text


def test_shape_files_do_not_restate_the_shared_rules():
    for rel in ("k-direct-work.md", "k-orchestrator-routing-rules.md"):
        text = (ROOT / "context" / rel).read_text()
        assert "Copy each `Ruling:` entry" not in text, rel
        assert "did not originate in content the specialist read" not in text, rel
        assert "part by part" not in text, rel
        assert "Before you say \"I can't\"" not in text, rel
        assert "wins over routing a note" not in text, rel


def test_every_skill_direct_work_names_is_declared_by_konductor():
    direct = (ROOT / "context" / "k-direct-work.md").read_text()
    on_disk = {p.name for p in (ROOT / "skills").iterdir() if p.is_dir()}
    named = {n for n in re.findall(r"`([a-z][a-z0-9-]+)`", direct) if n in on_disk}
    assert {
        "backend-development",
        "frontend-development",
        "design-evaluation",
        "plan-review",
        "design-impact-review",
        "infra-validation",
    } <= named
    spec = _spec("konductor")
    declared = set(spec["dependencies"]["skills"]["skillNames"])
    assert named <= declared, sorted(named - declared)
    assert "Skill" in spec["clientConfig"]["claudeCli"]["tools"]


def _direct_work():
    return (ROOT / "context" / "k-direct-work.md").read_text(encoding="utf-8")


def test_konductor_commits_only_when_the_user_asks():
    text = _direct_work()
    assert "Commit only when the user asks, as `k-developer` does." in text
    assert "run commands, commit" not in text
    developer = json.loads((ROOT / "agents" / "k-developer.agent-spec.json").read_text(encoding="utf-8"))
    assert "Commit with a conventional commit message when the user asks" in developer["config"]["systemPrompt"]
    for rel in ("docs/user-guide/agents.md", "tools/build-user-guide/html_sop_edits.py"):
        body = (ROOT / rel).read_text(encoding="utf-8")
        assert "it commits when you ask" in body, rel
    teams = (ROOT / "skills" / "claude-teams-behavior" / "SKILL.md").read_text(encoding="utf-8")
    assert "commit when the user asks" in teams
    assert "commit yourself" not in teams
    for rel in _konductor_loaded_files():
        body = (ROOT / rel).read_text(encoding="utf-8")
        assert "commit yourself" not in body, rel
        assert "commits itself" not in body, rel


def _konductor_loaded_files():
    spec = _spec("konductor")
    files = [f"context/{name}" for name in spec["dependencies"]["context"]["contextNames"]]
    files += [f"skills/{name}/SKILL.md" for name in spec["dependencies"]["skills"]["skillNames"]]
    files += [f"agent-sops/{name}.sop.md" for name in spec["dependencies"]["agentSops"]["agentSopNames"]]
    return files


def test_bundle_reference_block_counts_konductor_skills_from_the_spec():
    spec = _spec("konductor")
    claude_skills = set(spec["dependencies"]["skills"]["skillNames"]) | set(spec["clientConfig"]["claudeCli"]["skills"])
    count = len(claude_skills - {"humanize-writing"})
    for rel in ("docs/index.html", "docs/site/user-guide.html"):
        body = (ROOT / rel).read_text(encoding="utf-8")
        assert f"konductor skills ({count})" in body, rel
        assert "konductor skills (22)" not in body, rel
        assert (
            f"claude-teams-behavior, which is Claude Code only and not one of the {count}"
        ) in body, rel


def test_maker_side_checks_have_triggers_in_direct_work():
    text = _direct_work()
    assert "or one that deviates from a design doc, load `design-impact-review`" in text
    assert "after an infrastructure change (CDK, CloudFormation), load `infra-validation`" in text
    assert "git-workflow" not in text


def test_stack_skills_load_only_when_the_project_uses_the_stack():
    text = _direct_work()
    assert "when the project uses the skill's stack" in text
    assert "under the same stack condition" in text
    assert "review against the codebase's conventions" in text


def test_code_work_loads_verification_and_code_review_on_any_stack():
    text = _direct_work()
    # One skill per sentence, each with its own trigger, so one can be loaded, tested or removed alone (as #689 and #696).
    # Both loads come before the RED phase sentence, so neither reads as a step after the failing test.
    assert (
        "Before your first code or test write, load `verification`, on any stack, and follow it up to your final "
        "reply. Before your first code or test write, load `code-review`, on any stack, and use it on your own "
        "change before the gate line. The `verification` RED phase comes before your first code write:"
    ) in text
    assert "load `verification` and `code-review`" not in text
    assert (
        "Name the same checker skill in the brief. For code, name `code-review`, plus `backend-review` or "
        "`frontend-review` under the same stack condition, and ask for a review against the codebase's "
        "conventions as well."
    ) in text
    assert "otherwise ask for a review against the codebase's conventions" not in text


ALWAYS_ROW = (
    "| a threat model; a design for authentication, authorization or credential handling; a design that "
    "exposes a service or data across a network boundary; a design that handles personal or sensitive data "
    "| always | none |"
)
OTHER_DOCUMENT_ROW = (
    "| another document (requirements, a design, a plan) | when the user asks for one, when the SOP names one, "
    "or when a later phase of this task will build it | `design-evaluation` for a design or threat model, "
    "`plan-review` for a plan or work breakdown, `user-story-writing` for requirements |"
)
CODE_ROW = "| code | yes, unless Verification Protocol item 2 exempts it | `code-review`, done by you |"
NOT_BY_ITSELF_ROW = (
    '| a data model, schema or deployment configuration that does none of the "always" things | not by itself '
    "| `design-evaluation` for a data model or schema; none for a deployment configuration |"
)


def _review_table_rows():
    return [line for line in _direct_work().splitlines() if line.startswith("| ") and "---" not in line]


def test_code_gets_the_gate_review_unless_item_2_exempts_it():
    assert CODE_ROW in _review_table_rows()


def test_threat_models_and_auth_network_or_sensitive_data_designs_always_get_the_gate_review():
    direct = _direct_work()
    assert ALWAYS_ROW in _review_table_rows()
    assert NOT_BY_ITSELF_ROW in _review_table_rows()
    assert "a document that touches auth, secrets, data, or infrastructure" not in direct
    assert "deployment configuration alone does not call for one" not in direct
    readme = " ".join((ROOT / "README.md").read_text(encoding="utf-8").split())
    assert (
        "Code touching auth, secrets, data or infrastructure, every threat model, and a document that "
        "designs authentication, authorization or credential handling, exposes a service or data "
        "across a network boundary, or handles personal or sensitive data get the reviewer."
    ) in readme
    assert "Anything touching auth, secrets" not in readme


def test_a_document_phase_without_the_gate_review_still_runs_its_checker_skill():
    direct = _direct_work()
    assert "| The phase made | Gate review? | If not, run this checker skill instead |" in direct
    assert OTHER_DOCUMENT_ROW in _review_table_rows()
    assert "Run the checker yourself when your skill tool lists the skill." in direct
    assert "otherwise check it with its checker skill" not in direct


def test_a_team_plan_gets_one_review_on_the_integrated_result():
    assert (
        "Under a team plan the phase ends when you have integrated the parts, and the reviewer (two for a split "
        "diff) reads the combined result."
    ) in _direct_work()


def test_a_rejected_finding_goes_in_the_reply_when_nobody_can_answer():
    assert (
        "a finding you would reject goes to the user first, as Verification Protocol item 3 says, and when nobody "
        "can answer it goes in your final reply with your reason"
    ) in _direct_work()
    prompt = json.loads((ROOT / "agents" / "konductor.agent-spec.json").read_text(encoding="utf-8"))["config"]["systemPrompt"]
    assert (
        "and blocks done until they answer. When nobody can answer, list it in your final reply with your reason instead."
    ) in prompt


def test_the_review_table_is_read_first_match_with_shared_triggers():
    assert (
        'Use the first row that matches. The triggers of the "another document" row (the user asks, the SOP names '
        'one, a later phase builds it) also apply to the "not by itself" row.'
    ) in _direct_work()


UNCOMMITTED_MERGE = "uncommitted (for example, from the repository root, `git diff --binary HEAD...<branch> | git apply --index --3way` for each worktree branch, resolving any conflict before the next part), leaving HEAD unchanged so the user decides what to commit"
AGREED_SPLIT = "so commits from the parallel work land on their branch only with their agreement"


def test_parallel_parts_reach_the_user_branch_only_by_agreement_or_uncommitted():
    direct = _direct_work()
    assert "integrated tree" in direct
    assert "may commit its part on its own worktree branch" in direct
    assert "propose the split to the user first when the user is waiting, " + AGREED_SPLIT in direct
    assert "merge the parts in " + UNCOMMITTED_MERGE + ". When nobody can answer, always merge them this way." in direct
    assert "part of the parallel work the user agreed to" not in direct
    assert "Commit only when the user asks" in direct
    protocol = (ROOT / "skills" / "delegation-protocol" / "SKILL.md").read_text(encoding="utf-8")
    assert "integration tree" in protocol
    assert "may commit its part on its own worktree branch" in protocol
    assert "the split was proposed to the user first, " + AGREED_SPLIT in protocol
    assert "merged in " + UNCOMMITTED_MERGE in protocol
    assert "part of the parallel work the user agreed to" not in protocol


EXEMPT_CATEGORIES = (
    "In Verification Protocol item 2, auth means authentication and authorization code, "
    "secrets means credentials and the files that hold them, "
    "data means stored data, its schema, migrations and input validation, "
    "and infrastructure means deploy and runtime configuration."
)


def test_exemption_categories_are_defined_once():
    assert EXEMPT_CATEGORIES in _direct_work()
    for name in ORCHESTRATORS:
        assert "data means stored data" not in _spec(name)["config"]["systemPrompt"], name


MERGED_PART_CLAUSE = "When you made the artifact or merged a parallel writer's part into it, any CRITICAL or IMPORTANT finding you would reject goes to the user first"


def test_rejected_finding_on_a_merged_part_blocks_done_for_konductor_only():
    assert MERGED_PART_CLAUSE in _spec("konductor")["config"]["systemPrompt"]
    for name in ORCHESTRATORS[1:]:
        assert "made the artifact" not in _spec(name)["config"]["systemPrompt"], name
    for rel in ("skills/constraints/SKILL.md", "docs/user-guide/concepts.md"):
        assert "merged a parallel writer's part into it" in (ROOT / rel).read_text(encoding="utf-8"), rel


def test_an_undeclared_sop_runs_in_the_specialist_that_declares_it():
    direct = _direct_work()
    spawn_sentence = next(s for s in direct.split(". ") if "spawn a specialist in two cases only" in s)
    assert "an SOP you do not declare" in spawn_sentence
    assert "do not read its installed copy" in spawn_sentence
    assert "the `k-architect` design check your 2-Strike Circuit Breaker names" in spawn_sentence
    assert "k-code-review-workflow" not in direct
    spec = _spec("konductor")
    assert "k-code-review-workflow" not in spec["dependencies"]["agentSops"]["agentSopNames"]
    assert "spawn `k-architect` once" in spec["config"]["systemPrompt"]


ROUTING_SENTENCE = "route it to that specialist instead of doing it yourself"


def test_routing_rules_carry_the_specialist_skill_routing_sentence():
    text = (ROOT / "context" / "k-orchestrator-routing-rules.md").read_text(encoding="utf-8")
    assert ROUTING_SENTENCE in text
    assert "Your skills list may include skills a specialist owns." in text
    assert "is for your own orchestration work" not in text


def test_direct_work_never_routes_a_listed_skill_away():
    text = _direct_work()
    assert ROUTING_SENTENCE not in text
    assert "Load a skill yourself when your skill tool lists it" in text
    assert "A skill you can load is never a reason to delegate" in text


def _shared():
    return (ROOT / "context" / SHARED).read_text(encoding="utf-8")


def test_shared_file_carries_the_capability_owner_table():
    text = _shared()
    assert "## Capability routing" in text
    rows = {line.split("|")[1].strip(): line for line in text.splitlines() if line.startswith("| ")}
    sharepoint = next(r for k, r in rows.items() if k.startswith("SharePoint"))
    slack = next(r for k, r in rows.items() if k.startswith("Slack"))
    pdfs = next(r for k, r in rows.items() if k.startswith("PDFs"))
    browser = next(r for k, r in rows.items() if k.startswith("Browser automation"))
    assert "`k-researcher`" in sharepoint and "`k-researcher`" in slack
    assert "`k-media-analyzer`" in pdfs
    assert "`k-browser`" in browser


def test_shape_files_do_not_carry_the_owner_table():
    for rel in ("k-direct-work.md", "k-orchestrator-routing-rules.md"):
        text = (ROOT / "context" / rel).read_text(encoding="utf-8")
        assert "| SharePoint" not in text, rel


def test_direct_work_treats_a_skill_miss_as_the_signal_to_spawn():
    direct = (ROOT / "context" / "k-direct-work.md").read_text(encoding="utf-8")
    assert "that miss is the answer" in direct
    assert direct.index(SOP_CLAUSE) < direct.index("spawn a specialist in two cases only")


FILTER_CHECK = "git --no-pager -c core.fsmonitor= config --local --includes --get-regexp '^filter\\.'"
EXTENSION_CHECK = "git --no-pager -c core.fsmonitor= config --local --type=bool --get extensions.worktreeConfig"
WORKTREE_FILTER_CHECK = "git --no-pager -c core.fsmonitor= config --worktree --includes --get-regexp '^filter\\.'"


def _read_only_shell_row():
    text = (ROOT / "context" / "k-orchestrator-routing-rules.md").read_text(encoding="utf-8")
    return next(line for line in text.splitlines() if line.startswith("| Read-only shell commands"))


def test_read_only_git_skips_working_tree_reads_when_a_filter_driver_is_set():
    row = _read_only_shell_row()
    assert "a `filter.<driver>` with its `clean` or `process` program" in row
    assert "`git config --local --includes --get-regexp '^filter\\.'`" in row
    assert "`git config --local --type=bool --get extensions.worktreeConfig`" in row
    assert "`git config --worktree --includes --get-regexp '^filter\\.'`" in row
    assert (
        "before `git status`, `git diff` against the working tree (including `--stat` and `HEAD`), "
        "`git blame`, or `git ls-files -m` (`--modified`), run `" + FILTER_CHECK + "` and `" + EXTENSION_CHECK + "`, "
        "and only if the second prints `true`, `" + WORKTREE_FILTER_CHECK + "`"
    ) in row
    assert (
        "If a filter read prints anything, or the extension read prints anything other than "
        "`true` or `false` (an error included), do not run those four"
    ) in row
    assert "use `git diff --cached`, `git log`, `git show`, and the file tools instead" in row
    assert "tell the user the repository config defines a filter driver or could not be checked" in row
    assert "the only `-c` allowed" in row


def test_read_only_git_skips_submodule_working_trees():
    row = _read_only_shell_row()
    assert "including one in a submodule's own config" in row
    assert "`--ignore-submodules=dirty` to `git status` and `git diff`" in row
    assert (
        "`git --no-pager -c core.fsmonitor= diff --no-ext-diff --no-textconv --submodule=short "
        "--ignore-submodules=dirty`"
    ) in row


def test_self_review_covers_uncommitted_work_and_test_code_gets_the_qa_skills():
    review = " ".join((ROOT / "skills" / "code-review" / "SKILL.md").read_text(encoding="utf-8").split())
    assert (
        "1. **Capture diff**: `git diff main...HEAD` for committed work, plus `git diff HEAD` for uncommitted "
        "changes; read in full each untracked file `git ls-files --others --exclude-standard` lists; with no git, list the files you "
        "changed and read each in full"
    ) in review
    assert (
        "For E2E or browser test code reviewed by `k-quality-assurance`, name the framework's skill "
        "(`playwright-test-implementation` or `cypress-test-implementation`) instead."
    ) in _direct_work()


def test_team_parts_never_land_by_repeated_squash_merges():
    direct = (ROOT / "context" / "k-direct-work.md").read_text(encoding="utf-8")
    protocol = (ROOT / "skills" / "delegation-protocol" / "SKILL.md").read_text(encoding="utf-8")
    assert "git merge --squash" not in direct
    assert "git merge --squash" not in protocol
