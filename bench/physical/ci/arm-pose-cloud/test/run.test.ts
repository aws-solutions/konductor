// SPDX-License-Identifier: Apache-2.0
// Runs run.sh against stub `aws` and `cdk` programs on PATH: no real AWS call is made.
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const ROOT = path.resolve(__dirname, "..");
const VENV = path.join(os.homedir(), ".cache", "konductor-arm", "venv");
const haveVenv = fs.existsSync(path.join(VENV, "bin", "python"));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "mate-runsh-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const AWS_STUB = `#!/bin/bash
echo "aws $*" >> "$STUB_DIR/calls"
args="$*"
case "$args" in
  *"sts get-caller-identity"*) [ -n "\${STUB_NOCRED:-}" ] && { echo "Unable to locate credentials" >&2; exit 255; }; echo "\${STUB_ACCOUNT:-145494715079}" ;;
  *"describe-stacks --stack-name CDKToolkit"*) [ -n "\${STUB_NOBOOT:-}" ] && exit 255; echo ok ;;
  *"describe-stacks --stack-name ArmPoseCloud"*)
    [ -f "$STUB_DIR/up" ] || exit 255
    case "$args" in *LogGroupName*) echo grp ;; *InstanceId*) echo i-1 ;; esac ;;
  *"ssm get-parameter"*) [ -n "\${STUB_BOOTVER:-}" ] && echo "$STUB_BOOTVER" || exit 255 ;;
  *describe-prefix-lists*) echo pl-123 ;;
  *filter-log-events*) echo 1 ;;
  *describe-instances*) echo terminated ;;
  *get-log-events*) case "$args" in *--next-token*) echo '{"events":[],"nextForwardToken":"t1"}' ;; *) python3 -c "
import json,sys;print(json.dumps({'events':[{'message':l.rstrip()} for l in open('$STUB_DIR/cloud.log')],'nextForwardToken':'t1'}))" ;; esac ;;
esac
`;
const CDK_STUB = `#!/bin/bash
echo "cdk $*" >> "$STUB_DIR/calls"
case "$1" in
  deploy) touch "$STUB_DIR/up"; [ -n "\${STUB_DEPLOY_FAIL:-}" ] && exit 1; exit 0 ;;
  destroy) rm -f "$STUB_DIR/up" ;;
  bootstrap) ;;
esac
`;


function fingerprint(pose: number) {
  return { format: 1, host: { python: "3.12.15", wheels: { mujoco: "3.13.0" }, machine: "x86_64", cpu: "x", system: "s" },
    cases: { "free-moves": { poses: [[0, [pose]]], final: { t_ms: 0 }, sha256: `h${pose}` } } };
}

function run(name: string, env: Record<string, string>, input = "") {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
  fs.writeFileSync(path.join(dir, "bin", "aws"), AWS_STUB, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "bin", "cdk"), CDK_STUB, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "baseline.json"), JSON.stringify(fingerprint(1)));
  const cloud = (env.STUB_CLOUD_POSE ?? "1");
  fs.writeFileSync(path.join(dir, "fp.json"), JSON.stringify(fingerprint(Number(cloud))));
  const chunks = spawnSync("python3", [path.join(ROOT, "payload", "logship.py"), "chunks", path.join(dir, "fp.json")]).stdout.toString();
  fs.writeFileSync(path.join(dir, "cloud.log"), `t LSCPU_BEGIN\nVendor ID: AuthenticAMD\nModel name: AMD EPYC 7R13\nt LSCPU_END\nt FINGERPRINT_BEGIN\n${chunks}t FINGERPRINT_END\n`);
  const r = spawnSync("bash", [path.join(ROOT, "run.sh"), "--region", "us-east-2"], {
    input,
    env: { PATH: `${path.join(dir, "bin")}:${process.env.PATH}`, HOME: os.homedir(), STUB_DIR: dir, PLANT_VENV: VENV, CDK_CMD: "cdk",
      ARM_POSE_SKIP_PREP: "1", ARM_POSE_BASELINE_FILE: path.join(dir, "baseline.json"), ARM_POSE_OUT_ROOT: path.join(dir, "out"),
      ARM_POSE_WAIT_SECS: "5", ARM_POSE_POLL_SECS: "1", ...env },
    encoding: "utf-8",
  });
  const calls = fs.existsSync(path.join(dir, "calls")) ? fs.readFileSync(path.join(dir, "calls"), "utf-8") : "";
  return { r, calls, dir };
}

test("wrong account stops before any cdk call", () => {
  const { r, calls } = run("wrong", { STUB_ACCOUNT: "111111111111" });
  expect(r.status).toBe(1);
  expect(r.stderr).toContain("only in 145494715079");
  expect(calls).not.toContain("cdk ");
});

test("no credentials prints the owner's message and stops", () => {
  const { r, calls } = run("nocred", { STUB_NOCRED: "1" });
  expect(r.status).toBe(1);
  expect(r.stderr).toContain("No AWS credentials. Run aws login (or your usual credential command) for account 145494715079, then rerun.");
  expect(calls).not.toContain("cdk ");
});

test("missing bootstrap asks first and a no stops without deploying", () => {
  const { r, calls } = run("noboot", { STUB_NOBOOT: "1" }, "n\n");
  expect(r.status).toBe(1);
  expect(r.stdout + r.stderr).toContain("[y/N]");
  expect(calls).not.toContain("cdk deploy");
});

(haveVenv ? test : test.skip)("happy path: deploy, MATCH, destroy, stack gone", () => {
  const { r, calls, dir } = run("ok", {});
  expect(r.stdout).toContain("MATCH");
  expect(r.stdout).toContain("stack ArmPoseCloud is gone");
  expect(r.status).toBe(0);
  expect(calls).toMatch(/cdk deploy ArmPoseCloud --require-approval never/);
  expect(calls).toMatch(/cdk destroy ArmPoseCloud --force/);
  expect(calls).not.toContain("--profile");
  expect(fs.existsSync(path.join(dir, "up"))).toBe(false);
  const outs = fs.readdirSync(path.join(dir, "out"));
  expect(fs.readdirSync(path.join(dir, "out", outs[0])).sort()).toEqual(["baseline.json", "cloud-fingerprint.json", "cloud.log"]);
});

(haveVenv ? test : test.skip)("different poses print DIFF with the first differing case and still destroy", () => {
  const { r, calls } = run("diff", { STUB_CLOUD_POSE: "2" });
  expect(r.stdout).toMatch(/DIFF: case free-moves: DIFFERS/);
  expect(r.status).toBe(1);
  expect(calls).toMatch(/cdk destroy/);
});

test("an old bootstrap prints the notice with the exact command once and a no does not bootstrap", () => {
  const { r, calls } = run("oldboot", { STUB_BOOTVER: "20" }, "n\n");
  const out = r.stdout + r.stderr;
  expect(out.split("cdk bootstrap aws://145494715079/us-east-2").length - 1).toBe(1);
  expect(out).toContain("[y/N]");
  expect(calls).not.toContain("cdk bootstrap");
  expect(calls).toContain("cdk deploy");
});

test("a current bootstrap prints no notice", () => {
  const { r } = run("newboot", { STUB_BOOTVER: "30" }, "n\n");
  expect(r.stdout + r.stderr).not.toContain("older than 21");
});

test("--keep style failure: a failed deploy still destroys", () => {
  const { r, calls } = run("deployfail", { STUB_DEPLOY_FAIL: "1" });
  expect(r.status).not.toBe(0);
  expect(calls).toMatch(/cdk destroy ArmPoseCloud --force/);
  expect(r.stdout).toContain("stack ArmPoseCloud is gone");
});
