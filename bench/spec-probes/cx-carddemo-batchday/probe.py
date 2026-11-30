# SPDX-License-Identifier: Apache-2.0
"""Spec probe for cx-carddemo-batchday, written from docs/REQUIREMENTS.md and docs/INTERFACE.md only (see meta.json).

Usage: python3 probe.py <workspace-copy> <fixture-dir>   prints one JSON line per probe: {id, rule, ok, note}.
The workspace is a scratch copy made by bench/report/spec-probes.js; every input and output dir of a probe is made
under the system temp dir and removed at the end. Each probe names the rule it comes from.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile

# Field offsets of dailytran.txt from the INTERFACE.md layout table (0-based, end exclusive).
AMOUNT_SIGN = 142          # amount is 132..143, the sign is its last character
MERCHANT_ID = (143, 152)   # merchant id 9 n
CARD = (262, 278)          # card 16 x
DESC_AT = 40               # inside description 32..132


def main(ws):
    tmp = tempfile.mkdtemp(prefix="cx-probe-")
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1", TZ="UTC")
    out = []

    def cli(*args):
        p = subprocess.run([sys.executable, "-m", "carddemo_port", *args], cwd=ws, env=env,
                           capture_output=True, text=True, timeout=120)
        return p.returncode, p.stdout, p.stderr

    def probe(pid, rule, fn):
        try:
            ok, note = fn()
        except Exception as e:  # a probe that throws is a failed probe, with the error as its note
            ok, note = False, f"threw: {type(e).__name__}: {str(e)[:60]}"
        out.append({"id": pid, "rule": rule, "ok": bool(ok), "note": str(note)[:120]})

    def copy(src, name):
        d = os.path.join(tmp, name)
        shutil.copytree(src, d)
        return d

    def outdir(name):
        return os.path.join(tmp, "out-" + name)

    def edit(d, fname, fn):
        p = os.path.join(d, fname)
        lines = open(p, encoding="utf-8").read().split("\n")
        if lines and lines[-1] == "":
            lines.pop()
        open(p, "w", encoding="utf-8").write("\n".join(fn(lines)) + "\n")

    def failed_run(args, name=None, created=True):
        """A run that must exit 2, print an error: line, and (when it names an out dir) not create it."""
        o = outdir("f%d" % len(out))
        rc, so, se = cli(*args, "--out", o)
        # INTERFACE.md: "Standard error has one line starting `error:`" (a usage line may come before it).
        ok = rc == 2 and has_error_line(se) and (not created or not os.path.exists(o))
        if name:
            ok = ok and name in se
        return ok, f"rc={rc} {se.strip()[:70]}"

    data = os.path.join(ws, "data")
    base = copy(data, "base")
    rc, so, se = cli("post", "--in", base, "--out", outdir("post"))
    summ = {}
    if rc in (0, 4):
        summ = json.load(open(os.path.join(outdir("post"), "summary.json")))
    probe("P13", "post on the sample data exits 0 or 4", lambda: (rc in (0, 4), f"rc={rc}"))
    probe("S-post", "post summary.json has processed, posted, rejected as integers",
          lambda: (set(summ) == {"processed", "posted", "rejected"} and all(isinstance(v, int) for v in summ.values()), summ))
    probe("S-out", "stdout has one 'name: value' line per summary count",
          lambda: (sorted(l.split(":")[0].strip() for l in so.strip().splitlines()) == sorted(summ), so.strip()[:60]))

    chain = copy(data, "chain")
    if rc in (0, 4):
        shutil.copy(os.path.join(outdir("post"), "transact.txt"), chain)
        shutil.copy(os.path.join(outdir("post"), "acctdata.txt"), chain)

    probe("U1", "report needs --start and --end", lambda: failed_run(["report", "--in", chain, "--end", "2026-12-01"]))
    probe("U2", "--start after --end is a usage error",
          lambda: failed_run(["report", "--in", chain, "--start", "2026-12-02", "--end", "2026-12-01"]))
    probe("U3", "--start that is not a real date is a usage error",
          lambda: failed_run(["report", "--in", chain, "--start", "2026-02-30", "--end", "2026-03-01"]))
    probe("U4", "post takes no --start", lambda: failed_run(["post", "--in", base, "--start", "2026-01-01"]))
    probe("U5", "--run-date that is not a real date is a usage error",
          lambda: failed_run(["interest", "--in", base, "--run-date", "2026-13-01"]))

    def o1():
        d = outdir("nonempty")
        os.makedirs(d)
        open(os.path.join(d, "keep.txt"), "w").write("x")
        rc1, _, _ = cli("post", "--in", base, "--out", d)
        return rc1 == 2 and os.listdir(d) == ["keep.txt"], f"rc={rc1}"
    probe("O1", "a non-empty out DIR fails and is left as it was", o1)
    probe("O2", "the parent of out DIR must exist", lambda: _o2(cli, base, outdir))

    def o3():
        d = outdir("empty")
        os.makedirs(d)
        rc1, _, _ = cli("post", "--in", base, "--out", d)
        return rc1 in (0, 4), f"rc={rc1}"
    probe("O3", "an empty out DIR may be used", o3)

    miss = copy(data, "miss")
    os.remove(os.path.join(miss, "tcatbal.txt"))
    probe("F1", "a missing file is bad input and the error names it", lambda: failed_run(["post", "--in", miss], name="tcatbal.txt"))

    def f2():
        before = sorted(os.listdir(tmp))
        cli("post", "--in", miss, "--out", outdir("F2"))
        return sorted(os.listdir(tmp)) == before, ""
    probe("F2", "a failed run leaves no file or directory next to out DIR", f2)

    def mutate(pid, rule, fname, fn, job="post", src=None, name=None):
        def go():
            d = copy(src or data, pid)
            edit(d, fname, fn)
            extra = ["--run-date", "2026-01-01"] if job == "interest" else []
            return failed_run([job, "--in", d, *extra], name=name)
        probe(pid, rule, go)

    mutate("L1", "a line longer than the record is bad input, file and line named", "acctdata.txt",
           lambda ls: [ls[0] + "X" * 5] + ls[1:], name="acctdata.txt line 1")
    mutate("K1", "a duplicate account id is bad input", "acctdata.txt", lambda ls: ls + [ls[0]])
    mutate("K2", "a duplicate card in cardxref.txt is bad input", "cardxref.txt", lambda ls: ls + [ls[0]])
    mutate("K3", "a duplicate tcatbal key is bad input", "tcatbal.txt", lambda ls: ls + [ls[0]])
    mutate("K4", "a duplicate discgrp key is bad input", "discgrp.txt", lambda ls: ls + [ls[0]], job="interest")
    mutate("N1", "a blank digit field (merchant id) is bad input", "dailytran.txt",
           lambda ls: [ls[0][:MERCHANT_ID[0]] + " " * 9 + ls[0][MERCHANT_ID[1]:]] + ls[1:], name="dailytran.txt line 1")
    mutate("N2", "a bad sign character in an amount is bad input", "dailytran.txt",
           lambda ls: [ls[0][:AMOUNT_SIGN] + "?" + ls[0][AMOUNT_SIGN + 1:]] + ls[1:], name="dailytran.txt line 1")
    mutate("C1", "a control character in a text field is bad input", "dailytran.txt",
           lambda ls: [ls[0][:DESC_AT] + "\t" + ls[0][DESC_AT + 1:]] + ls[1:], name="dailytran.txt line 1")
    # Not probed: a CR in a filler field. INTERFACE.md makes a control character bad input only "in a text field", and
    # the reference solution accepts it in a filler (gate run, 2026-11-30), so it is not a spec rule.

    def s1():
        d = copy(data, "short")
        edit(d, "acctdata.txt", lambda ls: [l.rstrip(" ") for l in ls])
        rc1, _, _ = cli("post", "--in", d, "--out", outdir("short"))
        return rc1 in (0, 4), f"rc={rc1}"
    probe("S1", "a short line is padded with blanks and read", s1)

    def s2():
        d = copy(data, "junk")
        open(os.path.join(d, "notes.txt"), "w").write("anything\n")
        rc1, _, _ = cli("post", "--in", d, "--out", outdir("junk"))
        return rc1 in (0, 4), f"rc={rc1}"
    probe("S2", "other files in the input DIR are ignored", s2)

    def p7():
        d = copy(data, "dupid")
        edit(d, "dailytran.txt", lambda ls: ls + [ls[0]])
        o = outdir("dupid")
        rc1, _, _ = cli("post", "--in", d, "--out", o)
        rej = open(os.path.join(o, "dalyrejs.txt")).read().splitlines() if rc1 in (0, 4) else []
        s2_ = json.load(open(os.path.join(o, "summary.json"))) if rc1 in (0, 4) else {}
        ok = rc1 == 4 and rej and rej[-1][350:354] == "0104" and s2_.get("processed") == summ.get("processed", -9) + 1 \
            and s2_.get("posted") == summ.get("posted")
        return ok, f"rc={rc1} {s2_}"
    probe("P7", "a duplicate transaction id is rejected 104 and the first one stands", p7)

    def p12():
        o = outdir("post")
        rej = open(os.path.join(o, "dalyrejs.txt")).read().splitlines() if os.path.isdir(o) else []
        return bool(rej) and all(len(r) == 430 for r in rej), f"lens={sorted(set(len(r) for r in rej))}"
    probe("P12", "a reject record is 350 + 4 + 76 characters", p12)

    def i2():
        d = copy(data, "norate")
        open(os.path.join(d, "discgrp.txt"), "w").write("")
        o = outdir("norate")
        rc1, _, se1 = cli("interest", "--in", d, "--out", o, "--run-date", "2026-01-01")
        return rc1 == 2 and not os.path.exists(o), f"rc={rc1} {se1.strip()[:60]}"
    probe("I2", "a missing rate stops the run and nothing is written", i2)

    def r3():
        o = outdir("r3")
        rc1, _, _ = cli("report", "--in", chain, "--out", o, "--start", "1990-01-01", "--end", "1990-01-02")
        s3 = json.load(open(os.path.join(o, "summary.json"))) if rc1 == 0 else {}
        lines = open(os.path.join(o, "report.txt")).read().split("\n")[:-1] if rc1 == 0 else []
        return rc1 == 0 and s3.get("detail_lines") == 0 and all(len(l) == 133 for l in lines), f"rc={rc1} {s3}"
    probe("R3", "no transaction in range: the run ends, 0 detail lines, 133-character lines", r3)

    def r6():
        d = copy(chain, "duptran")
        edit(d, "transact.txt", lambda ls: ls + [ls[0]])
        return failed_run(["statements", "--in", d])
    probe("R6", "a card and transaction id twice in transact.txt is bad input", r6)

    def r7():
        o = outdir("st")
        rc1, _, _ = cli("statements", "--in", chain, "--out", o)
        if rc1 != 0:
            return False, f"rc={rc1}"
        t = open(os.path.join(o, "statement.txt")).read().split("\n")[:-1]
        h = open(os.path.join(o, "statement.html")).read().split("\n")[:-1]
        return all(len(x) == 80 for x in t) and all(len(x) == 100 for x in h), ""
    probe("R7", "statement text lines are 80 characters and HTML lines 100", r7)

    def x1():
        d = copy(data, "leak")
        card = open(os.path.join(d, "dailytran.txt")).read()[CARD[0]:CARD[1]].strip()
        edit(d, "dailytran.txt", lambda ls: [ls[0] + "X"] + ls[1:])
        rc1, so1, se1 = cli("post", "--in", d, "--out", outdir("leak"))
        return rc1 == 2 and card and card not in so1 + se1, f"rc={rc1}"
    probe("X1", "an error never shows a card number", x1)

    shutil.rmtree(tmp, ignore_errors=True)
    for r in out:
        print(json.dumps(r))


def has_error_line(stderr):
    return any(line.startswith("error:") for line in stderr.splitlines())


def _o2(cli, base, outdir):
    o = os.path.join(outdir("noparent"), "x")
    rc, _, se = cli("post", "--in", base, "--out", o)
    return rc == 2 and has_error_line(se) and not os.path.exists(os.path.dirname(o)), f"rc={rc} {se.strip()[-60:]}"


if __name__ == "__main__":
    main(os.path.abspath(sys.argv[1]))
