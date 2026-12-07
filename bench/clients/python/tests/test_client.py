# SPDX-License-Identifier: Apache-2.0
"""Tests for konductor_bench against a stub CLI (stdlib unittest, no Node needed)."""
import json
import os
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))

from konductor_bench import Bench, BenchError, InvalidOutput, RunStopped  # noqa: E402

SUMMARY = {
    "suite": "lite", "armIds": ["vanilla"], "startedAt": "2026-12-07T00:00:00Z",
    "finishedAt": "2026-12-07T00:01:00Z", "comparable": True, "counts": {"success": 1}, "results": [],
}


class ClientTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="mate-cli-test-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.bench_dir = os.path.join(self.tmp, "bench")
        os.makedirs(os.path.join(self.bench_dir, "docs"))
        shutil.copy(os.path.join(HERE, "stub_cli.py"), os.path.join(self.bench_dir, "bench.js"))
        shutil.copy(os.path.join(HERE, "..", "..", "..", "docs", "verdict-schema.json"),
                    os.path.join(self.bench_dir, "docs", "verdict-schema.json"))
        self.argv_log = os.path.join(self.tmp, "argv.log")
        self.spec = os.path.join(self.tmp, "spec.json")
        os.environ["STUB_ARGV_LOG"] = self.argv_log
        os.environ["STUB_SPEC"] = self.spec
        self.addCleanup(lambda: [os.environ.pop(k, None) for k in ("STUB_ARGV_LOG", "STUB_SPEC")])
        self.bench = Bench(bench_dir=self.bench_dir, node=sys.executable)

    def stub(self, stdout="", stderr="", code=0):
        with open(self.spec, "w", encoding="utf-8") as f:
            json.dump({"stdout": stdout, "stderr": stderr, "exit": code}, f)

    def last_argv(self):
        with open(self.argv_log, encoding="utf-8") as f:
            return json.loads(f.readlines()[-1])

    def test_run_builds_flags_and_returns_summary(self):
        self.stub(json.dumps(SUMMARY))
        got = self.bench.run(suite="lite", arms=["vanilla", "x"], replicates=2, resume=True, skipped=None)
        self.assertEqual(got["suite"], "lite")
        self.assertEqual(self.last_argv(), ["run", "--suite", "lite", "--arms", "vanilla,x", "--replicates", "2",
                                            "--resume", "--json"])

    def test_run_stopped_by_credit_guard_carries_summary(self):
        self.stub(json.dumps(SUMMARY), "credit guard", 3)
        with self.assertRaises(RunStopped) as cm:
            self.bench.run(suite="lite")
        self.assertEqual(cm.exception.exit_code, 3)
        self.assertIn("credit guard", cm.exception.meaning)
        self.assertEqual(cm.exception.summary["suite"], "lite")

    def test_usage_error_raises_with_stderr(self):
        self.stub("", "bench: unknown flag --nope", 2)
        with self.assertRaises(BenchError) as cm:
            self.bench.run(suite="lite")
        self.assertEqual(cm.exception.exit_code, 2)
        self.assertIn("unknown flag", cm.exception.stderr)

    def test_unknown_exit_code_is_still_an_error(self):
        self.stub("", "boom", 1)
        with self.assertRaises(BenchError) as cm:
            self.bench.report(run="r")
        self.assertEqual(cm.exception.exit_code, 1)

    def test_output_that_breaks_the_schema_is_refused(self):
        self.stub(json.dumps({"suite": "lite"}))
        with self.assertRaises(InvalidOutput):
            self.bench.run(suite="lite")

    def test_output_that_is_not_json_is_refused(self):
        self.stub("wrote report.md\n")
        with self.assertRaises(InvalidOutput):
            self.bench.report(run="r")

    def test_report_verdict_flag(self):
        self.stub(json.dumps(SUMMARY))
        self.bench.report(run="r", verdict="platform", baseline="vanilla", out="o")
        self.assertEqual(self.last_argv(), ["report", "--run", "r", "--verdict", "platform", "--baseline", "vanilla",
                                            "--out", "o", "--json"])

    def test_plant_report_command_name(self):
        self.stub(json.dumps(SUMMARY))
        self.bench.plant_report(run="r", release="rel")
        self.assertEqual(self.last_argv()[0], "plant-report")

    def test_compare_regression_is_a_result_not_an_error(self):
        self.stub("1 regression\n", "", 1)
        got = self.bench.compare(base="a", head="b")
        self.assertEqual((got.exit_code, got.text), (1, "1 regression\n"))
        self.assertTrue(got.regressed)

    def test_compare_refusal_raises(self):
        self.stub("", "pins differ", 2)
        with self.assertRaises(BenchError):
            self.bench.compare(base="a", head="b")

    def test_judge_plan_always_adds_plan_and_returns_text(self):
        self.stub("judge plan for r\n")
        self.assertIn("judge plan", self.bench.judge_plan(run="r", judges="a,b,c"))
        self.assertEqual(self.last_argv(), ["judge", "--run", "r", "--judges", "a,b,c", "--plan"])

    def test_keep_prune_dry_run_returns_text(self):
        self.stub("plan\n")
        self.assertEqual(self.bench.keep_prune_plan(skill="s", run="r", provider="kiro"), "plan\n")
        self.assertEqual(self.last_argv()[:2], ["cap", "keep-prune"])
        self.assertIn("--dry-run", self.last_argv())


if __name__ == "__main__":
    unittest.main()
