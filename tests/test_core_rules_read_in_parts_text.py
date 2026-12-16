# SPDX-License-Identifier: Apache-2.0
"""Core rules read a large file by the lines needed, and still read a file whole before editing it."""

from pathlib import Path

CORE_RULES = Path(__file__).resolve().parent.parent / "context" / "k-core-rules.md"
WHOLE = "- Read the whole file before you edit it.\n"
PARTS = (
    "- Read a large file you do not edit by the lines you need; do not print whole data files "
    "(CSV, JSON, logs).\n"
)


def _practices():
    text = CORE_RULES.read_text(encoding="utf-8")
    start = text.index("## Engineering practices\n")
    end = text.find("\n## ", start + 1)
    return text[start:] if end == -1 else text[start:end]


def test_large_files_are_read_by_the_lines_needed():
    assert PARTS in _practices()


def test_a_file_you_edit_is_still_read_whole_first():
    practices = _practices()
    assert WHOLE in practices
    assert practices.index(WHOLE) < practices.index(PARTS)
