# SPDX-License-Identifier: Apache-2.0
"""skills/policy-validation/scripts/score.py applies the STEP 4 rubric of SKILL.md.

Run:  python3 -m pytest tests/test_policy_validation_score.py -v
"""
import importlib.util
import json
import re
import subprocess
import sys
from pathlib import Path

import pytest

SKILL_DIR = Path(__file__).resolve().parent.parent / "skills" / "policy-validation"
SCRIPT = SKILL_DIR / "scripts" / "score.py"
_SPEC = importlib.util.spec_from_file_location("pv_score", SCRIPT)
score_mod = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(score_mod)

HEADINGS = {
    "iam": "IAM Policy Security Score",
    "encryption": "Encryption Coverage Score",
    "audit": "Audit Logging Completeness Score",
    "compliance": "Compliance Readiness Score",
}
SKILL_MD = (SKILL_DIR / "SKILL.md").read_text(encoding="utf-8")


def _rubric_bullets(category):
    """(label, points, per) for each '- **label**...: -N points' bullet under the category's STEP 4 heading."""
    head = f"#### **{HEADINGS[category]}"
    assert head in SKILL_MD, f"STEP 4 heading for {category} not found in SKILL.md"
    section = SKILL_MD.split(head, 1)[1].split("#### ", 1)[0]
    bullets = []
    for line in section.splitlines():
        match = re.match(r"- \*\*(.+?)\*\*(.*?): [-\u2212](\d+) points(.*)$", line)
        if match:
            tail = match.group(2) + ": " + match.group(4)
            bullets.append((match.group(1), int(match.group(3)), bool(re.search(r"\bper\b|\beach\b", tail))))
    return bullets


@pytest.mark.parametrize("category", list(HEADINGS))
def test_labels_points_and_per_flags_match_skill_md(category):
    bullets = _rubric_bullets(category)
    assert bullets, f"no rubric bullets found for {category}"
    script = [(label, points, per) for _, label, points, per in score_mod.RUBRIC[category]]
    assert script[: len(bullets)] == bullets
    # The compliance list has one more kind than SKILL.md has bullets: the minor-documentation alternative.
    assert len(script) - len(bullets) == (1 if category == "compliance" else 0)


def test_kind_names_are_unique_and_listed_by_kinds():
    listed = score_mod.kinds()
    names = [(k["category"], k["kind"]) for k in listed]
    assert len(names) == len(set(names))
    assert {k["category"] for k in listed} == set(HEADINGS)


def test_minor_documentation_gap_is_in_skill_md():
    assert "-2 for minor missing documentation" in SKILL_MD
    assert score_mod.category_score("compliance", {"minor_documentation_gap": 3})[0] == 94


def test_default_encryption_check_counts_under_one_of_two_kinds():
    """The rubric splits default encryption: SSE-KMS left on default keys is -40, an AWS-managed key where a
    customer managed key is needed is -15. The check list must send it to one of the two, never both."""
    assert "the default-encryption check counts under `unencrypted_data_store` only" not in SKILL_MD
    assert (
        "the default-encryption check counts under `unencrypted_data_store` (needs SSE-KMS, on default keys)"
        " or `aws_managed_keys` (needs a customer managed key, on an AWS-managed key), never both" in SKILL_MD
    )
    points = {k["kind"]: k["points"] for k in score_mod.kinds() if k["category"] == "encryption"}
    assert points["unencrypted_data_store"] == 40 and points["aws_managed_keys"] == 15


def test_weights_match_skill_md():
    labels = {"iam": "IAM Policy", "encryption": "Encryption", "audit": "Audit Logging", "compliance": "Compliance"}
    found = {}
    for name, label in labels.items():
        match = re.search(rf"\({label} Score [\u00d7x] (0\.\d+)\)", SKILL_MD)
        assert match, f"the weight line for {label} was not found in SKILL.md"
        found[name] = round(float(match.group(1)) * 100)
    assert found == score_mod.WEIGHT_PCT
    assert sum(score_mod.WEIGHT_PCT.values()) == 100


def test_tiers_match_skill_md():
    for floor, label in score_mod.TIERS:
        assert re.search(rf"\*\*{floor}-\d+\*\*: {re.escape(label)}\b", SKILL_MD), label


def test_status_legend_matches_the_report_layout_in_skill_md():
    assert f"Pass: Score \u2265 {score_mod.PASS_MIN}" in SKILL_MD
    assert f"Warning: Score {score_mod.WARNING_MIN}-{score_mod.PASS_MIN - 1}" in SKILL_MD
    assert f"Fail: Score < {score_mod.WARNING_MIN}" in SKILL_MD


