# SPDX-License-Identifier: Apache-2.0
"""scripts/check-kiro-power-import-url-version.sh: tag-pinned links in tracked skills/ and powers/ files."""
import shutil
import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SCRIPT = REPO_ROOT / "scripts" / "check-kiro-power-import-url-version.sh"
LINK = "https://github.com/aws-solutions/konductor/blob/{tag}/docs/user-guide/agents.md"


def _versions():
    """Return (current, stale): the real VERSION and a different, lower version.

    Lowers the last non-zero part (patch, then minor, then major) by one. An
    all-zero VERSION has nothing lower, so it gets a patch of 1 instead.
    """
    current = (REPO_ROOT / "VERSION").read_text(encoding="utf-8").strip()
    parts = [int(p) for p in current.split(".")]
    for i in (2, 1, 0):
        if parts[i] > 0:
            parts[i] -= 1
            break
    else:
        parts[2] = 1
    return current, ".".join(str(p) for p in parts)


def _repo(tmp_path, skill_rel, linked_stale):
    """Make a git repo at the real VERSION with one SKILL.md linking to a stale or current tag."""
    current, stale = _versions()
    tag = f"v{stale if linked_stale else current}"
    (tmp_path / "scripts").mkdir()
    shutil.copy(SCRIPT, tmp_path / "scripts" / SCRIPT.name)
    (tmp_path / "VERSION").write_text(f"{current}\n", encoding="utf-8")
    skill = tmp_path / skill_rel
    skill.parent.mkdir(parents=True)
    skill.write_text(f"# Skill\n\n[agents]({LINK.format(tag=tag)})\n", encoding="utf-8")
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    subprocess.run(["git", "add", "-A"], cwd=tmp_path, check=True)
    return subprocess.run(
        ["bash", str(tmp_path / "scripts" / SCRIPT.name)], cwd=tmp_path, capture_output=True, text=True
    )


def test_stale_link_in_power_skill_fails(tmp_path):
    r = _repo(tmp_path, "powers/konductor/skills/konductor-setup/SKILL.md", True)
    assert r.returncode == 1
    assert "powers/konductor/skills/konductor-setup/SKILL.md" in r.stderr
    assert f"v{_versions()[1]}" in r.stderr


def test_stale_link_in_top_level_skill_fails(tmp_path):
    r = _repo(tmp_path, "skills/demo/SKILL.md", True)
    assert r.returncode == 1
    assert "skills/demo/SKILL.md" in r.stderr


def test_stale_link_in_skill_reference_fails(tmp_path):
    r = _repo(tmp_path, "skills/demo/references/x.md", True)
    assert r.returncode == 1
    assert "skills/demo/references/x.md" in r.stderr


def test_stale_link_in_power_doc_fails(tmp_path):
    r = _repo(tmp_path, "powers/konductor/POWER.md", True)
    assert r.returncode == 1
    assert "powers/konductor/POWER.md" in r.stderr


def test_current_link_in_skill_reference_passes(tmp_path):
    r = _repo(tmp_path, "skills/demo/references/x.md", False)
    assert r.returncode == 0, r.stderr


def test_current_link_in_skill_passes(tmp_path):
    r = _repo(tmp_path, "powers/konductor/skills/konductor-setup/SKILL.md", False)
    assert r.returncode == 0, r.stderr


def test_current_tree_passes():
    r = subprocess.run(["bash", str(SCRIPT)], cwd=REPO_ROOT, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
