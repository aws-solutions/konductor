# SPDX-License-Identifier: Apache-2.0
"""Log helper that runs on the instance with the system python3 (3.9, stdlib only) and the preinstalled AWS CLI.

    logship.py chunks FP.json      print the fingerprint as `FPJSON i/n <base64 of gzip>` lines, 100000 characters each
    logship.py ship LOG GROUP STREAM   send every line of LOG to CloudWatch Logs, then exit

A CloudWatch event holds at most 256 KB, so the fingerprint is gzipped and cut into chunks; compare_logs.py joins them.
"""
import base64
import gzip
import json
import subprocess
import sys
import time

CHUNK = 100_000
BATCH = 400  # events per put-log-events call, well under the 1 MB and 10000-event limits


def chunks(path):
    with open(path, "rb") as f:
        blob = base64.b64encode(gzip.compress(f.read(), 9)).decode()
    parts = [blob[i:i + CHUNK] for i in range(0, len(blob), CHUNK)] or [""]
    return [f"FPJSON {i + 1}/{len(parts)} {p}" for i, p in enumerate(parts)]


def aws(*args):
    return subprocess.run(["aws", "logs", *args], capture_output=True, text=True)


def ship(log, group, stream):
    with open(log, encoding="utf-8", errors="replace") as f:
        lines = [ln.rstrip("\n") for ln in f if ln.strip()]
    made = aws("create-log-stream", "--log-group-name", group, "--log-stream-name", stream)
    if made.returncode and "ResourceAlreadyExists" not in made.stderr:
        sys.exit(f"create-log-stream failed: {made.stderr}")
    now = int(time.time() * 1000)
    for i in range(0, len(lines), BATCH):
        events = [{"timestamp": now + i + j, "message": ln[:250_000]} for j, ln in enumerate(lines[i:i + BATCH])]
        with open("/tmp/events.json", "w") as f:
            json.dump(events, f)
        put = aws("put-log-events", "--log-group-name", group, "--log-stream-name", stream, "--log-events", "file:///tmp/events.json")
        if put.returncode:
            sys.exit(f"put-log-events failed: {put.stderr}")


if __name__ == "__main__":
    if sys.argv[1:2] == ["chunks"] and len(sys.argv) == 3:
        print("\n".join(chunks(sys.argv[2])))
    elif sys.argv[1:2] == ["ship"] and len(sys.argv) == 5:
        ship(*sys.argv[2:5])
    else:
        sys.exit(__doc__)
