# SPDX-License-Identifier: Apache-2.0
"""skills/design-quality-check/scripts/score.py turns an issue list into the score the Rubric table defines.

Run:  python3 -m pytest tests/test_design_quality_check_score.py -v
"""
import importlib.util
import json
import re
import subprocess
import sys
from pathlib import Path

import pytest

SKILL_DIR = Path(__file__).resolve().parent.parent / "skills" / "design-quality-check"
SCRIPT = SKILL_DIR / "scripts" / "score.py"
_SPEC = importlib.util.spec_from_file_location("dqc_score", SCRIPT)
score_mod = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(score_mod)


@pytest.mark.parametrize(
    "important,suggestion,missing,expected",
    [
        (0, 0, 0, 5),
        (0, 1, 0, 4),
        (0, 3, 0, 4),
        (0, 4, 0, 3),
        (1, 0, 0, 3),
        (2, 9, 0, 3),
        (1, 0, 1, 3),  # a missing section is an IMPORTANT issue; one or two keep the score at 3
        (2, 0, 2, 3),
        (3, 0, 0, 2),
        (7, 0, 0, 2),
        (3, 0, 1, 1),
        (4, 2, 4, 1),
    ],
)
def test_score_bands(important, suggestion, missing, expected):
    assert score_mod.score(important, suggestion, missing) == expected


@pytest.mark.parametrize("args", [(-1, 0, 0), (0, -1, 0), (0, 0, -1), (1, 0, 2), (True, 0, 0), (1.5, 0, 0)])
def test_impossible_counts_are_refused(args):
    with pytest.raises(ValueError):
        score_mod.score(*args)


def test_advance_follows_the_quality_gate():
    assert score_mod.result(2, 0, 0)["advance"] is True
    assert score_mod.result(3, 0, 0)["advance"] is False


def test_gates_match_the_rubric_table_in_skill_md():
    text = (SKILL_DIR / "SKILL.md").read_text(encoding="utf-8")
    rows = re.findall(r"^\| (\d) +\| .*? \| (.*?) +\|$", text, re.M)
    table = {int(score): gate for score, gate in rows}
    assert table == score_mod.GATES


def test_advance_threshold_matches_the_quality_gate_in_skill_md():
    text = (SKILL_DIR / "SKILL.md").read_text(encoding="utf-8")
    match = re.search(r"Score \u2265 (\d) required to advance", text)
    assert match, "the sentence 'Score \u2265 N required to advance' was not found in SKILL.md"
    assert int(match.group(1)) == score_mod.ADVANCE_MIN


def _run(*args, stdin=None):
    return subprocess.run(
        [sys.executable, str(SCRIPT), *args], input=stdin, capture_output=True, text=True, check=False
    )


def test_cli_reads_flags():
    done = _run("--important", "2", "--suggestion", "5")
    assert done.returncode == 0
    assert json.loads(done.stdout)["score"] == 3


def test_cli_reads_json_from_stdin():
    done = _run(stdin='{"important": 3, "suggestion": 0, "missing_sections": 1}')
    assert done.returncode == 0
    assert json.loads(done.stdout)["score"] == 1


@pytest.mark.parametrize(
    "args,stdin",
    [
        ((), "not json"),
        ((), "[1]"),
        ((), '{"important": -2}'),
        ((), '{"importnat": 3}'),  # a typo is refused, not read as no issues
        (("--important", "x"), ""),
        (("--missing-sections", "1"), ""),  # more missing sections than IMPORTANT issues
    ],
)
def test_cli_bad_input_exits_64(args, stdin):
    done = _run(*args, stdin=stdin)
    assert done.returncode == 64
    assert done.stderr.startswith("error:")
