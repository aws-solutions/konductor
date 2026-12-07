// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { buildPayload } from "./payload";

const FINGERPRINT = path.join("bench", "physical", "ci", "arm_pose_fingerprint.py");

/**
 * Builds the exact payload the stack uploads into a temp dir, runs the fingerprint from that dir alone with `python`
 * (the arm venv) and compares it with a baseline made from the repo. Returns "" when the poses match, else the reason.
 * A file the fingerprint reads but the payload lacks fails here, before anything is deployed.
 */
export function checkPayload(python: string): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "arm-payload-"));
  try {
    const payload = buildPayload(false, path.join(tmp, "payload"));
    const repoScript = path.resolve(__dirname, "..", "..", "arm_pose_fingerprint.py");
    const base = path.join(tmp, "baseline.json");
    const fromRepo = spawnSync(python, [repoScript, "--out", base], { encoding: "utf8" });
    if (fromRepo.status !== 0) return `baseline run failed: ${fromRepo.stderr.slice(-400)}`;
    const cloud = path.join(tmp, "payload.json");
    const fromPayload = spawnSync(python, [FINGERPRINT, "--out", cloud], { cwd: payload, encoding: "utf8" });
    if (fromPayload.status !== 0) return `fingerprint fails from the payload: ${fromPayload.stderr.slice(-400)}`;
    const cmp = spawnSync(python, [repoScript, "--compare", base, cloud], { encoding: "utf8" });
    return cmp.status === 0 ? "" : `payload poses differ from baseline: ${cmp.stdout.slice(-400)}`;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const why = checkPayload(process.argv[2]);
  if (why) {
    console.error(`PAYLOAD CHECK FAILED: ${why}`);
    process.exit(1);
  }
  console.log("payload check ok: fingerprint from the payload matches the baseline");
}
