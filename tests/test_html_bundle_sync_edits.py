# SPDX-License-Identifier: Apache-2.0
"""Every edit in tools/build-user-guide/sync-html-content.py must match the
published HTML bundles, or make guide-html exits 1. The preview run applies
nothing and exits 0 only when each edit is applied or applies cleanly."""

import re
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SCRIPT = REPO / "tools" / "build-user-guide" / "sync-html-content.py"

sys.path.insert(0, str(REPO / "tools" / "user-guide-sync"))
sys.path.insert(0, str(REPO / "tools" / "build-user-guide"))
import htmlbundle  # noqa: E402
import html_workflow_edits  # noqa: E402


def test_sync_html_content_preview_matches_bundles():
    result = subprocess.run(
        [sys.executable, str(SCRIPT)],
        cwd=REPO,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr


def _catalog_skill_names(page):
    """Skill names the published skills catalog lists, one per row."""
    start = page.index('sec("sk-behaviour"')
    end = page.index('sec("sk-coverage"', start)
    return re.findall(r'\{"k":"([a-z0-9-]+)","v":"', page[start:end])


def test_skills_catalog_names_only_shipped_skills():
    shipped = {p.parent.name for p in (REPO / "skills").glob("*/SKILL.md")}
    for bundle in htmlbundle.bundles(REPO):
        listed = _catalog_skill_names(htmlbundle.load(bundle))
        assert len(listed) > 50, f"{bundle}: catalog rows not found; the pattern is probably wrong"
        missing = sorted(set(listed) - shipped)
        assert not missing, f"{bundle.relative_to(REPO)} catalogs skills that are not in skills/: {missing}"


def test_strip_pages_takes_out_only_what_lies_between_the_markers():
    begin, end = html_workflow_edits.PAGES_BEGIN, html_workflow_edits.PAGES_END
    assert html_workflow_edits.strip_pages("a" + begin + "pages" + end + "b") == "ab"
    assert html_workflow_edits.strip_pages("no markers") == "no markers"


def test_strip_pages_refuses_a_begin_marker_with_no_end_marker():
    try:
        html_workflow_edits.strip_pages("a" + html_workflow_edits.PAGES_BEGIN + "pages")
    except ValueError as error:
        assert "no end marker" in str(error)
    else:
        raise AssertionError("a bundle with half of the markers was accepted")


def test_each_bundle_holds_the_workflows_pages_once():
    for bundle in htmlbundle.bundles(REPO):
        page = htmlbundle.load(bundle)
        assert page.count(html_workflow_edits.PAGES_BEGIN) == 1, bundle
        assert page.count(html_workflow_edits.PAGES_END) == 1, bundle
        assert page.count('sec("wf-gates"') == 1, bundle


def test_each_bundle_holds_one_stage_row_in_the_glossary():
    for bundle in htmlbundle.bundles(REPO):
        page = htmlbundle.load(bundle)
        assert page.count('{ k: "Stage", v:') == 1, bundle
