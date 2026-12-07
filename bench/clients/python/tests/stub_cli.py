# SPDX-License-Identifier: Apache-2.0
"""A stand-in for `node bench/bench.js`. The tests run it with the Python interpreter as the "node".

STUB_SPEC names a JSON file {"stdout": str, "stderr": str, "exit": int}. The stub appends its own argv
to the file named by STUB_ARGV_LOG, prints the spec, and exits with the given code.
"""
import json
import os
import sys

with open(os.environ["STUB_ARGV_LOG"], "a", encoding="utf-8") as log:
    log.write(json.dumps(sys.argv[1:]) + "\n")
with open(os.environ["STUB_SPEC"], encoding="utf-8") as f:
    spec = json.load(f)
sys.stdout.write(spec.get("stdout", ""))
sys.stderr.write(spec.get("stderr", ""))
sys.exit(spec.get("exit", 0))