def test_skill_md_states_the_rounding_rule():
    assert "rounded half up" in SKILL_MD


def test_nothing_found_scores_100_everywhere():
    out = score_mod.compute({})
    assert out["scores"] == {"iam": 100, "encryption": 100, "audit": 100, "compliance": 100}
    assert out["overall"] == 100 and out["tier"] == "Hardened Production"


def test_per_policy_kinds_multiply_and_flat_kinds_do_not():
    score, deductions = score_mod.category_score("iam", {"wildcard_action": 2, "missing_permission_boundary": 3})
    assert score == 100 - 60 - 20
    assert {d["kind"]: d["points"] for d in deductions} == {"wildcard_action": 60, "missing_permission_boundary": 20}


def test_a_category_floors_at_zero():
    assert score_mod.category_score("audit", {"cloudtrail_not_enabled": 1, "missing_service_logs": 9})[0] == 0


def test_overall_is_the_weighted_sum_written_out():
    counts = {
        "iam": {"wildcard_action": 2},  # 40
        "encryption": {"unencrypted_data_store": 1},  # 60
        "audit": {"cloudtrail_not_enabled": 1, "no_security_alarms": 1, "logs_not_in_secure_bucket": 1},  # 25
        "compliance": {"critical_gap": 1, "suggestion_gap": 2},  # 75
    }
    out = score_mod.compute(counts)
    assert out["scores"] == {"iam": 40, "encryption": 60, "audit": 25, "compliance": 75}
    assert out["formula"] == "0.30x40 + 0.25x60 + 0.25x25 + 0.20x75 = 48"
    assert out["overall"] == 48 and out["overall_status"] == "Fail" and out["tier"] == "Fail"


def test_overall_rounds_half_up_where_float_arithmetic_rounds_down():
    # 0.30*97 + 0.25*14 + 0.25*46 + 0.20*77 is 59.49999999999999 in floats; the exact sum is 59.5.
    scores = {"iam": 97, "encryption": 14, "audit": 46, "compliance": 77}
    assert score_mod.overall_score(scores) == 60
    assert score_mod.status(60) == "Warning"


@pytest.mark.parametrize(
    "scores,expected",
    [
        ({"iam": 100, "encryption": 100, "audit": 100, "compliance": 100}, 100),
        ({"iam": 0, "encryption": 0, "audit": 0, "compliance": 0}, 0),
        ({"iam": 70, "encryption": 100, "audit": 80, "compliance": 100}, 86),
    ],
)
def test_overall_score_values(scores, expected):
    assert score_mod.overall_score(scores) == expected


@pytest.mark.parametrize(
    "score,expected_status,expected_tier",
    [
        (100, "Pass", "Hardened Production"),
        (85, "Pass", "Standard Production"),
        (79, "Warning", "MVP Production"),
        (70, "Warning", "MVP Production"),
        (65, "Warning", "Warning"),
        (59, "Fail", "Fail"),
    ],
)
def test_status_and_tier_bands(score, expected_status, expected_tier):
    assert score_mod.status(score) == expected_status
    assert score_mod.tier(score) == expected_tier


@pytest.mark.parametrize(
    "counts",
    [
        {"iam": {"nonsense": 1}},
        {"network": {}},
        {"iam": {"wildcard_action": -1}},
        {"iam": {"wildcard_action": "2"}},
        {"iam": []},
    ],
)
def test_unknown_names_and_bad_counts_are_refused(counts):
    with pytest.raises(ValueError):
        score_mod.compute(counts)


def _run(*args, stdin=None):
    return subprocess.run(
        [sys.executable, str(SCRIPT), *args], input=stdin, capture_output=True, text=True, check=False
    )


def test_cli_reads_stdin_and_flag():
    counts = '{"iam": {"wildcard_resource": 1}}'
    for done in (_run(stdin=counts), _run("--counts", counts)):
        assert done.returncode == 0
        assert json.loads(done.stdout)["scores"]["iam"] == 70


def test_cli_bad_input_exits_64():
    assert _run(stdin="[]").returncode == 64
    assert _run(stdin="not json").returncode == 64
    assert _run("--counts", '{"iam": {"x": 1}}').returncode == 64
    assert _run("--bogus").returncode == 64


def test_cli_output_is_ascii_and_kinds_lists_every_kind():
    assert _run("--counts", "{}").stdout.isascii()
    listed = json.loads(_run("--kinds").stdout)
    assert len(listed) == sum(len(rows) for rows in score_mod.RUBRIC.values())
