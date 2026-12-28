#!/usr/bin/env node
// Compare dynamic ArkTS linter diagnostics against a local OpenHarmony testcase checkout.
import fs from "node:fs";
import path from "node:path";
import { compare, options } from "./service.mjs";

const args = options({
    source: { type: "string" },
    "ets-options": { type: "string", default: "testdata/arkts/arkui/ets.json" },
}, "target/arkts-linter-oracle.json");
if (!args.source) throw new Error("--source is required");
const root = path.resolve(args.source, "tests/arkTSTest/testcase");
const ets = JSON.parse(fs.readFileSync(args["ets-options"], "utf8"));
const cases = fs.readdirSync(root, { recursive: true })
    .filter(name => name.endsWith(".json") && path.join(root, name).includes(args.filter))
    .filter(name => [".ets", ".ts"].some(ext => fs.existsSync(path.join(root, name.slice(0, -5) + ext))))
    .sort();

await compare(args, cases, name => {
    const stem = path.join(root, name.slice(0, -5));
    const source = fs.existsSync(stem + ".ets") ? stem + ".ets" : stem + ".ts";
    const cwd = path.dirname(source);
    const declarations = fs.readdirSync(cwd).filter(file => /\.d\.e?ts$/.test(file))
        .map(file => path.join(cwd, file)).filter(file => file !== source).sort();
    return {
        name, cwd, rootFiles: [source, ...declarations],
        compilerOptions: {
            noEmit: true, strict: false, module: 6, moduleResolution: 2, target: 8,
            lib: ["lib.es2021.d.ts"], skipLibCheck: true, experimentalDecorators: true,
            etsAnnotationsEnable: true, needDoArkTsLinter: true, compatibleSdkVersion: 12,
            compatibleSdkVersionStage: source.includes("arkts-sendable-beta-compatible") ? "beta2" : "beta3",
            ets, singleThreaded: true,
        },
        methods: ["getArkTSLinterDiagnostics"],
    };
});
