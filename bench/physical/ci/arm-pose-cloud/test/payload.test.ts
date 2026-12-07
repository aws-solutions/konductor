// SPDX-License-Identifier: Apache-2.0
// Free test: the payload the stack uploads must be enough to run the fingerprint, as the instance does.
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { checkPayload } from "../lib/check";

const PY = path.join(process.env.PLANT_VENV || path.join(os.homedir(), ".cache", "konductor-arm", "venv"), "bin", "python");
const maybe = fs.existsSync(PY) ? test : test.skip;

maybe("fingerprint run from the uploaded payload matches the local baseline", () => {
  expect(checkPayload(PY)).toBe("");
}, 120000);
