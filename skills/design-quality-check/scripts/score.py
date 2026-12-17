# SPDX-License-Identifier: Apache-2.0
"""Turn a design-quality-check issue list into the 1-5 score and its gate.

Usage:
  python3 score.py --important N --suggestion M --missing-sections K
  echo '{"important": 2, "suggestion": 5, "missing_sections": 0}' | python3 score.py

IMPORTANT counts every IMPORTANT issue, `missing_section` issues included;
--missing-sections counts only those. A bad input exits 64 and names what is wrong on stderr.
Prints one JSON object:
  {"score": 3, "gate": "Advance with revision notes", "advance": true, ...}

The bands are the Rubric table in SKILL.md. tests/test_design_quality_check_score.py checks
the band edges, and fails when the gate names or the advance threshold in SKILL.md change.
"""
import argparse
import json
import sys

# (score, meaning, gate), best first. The gate text is the Gate column of SKILL.md.
GATES = {
    5: "Review-ready",
    4: "Review-ready with notes",
    3: "Advance with revision notes",
    2: "Significant revision needed",
    1: "Rewrite required",
}
ADVANCE_MIN = 3  # SKILL.md quality gate: score >= 3 advances to adversarial review.


def score(important: int, suggestion: int, missing_sections: int = 0) -> int:
    """Return the 1-5 score for the issue counts. Raises ValueError on an impossible count."""
    for name, value in (("important", important), ("suggestion", suggestion), ("missing_sections", missing_sections)):
        if not isinstance(value, int) or isinstance(value, bool) or value < 0:
            raise ValueError(f"{name} must be a whole number of 0 or more, got {value!r}")
    if missing_sections > important:
        raise ValueError("missing_sections counts IMPORTANT issues, so it cannot exceed important")
    if important >= 3:
        return 1 if missing_sections >= 1 else 2
    if important >= 1 or suggestion > 3:
        return 3
    return 4 if suggestion >= 1 else 5


def result(important: int, suggestion: int, missing_sections: int = 0) -> dict:
    value = score(important, suggestion, missing_sections)
    return {
        "score": value,
        "gate": GATES[value],
        "advance": value >= ADVANCE_MIN,
        "important": important,
        "suggestion": suggestion,
        "missing_sections": missing_sections,
    }


KEYS = ("important", "suggestion", "missing_sections")


class _Parser(argparse.ArgumentParser):
    def error(self, message):  # a usage error is EX_USAGE (64), as the other scripts exit
        print(f"error: {message}", file=sys.stderr)
        raise SystemExit(64)


def main(argv=None) -> int:
    parser = _Parser(description=__doc__.split("\n", 1)[0])
    parser.add_argument("--important", type=int)
    parser.add_argument("--suggestion", type=int)
    parser.add_argument("--missing-sections", type=int)
    args = parser.parse_args(argv)
    flags = {"important": args.important, "suggestion": args.suggestion, "missing_sections": args.missing_sections}
    try:
        if all(value is None for value in flags.values()):
            data = json.load(sys.stdin)
            if not isinstance(data, dict):
                raise ValueError("the counts must be a JSON object")
            unknown = sorted(set(data) - set(KEYS))
            if unknown:
                raise ValueError(f"unknown key(s): {', '.join(unknown)}; known: {', '.join(KEYS)}")
        else:
            data = {key: value for key, value in flags.items() if value is not None}
        out = result(data.get("important", 0), data.get("suggestion", 0), data.get("missing_sections", 0))
    except ValueError as error:  # json.JSONDecodeError is a ValueError
        print(f"error: {error}", file=sys.stderr)
        return 64
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
