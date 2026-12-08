# SPDX-License-Identifier: Apache-2.0
"""scripts/check-kiro-power-import-url-version.sh: tag-pinned links in SKILL.md files."""
import shutil
import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SCRIPT = REPO_ROOT / "scripts" / "check-kiro-power-import-url-version.sh"
LINK = "https://github.com/aws-solutions/konductor/blob/{tag}/docs/user-guide/agents.md"


def _repo(tmp_path, skill_rel, tag):
    """Make a git repo at VERSION 2.1.0 with one SKILL.md at skill_rel linking to tag."""
    (tmp_path / "scripts").mkdir()
    shutil.copy(SCRIPT, tmp_path / "scripts" / SCRIPT.name)
    (tmp_path / "VERSION").write_text("2.1.0\n", encoding="utf-8")
    skill = tmp_path / skill_rel
    skill.parent.mkdir(parents=True)
    skill.write_text(f"# Skill\n\n[agents]({LINK.format(tag=tag)})\n", encoding="utf-8")
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    subprocess.run(["git", "add", "-A"], cwd=tmp_path, check=True)
    return subprocess.run(
        ["bash", str(tmp_path / "scripts" / SCRIPT.name)], cwd=tmp_path, capture_output=True, text=True
    )


def test_stale_link_in_power_skill_fails(tmp_path):
    r = _repo(tmp_path, "powers/konductor/skills/konductor-setup/SKILL.md", "v2.0.0")
    assert r.returncode == 1
    assert "powers/konductor/skills/konductor-setup/SKILL.md" in r.stderr
    assert "v2.0.0" in r.stderr


def test_stale_link_in_top_level_skill_fails(tmp_path):
    r = _repo(tmp_path, "skills/demo/SKILL.md", "v2.0.0")
    assert r.returncode == 1
    assert "skills/demo/SKILL.md" in r.stderr


def test_current_link_in_skill_passes(tmp_path):
    r = _repo(tmp_path, "powers/konductor/skills/konductor-setup/SKILL.md", "v2.1.0")
    assert r.returncode == 0, r.stderr


def test_current_tree_passes():
    r = subprocess.run(["bash", str(SCRIPT)], cwd=REPO_ROOT, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
