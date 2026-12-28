// Both compilers speak framed JSON-RPC, but their project and filesystem APIs differ.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";

async function* messages(stdout) {
    let buffer = Buffer.alloc(0);
    for await (const chunk of stdout) {
        buffer = Buffer.concat([buffer, chunk]);
        for (;;) {
            const end = buffer.indexOf("\r\n\r\n");
            if (end < 0) break;
            const header = buffer.toString("ascii", 0, end);
            const length = Number(/^Content-Length:\s*(\d+)/im.exec(header)?.[1]);
            if (!Number.isSafeInteger(length)) throw new Error("Missing JSON-RPC content length");
            const next = end + 4 + length;
            if (buffer.length < next) break;
            yield JSON.parse(buffer.toString("utf8", end + 4, next));
            buffer = buffer.subarray(next);
        }
    }
}

async function diagnostics(executable, input, reference, timeout) {
    const { cwd, rootFiles, compilerOptions, callback, methods } = input;
    const args = ["--api", "--async", "--cwd", cwd];
    if (callback) args.push("--callbacks", "readFile,fileExists,directoryExists,getAccessibleEntries,realpath");
    const child = spawn(executable, args);
    const responses = messages(child.stdout);
    let stderr = "";
    let sequence = 0;
    child.stderr.setEncoding("utf8").on("data", chunk => { stderr = (stderr + chunk).slice(-4000); });
    child.on("error", error => { stderr = error.message; });
    child.stdin.on("error", error => { stderr += error.message; });
    function send(message) {
        const data = JSON.stringify({ jsonrpc: "2.0", ...message });
        child.stdin.write("Content-Length: " + Buffer.byteLength(data) + "\r\n\r\n" + data);
    }
    async function call(method, params) {
        const id = ++sequence;
        const timer = setTimeout(() => {
            stderr = method + " timed out\n" + stderr;
            child.kill("SIGKILL");
        }, timeout * 1000);
        try {
            send({ id, method, params });
            for (;;) {
                const { value: reply, done } = await responses.next();
                if (done) throw new Error(method + " terminated: " + stderr);
                if (reply.method) {
                    if (reply.id !== undefined) send({ id: reply.id, result: callback(reply.method, reply.params, reference) });
                    continue;
                }
                if (reply.error) throw new Error(JSON.stringify(reply.error));
                if (reply.id === id) return reply.result;
            }
        } finally {
            clearTimeout(timer);
        }
    }
    try {
        const created = reference
            ? await call("createProgram", { rootFiles, createProgramOptions: { compilerOptions } })
            : await call("createSnapshot", { createPrograms: [{ rootFiles, compilerOptions }] });
        const project = reference ? created.project.id
            : created.projects.find(item => item.id === created.operation.createdPrograms[0]).handle;
        const results = {};
        for (const method of methods) results[method] = await call(method, { snapshot: created.snapshot, project });
        return methods.length === 1 ? results[methods[0]] : results;
    } finally {
        child.kill("SIGKILL");
    }
}

export function options(extra, output) {
    const { values } = parseArgs({ options: {
        ...extra,
        reference: { type: "string" },
        tsrs: { type: "string", default: "target/debug/tsrs" },
        filter: { type: "string", default: "" },
        jobs: { type: "string", default: "4" },
        timeout: { type: "string", default: "30" },
        output: { type: "string", default: output },
    } });
    if (!values.reference) throw new Error("--reference is required");
    if (!Number.isSafeInteger(+values.jobs) || +values.jobs < 1) throw new Error("Invalid --jobs");
    if (!(+values.timeout > 0 && Number.isFinite(+values.timeout))) throw new Error("Invalid --timeout");
    return values;
}

export async function compare(args, cases, load) {
    if (!cases.length) throw new Error("No ArkTS cases selected");
    const results = new Array(cases.length);
    let next = 0, done = 0, passed = 0;
    async function worker() {
        while (next < cases.length) {
            const index = next++;
            const input = load(cases[index]);
            const result = results[index] = { case: input.name, pass: false };
            try {
                const expected = await diagnostics(path.resolve(args.reference), input, true, args.timeout);
                const actual = await diagnostics(path.resolve(args.tsrs), input, false, args.timeout);
                result.pass = isDeepStrictEqual(actual, expected);
                if (!result.pass) Object.assign(result, { expected, actual });
            } catch (error) {
                result.error = error.message;
            }
            if (result.pass) passed++;
            else console.error(result.case, result.error ?? "differs");
            if (++done % 50 === 0) console.log(done + "/" + cases.length + " processed, " + passed + " match");
        }
    }
    await Promise.all(Array.from({ length: Math.min(+args.jobs, cases.length) }, worker));
    fs.mkdirSync(path.dirname(args.output), { recursive: true });
    fs.writeFileSync(args.output, JSON.stringify(results, null, 2) + "\n");
    console.log(passed + "/" + results.length + " match in " + args.output);
    if (passed !== results.length) process.exitCode = 1;
}
