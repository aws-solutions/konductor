# SPDX-License-Identifier: Apache-2.0
"""Reads the instance's CloudWatch log stream, rebuilds its fingerprint and compares it with this host's.

    compare_logs.py --group G --stream S --region R [--profile P] --baseline base.json --python venv/bin/python --out-dir DIR
    compare_logs.py --log cloud.log --baseline base.json --python venv/bin/python --out-dir DIR     (log already saved)

Writes DIR/cloud.log and DIR/cloud-fingerprint.json, prints the lscpu lines the instance logged, then runs
arm_pose_fingerprint.py --compare (with --python, a venv that has mujoco) and prints `MATCH` or `DIFF: <first differing
field>`. Exit 0 on MATCH, 1 on DIFF, 3 when the log holds no complete fingerprint.
"""
import argparse
import base64
import gzip
import json
import os
import subprocess
import sys

TOOL = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "arm_pose_fingerprint.py")


def fetch(group, stream, region, profile):
    """Every message of the stream, oldest first, read page by page until the token stops moving."""
    base = ["aws", "logs", "get-log-events", "--log-group-name", group, "--log-stream-name", stream, "--start-from-head", "--region", region, "--output", "json"]
    if profile:
        base += ["--profile", profile]
    lines, token = [], None
    while True:
        out = subprocess.run(base + (["--next-token", token] if token else []), capture_output=True, text=True, check=True)
        page = json.loads(out.stdout)
        lines += [e["message"] for e in page["events"]]
        if page.get("nextForwardToken") in (None, token):
            return lines
        token = page["nextForwardToken"]


def parse_fingerprint(lines):
    """The fingerprint dict joined from the `FPJSON i/n <chunk>` lines, or None when a chunk is missing."""
    parts = {}
    total = 0
    for ln in lines:
        if "FPJSON " not in ln:
            continue
        _, rest = ln.split("FPJSON ", 1)
        idx, chunk = rest.split(" ", 1)
        i, n = (int(x) for x in idx.split("/"))
        parts[i], total = chunk.strip(), n
    if not total or sorted(parts) != list(range(1, total + 1)):
        return None
    return json.loads(gzip.decompress(base64.b64decode("".join(parts[i] for i in sorted(parts)))))


def cpu_lines(lines):
    out, on = [], False
    for ln in lines:
        if "LSCPU_BEGIN" in ln:
            on = True
        elif "LSCPU_END" in ln:
            break
        elif on:
            out.append(ln.strip())
    return [x for x in out if not x.startswith("Flags")]


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--group"); p.add_argument("--stream"); p.add_argument("--region"); p.add_argument("--profile")
    p.add_argument("--log", help="a saved cloud.log instead of reading CloudWatch")
    p.add_argument("--baseline", required=True)
    p.add_argument("--python", default=sys.executable)
    p.add_argument("--out-dir", required=True)
    a = p.parse_args(argv)
    os.makedirs(a.out_dir, exist_ok=True)
    if a.log:
        with open(a.log, encoding="utf-8") as f:
            lines = f.read().splitlines()
    else:
        if not (a.group and a.stream and a.region):
            p.error("--group, --stream and --region are needed without --log")
        lines = fetch(a.group, a.stream, a.region, a.profile)
        with open(os.path.join(a.out_dir, "cloud.log"), "w", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")
    print("instance CPU:\n  " + "\n  ".join(cpu_lines(lines)))
    fp = parse_fingerprint(lines)
    if fp is None:
        print("NO FINGERPRINT in the log (see cloud.log; the run failed or is not finished)")
        return 3
    out = os.path.join(a.out_dir, "cloud-fingerprint.json")
    with open(out, "w") as f:
        json.dump(fp, f)
    cmp = subprocess.run([a.python, TOOL, "--compare", a.baseline, out], capture_output=True, text=True)
    print(cmp.stdout.rstrip())
    if cmp.returncode == 0:
        print("MATCH")
        return 0
    first = next((ln for ln in cmp.stdout.splitlines() if "DIFFERS" in ln or "only in one file" in ln), cmp.stderr.strip() or "see output above")
    print(f"DIFF: {first}")
    return 1


if __name__ == "__main__":
    sys.exit(main())
