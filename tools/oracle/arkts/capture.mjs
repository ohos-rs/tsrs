#!/usr/bin/env node
// Capture in-memory OH compiler inputs. Go's build overlay leaves the reference checkout untouched.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
    options: {
        "reference-source": { type: "string" },
        output: { type: "string", default: "target/arkts-compiler-fixtures" },
    },
});
if (!values["reference-source"]) throw new Error("--reference-source is required");
const cwd = path.resolve(values["reference-source"], "tsc");
const compiler = path.join(cwd, "internal/compiler");
const program = path.join(compiler, "program.go");
const instrumentation = path.join(compiler, "tsrs_oracle_capture.go");
const source = fs.readFileSync(program, "utf8");
const entry = "func NewProgram(opts ProgramOptions) *Program {";
if (!source.includes(entry) || fs.existsSync(instrumentation)) throw new Error("Unexpected reference compiler layout");
fs.mkdirSync(values.output, { recursive: true });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tsrs-arkts-"));
try {
    const overlay = path.join(dir, "overlay.json");
    const replacement = path.join(dir, "program.go");
    fs.writeFileSync(replacement, source.replace(entry, "$&\n captureArkTSOracleInput(opts)"));
    fs.writeFileSync(overlay, JSON.stringify({ Replace: {
        [program]: replacement,
        [instrumentation]: path.join(import.meta.dirname, "capture.go.txt"),
    } }));
    const result = spawnSync("go", [
        "test", "-overlay", overlay, "./internal/compiler", "-run", "^Test(OH|ArkTS|ArkUI|Ets|Throws|Annotation)",
        "-count=1", "-timeout=180s",
    ], {
        cwd, stdio: "inherit",
        env: { ...process.env, TSRS_ARKTS_CAPTURE: path.resolve(values.output), GOWORK: "off", GOTOOLCHAIN: process.env.GOTOOLCHAIN ?? "go1.26.0" },
    });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
} finally {
    fs.rmSync(dir, { recursive: true, force: true });
}
