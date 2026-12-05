# SPDX-License-Identifier: Apache-2.0
"""Compute the four policy-validation category scores and the overall posture score.

Usage:
  python3 score.py --kinds
  python3 score.py < counts.json
  python3 score.py --counts '{"iam": {"wildcard_action": 1}, "audit": {"cloudtrail_not_enabled": 1}}'

--kinds lists every kind with the SKILL.md bullet it stands for and its points.

The input maps a category (iam, encryption, audit, compliance) to the number of findings of each
kind. A kind marked "per" deducts once per finding. A flat kind deducts once, however large its
count. Omitted categories and kinds count as 0. Prints one JSON object with each category score,
the deductions behind it, the overall score (the weighted sum, rounded half up to a whole number),
its formula and its status. A bad input exits 64 and names what is wrong on stderr.

The points are the STEP 4 rubric in SKILL.md and the status bands are the report layout's legend in SKILL.md.
tests/test_policy_validation_score.py fails when SKILL.md and this file disagree.
"""
import argparse
import json
import sys

# category -> [(kind, SKILL.md bullet label, points, per_finding)], in the order SKILL.md lists them.
RUBRIC = {
    "iam": [
        ("wildcard_action", "Wildcard actions without justification", 30, True),
        ("wildcard_resource", "Wildcard resources without justification", 30, True),
        ("missing_conditions", "Missing IAM conditions", 10, True),
        ("overpermissive_managed_policy", "Over-permissive managed policies", 15, False),
        ("missing_permission_boundary", "Missing permission boundaries", 20, False),
        ("cross_account_unrestricted", "Cross-account access without restrictions", 25, False),
        ("no_trust_policy", "No trust policy defined", 10, True),
    ],
    "encryption": [
        ("unencrypted_data_store", "Unencrypted data store", 40, True),
        ("aws_managed_keys", "AWS-managed keys", 15, True),
        ("no_tls_enforcement", "No TLS enforcement", 30, False),
        ("no_vpc_endpoints", "No VPC endpoints", 10, False),
        ("kms_rotation_disabled", "KMS key rotation disabled", 10, True),
        ("weak_algorithm", "Weak encryption algorithm", 20, False),
    ],
    "audit": [
        ("cloudtrail_not_enabled", "CloudTrail not enabled", 50, False),
        ("cloudtrail_not_multi_region", "CloudTrail not multi-region", 20, False),
        ("log_validation_disabled", "CloudTrail log file validation disabled", 15, False),
        ("cloudtrail_logs_not_encrypted", "CloudTrail logs not encrypted", 15, False),
        ("missing_service_logs", "Missing service-specific logs", 10, True),
        ("short_log_retention", "Insufficient log retention", 10, True),
        ("no_security_alarms", "No CloudWatch alarms for security events", 15, False),
        ("logs_not_in_secure_bucket", "Logs not stored in secure bucket", 10, False),
    ],
    "compliance": [
        ("critical_gap", "CRITICAL compliance gap", 15, True),
        ("important_gap", "IMPORTANT compliance gap", 10, True),
        ("suggestion_gap", "SUGGESTION compliance gap", 5, True),
        # The SUGGESTION bullet's "or -2 for minor missing documentation". Count a gap under this
        # kind or under suggestion_gap, never both.
        ("minor_documentation_gap", "SUGGESTION compliance gap, minor missing documentation", 2, True),
    ],
}
# Integer percents: the weighted sum is exact in integers, where 0.30 and 0.25 as floats are not.
WEIGHT_PCT = {"iam": 30, "encryption": 25, "audit": 25, "compliance": 20}
# The Status Legend in the report layout in SKILL.md: Pass at 80 and up, Warning from 60, Fail below.
PASS_MIN, WARNING_MIN = 80, 60
# SKILL.md Interpretation: (lowest score, label), best first.
TIERS = [
    (90, "Hardened Production"),
    (80, "Standard Production"),
    (70, "MVP Production"),
    (60, "Warning"),
    (0, "Fail"),
]


def _count(category: str, kind: str, value) -> int:
    if not isinstance(value, int) or isinstance(value, bool) or value < 0:
        raise ValueError(f"{category}.{kind} must be a whole number of 0 or more, got {value!r}")
    return value


def category_score(category: str, counts: dict) -> tuple:
    """Return (score, deductions) for one category. Raises ValueError on an unknown kind or bad count."""
    if not isinstance(counts, dict):
        raise ValueError(f"{category} must be a JSON object of counts, got {counts!r}")
    known = {kind for kind, _, _, _ in RUBRIC[category]}
    unknown = sorted(set(counts) - known)
    if unknown:
        raise ValueError(f"unknown {category} kind(s): {', '.join(unknown)}; known: {', '.join(sorted(known))}")
    deductions = []
    for kind, _, points, per in RUBRIC[category]:
        count = _count(category, kind, counts.get(kind, 0))
        if count:
            deductions.append({"kind": kind, "count": count, "points": points * (count if per else 1)})
    total = sum(d["points"] for d in deductions)
    return max(0, 100 - total), deductions


def overall_score(scores: dict) -> int:
    """The weighted sum of the category scores, rounded half up, in integer arithmetic."""
    return (sum(WEIGHT_PCT[c] * scores[c] for c in RUBRIC) + 50) // 100


def status(score: int) -> str:
    return "Pass" if score >= PASS_MIN else "Warning" if score >= WARNING_MIN else "Fail"


def tier(score: int) -> str:
    return next(label for floor, label in TIERS if score >= floor)


def compute(counts: dict) -> dict:
    unknown = sorted(set(counts) - set(RUBRIC))
    if unknown:
        raise ValueError(f"unknown category: {', '.join(unknown)}; known: {', '.join(RUBRIC)}")
    scores, deductions = {}, {}
    for category in RUBRIC:
        scores[category], deductions[category] = category_score(category, counts.get(category, {}))
    overall = overall_score(scores)
    formula = " + ".join(f"{WEIGHT_PCT[c] / 100:.2f}x{scores[c]}" for c in RUBRIC) + f" = {overall}"
    return {
        "scores": scores,
        "status": {c: status(s) for c, s in scores.items()},
        "deductions": deductions,
        "overall": overall,
        "overall_status": status(overall),
        "tier": tier(overall),
        "formula": formula,
    }


def kinds() -> list:
    """One entry per kind: category, kind, SKILL.md label, points, and whether it is per finding."""
    return [
        {"category": c, "kind": k, "label": label, "points": p, "per_finding": per}
        for c, rows in RUBRIC.items()
        for k, label, p, per in rows
    ]


class _Parser(argparse.ArgumentParser):
    def error(self, message):  # a usage error is EX_USAGE (64), as the other scripts exit
        print(f"error: {message}", file=sys.stderr)
        raise SystemExit(64)


def main(argv=None) -> int:
    parser = _Parser(description=__doc__.split("\n", 1)[0])
    parser.add_argument("--counts", help="the counts as a JSON object; stdin is read when omitted")
    parser.add_argument("--kinds", action="store_true", help="list the kinds, their SKILL.md labels and points")
    args = parser.parse_args(argv)
    if args.kinds:
        print(json.dumps(kinds()))
        return 0
    try:
        counts = json.loads(args.counts) if args.counts is not None else json.load(sys.stdin)
        if not isinstance(counts, dict):
            raise ValueError("the counts must be a JSON object")
        out = compute(counts)
    except ValueError as error:  # json.JSONDecodeError is a ValueError
        print(f"error: {error}", file=sys.stderr)
        return 64
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
