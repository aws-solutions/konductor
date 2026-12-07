# SPDX-License-Identifier: Apache-2.0
"""Tests for the small schema validator of konductor_bench."""
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))

from konductor_bench.schema import load_schema, validate  # noqa: E402

SCHEMA_FILE = os.path.join(HERE, "..", "..", "..", "docs", "verdict-schema.json")
SUMMARY = {
    "suite": "lite", "armIds": [], "startedAt": "a", "finishedAt": "b", "comparable": False, "counts": {}, "results": [],
}


class SchemaTest(unittest.TestCase):
    def setUp(self):
        self.schema = load_schema(SCHEMA_FILE)

    def test_valid_summary_has_no_errors(self):
        self.assertEqual(validate(self.schema, SUMMARY), [])

    def test_missing_required_key_is_named(self):
        bad = {k: v for k, v in SUMMARY.items() if k != "suite"}
        self.assertTrue(validate(self.schema, bad))

    def test_wrong_type_is_reported_by_path(self):
        errs = validate(self.schema["$defs"]["runSummary"], dict(SUMMARY, armIds="x"))
        self.assertTrue(any("$.armIds" in e for e in errs))

    def test_bool_is_not_an_integer(self):
        errs = validate({"type": "integer"}, True)
        self.assertTrue(errs)

    def test_integer_is_a_number_and_null_is_allowed_by_union(self):
        self.assertEqual(validate({"type": ["number", "null"]}, 3), [])
        self.assertEqual(validate({"type": ["number", "null"]}, None), [])

    def test_enum_and_items(self):
        self.assertTrue(validate({"enum": ["a"]}, "b"))
        self.assertTrue(validate({"type": "array", "items": {"type": "string"}}, ["a", 1]))

    def test_one_of_needs_exactly_one(self):
        schema = {"oneOf": [{"type": "string"}, {"type": "number"}]}
        self.assertEqual(validate(schema, "x"), [])
        self.assertTrue(validate(schema, None))


if __name__ == "__main__":
    unittest.main()
