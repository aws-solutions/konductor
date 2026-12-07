// SPDX-License-Identifier: Apache-2.0
import * as fs from "fs";
import * as path from "path";

const HERE = path.resolve(__dirname, "..");
const BENCH = path.resolve(HERE, "..", "..", "..");
/** Bench files the fingerprint needs and nothing else: the script, the shared sim modules, the arm plant. */
const FROM_BENCH = [
  "physical/ci/arm_pose_fingerprint.py",
  "physical/sim/__init__.py",
  "physical/sim/faults.py",
  "physical/sim/meta.py",
  "plants/conveyor-sim/meta.json", // sim/meta.py reads it at import time
  "plants/arm-sim/meta.json",
  "plants/arm-sim/plugin.json",
];
const MAIN_WHEELS = ["mujoco-3.13.0-", "numpy-2.5.5-", "cedarpy-4.12.2-"];

/**
 * Builds the folder the S3 asset zips: the bench files above, plants/arm-sim/sim/*.py, instance-run.sh, logship.py and
 * the vendored wheels. Returns its path. With `requireWheels` it throws when a pinned wheel is missing
 * (run `bash fetch-wheels.sh` first); tests pass false so they need no 45 MB download.
 */
export function buildPayload(requireWheels: boolean, out = path.join(HERE, "build", "payload")): string {
  fs.rmSync(out, { recursive: true, force: true });
  for (const rel of FROM_BENCH) copy(path.join(BENCH, rel), path.join(out, "bench", rel));
  const simDir = path.join(BENCH, "plants", "arm-sim", "sim");
  for (const f of fs.readdirSync(simDir).filter((n) => n.endsWith(".py"))) {
    copy(path.join(simDir, f), path.join(out, "bench", "plants", "arm-sim", "sim", f));
  }
  for (const f of ["instance-run.sh", "logship.py"]) copy(path.join(HERE, "payload", f), path.join(out, f));
  const wheelsDir = path.join(HERE, "wheels");
  const wheels = fs.existsSync(wheelsDir) ? fs.readdirSync(wheelsDir).filter((n) => n.endsWith(".whl")) : [];
  for (const prefix of MAIN_WHEELS) {
    if (requireWheels && !wheels.some((w) => w.startsWith(prefix))) {
      throw new Error(`wheel ${prefix}* missing in ${wheelsDir}: run 'bash fetch-wheels.sh' first`);
    }
  }
  for (const w of wheels) copy(path.join(wheelsDir, w), path.join(out, "wheels", w));
  return out;
}

function copy(from: string, to: string): void {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}
