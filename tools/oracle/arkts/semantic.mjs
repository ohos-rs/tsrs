#!/usr/bin/env node
// Compare captured OH compiler inputs using each service's filesystem callbacks.
import fs from "node:fs";
import path from "node:path";
import { compare, options } from "./service.mjs";

function callback(files, method, name, reference) {
    if (name.startsWith("bundled:///")) return reference ? null : { kind: "useOS" };
    const prefix = name.replace(/\/+$/, "") + "/";
    let value;
    switch (method) {
        case "readFile":
            value = files[name] ?? null;
            if (reference) return { content: value };
            if (value === null) return { kind: "missing" };
            break;
        case "fileExists":
            value = Object.hasOwn(files, name);
            break;
        case "directoryExists":
            value = name === "/" || Object.keys(files).some(file => file.startsWith(prefix));
            break;
        case "realpath":
            value = name;
            break;
        case "getAccessibleEntries": {
            const names = Object.keys(files).filter(file => file.startsWith(prefix)).map(file => file.slice(prefix.length));
            value = {
                files: names.filter(entry => !entry.includes("/")).sort(),
                directories: [...new Set(names.filter(entry => entry.includes("/")).map(entry => entry.split("/")[0]))].sort(),
            };
            break;
        }
        default:
            throw new Error("Unexpected callback " + method);
    }
    return reference ? value : { kind: "value", value };
}

const args = options({ fixtures: { type: "string", default: "target/arkts-compiler-fixtures" } },
    "target/arkts-semantic-oracle.json");
const cases = fs.readdirSync(args.fixtures).filter(name => name.endsWith(".json") && name.includes(args.filter)).sort();
await compare(args, cases, name => {
    const fixture = JSON.parse(fs.readFileSync(path.join(args.fixtures, name), "utf8"));
    return {
        name, cwd: fixture.cwd, rootFiles: fixture.rootFiles,
        compilerOptions: { ...fixture.compilerOptions, noEmit: true, singleThreaded: true },
        callback: callback.bind(null, fixture.files),
        methods: ["getSyntacticDiagnostics", "getSemanticDiagnostics", "getArkTSLinterDiagnostics"],
    };
});
