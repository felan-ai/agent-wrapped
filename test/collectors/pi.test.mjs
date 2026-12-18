import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { collect, key } from "../../scripts/lib/collectors/pi.mjs";
import { recordingSink } from "../../scripts/lib/sink.mjs";

const fixture = fileURLToPath(new URL("../fixtures/pi/sessions", import.meta.url));
const ts = "2026-01-02T10:00:00Z";
const ms = Date.parse(ts);

async function homeDir(t) {
  const home = await mkdtemp(path.join(os.tmpdir(), "agent-wrapped-pi-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

async function session(home, name, rows) {
  const file = path.join(home, ".pi", "agent", "sessions", "invented", name);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, rows.map((row) => typeof row === "string" ? row : JSON.stringify(row)).join("\n"));
  return file;
}

function message(id, data, timestamp = ts) {
  return { type: "message", id, timestamp, message: data };
}

test("pi reports the shared session format through the sink", async (t) => {
  const home = await homeDir(t);
  await cp(fixture, path.join(home, ".pi", "agent", "sessions"), { recursive: true });
  const sink = recordingSink();
  assert.equal(key, "pi");
  assert.deepEqual(await collect({ home, year: 2026, sink, env: {} }), { found: true });
  assert.deepEqual(sink.of("session"), [["pi", "pi-invented"]]);
  assert.deepEqual(sink.of("project"), [["pi", "/invented/pi-project"]]);
  assert.deepEqual(sink.of("prompt").map((call) => call[3]), ["Please fix the sample.", "Add a test for the fix."]);
  assert.deepEqual(sink.of("response"), [["pi", "pi-invented", Date.parse("2026-01-02T10:03:00Z"), { input: 10, output: 5, cacheRead: 20, cacheWrite: 3 }]]);
  assert.deepEqual(sink.of("tool").map((call) => call[3]), ["read", "bash", "grep"]);
  assert.equal(sink.of("toolFailed").length, 1);
  assert.equal(sink.of("interrupt").length, 1);
  assert.equal(sink.of("compaction").length, 1);
  assert.equal(sink.of("note").length, 0);
});

test("pi reports a missing folder as not found", async (t) => {
  const sink = recordingSink();
  assert.deepEqual(await collect({ home: await homeDir(t), sink, env: {} }), { found: false });
  assert.deepEqual(sink.calls, []);
});

test("pi reports an existing empty sessions folder as found", async (t) => {
  const home = await homeDir(t);
  await mkdir(path.join(home, ".pi", "agent", "sessions"), { recursive: true });
  const sink = recordingSink();
  assert.deepEqual(await collect({ home, sink, env: {} }), { found: true });
  assert.deepEqual(sink.calls, []);
});

test("pi honors an absolute PI_CODING_AGENT_DIR override", async (t) => {
  const home = await homeDir(t);
  const agentDir = path.join(home, "invented-profile");
  await cp(fixture, path.join(agentDir, "sessions"), { recursive: true });
  const sink = recordingSink();
  assert.deepEqual(await collect({ home, sink, env: { PI_CODING_AGENT_DIR: agentDir } }), { found: true });
  assert.equal(sink.of("session").length, 1);
});

test("pi expands a tilde in PI_CODING_AGENT_DIR", async (t) => {
  const home = await homeDir(t);
  await cp(fixture, path.join(home, "invented-profile", "sessions"), { recursive: true });
  const sink = recordingSink();
  await collect({ home, sink, env: { PI_CODING_AGENT_DIR: "~/invented-profile" } });
  assert.equal(sink.of("session").length, 1);
});

test("pi skips oversized records, invalid JSON and non-object records without losing the next line", async (t) => {
  const home = await homeDir(t);
  await session(home, "bounded.jsonl", [
    { type: "session", id: "bounded", timestamp: ts },
    message("oversized", { role: "user", content: "x".repeat(3_000_001) }),
    message("oversized-utf8", { role: "user", content: "界".repeat(1_000_001) }),
    "{bad json", "null", "[]", "42", "",
    message("valid", { role: "user", content: "An invented final line without a newline." }),
  ]);
  const sink = recordingSink();
  await collect({ home, sink, env: {} });
  assert.deepEqual(sink.of("prompt"), [["pi", "bounded", ms, "An invented final line without a newline."]]);
});

test("pi uses the file name without a session header and leaves year filtering to the sink", async (t) => {
  const home = await homeDir(t);
  const old = "2025-01-01T00:00:00Z";
  await session(home, "no-header.jsonl", [message("user", { role: "user", content: "Invented old prompt." }, old)]);
  const sink = recordingSink();
  await collect({ home, year: 2026, sink, env: {} });
  assert.deepEqual(sink.of("session"), [["pi", "no-header.jsonl"]]);
  assert.deepEqual(sink.of("prompt"), [["pi", "no-header.jsonl", Date.parse(old), "Invented old prompt."]]);
});

test("pi validates usage, skips zero usage and deduplicates by entry id when responseId is absent", async (t) => {
  const home = await homeDir(t);
  const response = message("same-entry", { role: "assistant", usage: { input: 7, output: -1, cacheRead: "12", cacheWrite: 0.5 } });
  await session(home, "usage.jsonl", [
    { type: "session", id: "usage" }, response, response,
    message("zero", { role: "assistant", usage: { input: 0 } }),
    message("invalid", { role: "assistant", usage: { input: -3, output: 1e100 } }),
    message("late-usage", { role: "assistant", responseId: "late", usage: {} }),
    message("late-usage-2", { role: "assistant", responseId: "late", usage: { output: 2 } }),
  ]);
  const sink = recordingSink();
  await collect({ home, sink, env: {} });
  assert.deepEqual(sink.of("response").map((call) => call[3]), [
    { input: 7, output: 0, cacheRead: 0, cacheWrite: 0 },
    { input: 0, output: 2, cacheRead: 0, cacheWrite: 0 },
  ]);
});

test("pi matches idless assistant tool calls to results and deduplicates interruptions", async (t) => {
  const home = await homeDir(t);
  const assistant = message("assistant", { role: "assistant", stopReason: "aborted", content: [{ type: "toolCall", name: "read" }] });
  const failed = message("failed", { role: "toolResult", toolName: "read", isError: true });
  await session(home, "idless.jsonl", [assistant, assistant, failed, failed,
    message("fallback", { role: "toolResult", toolName: "read", isError: false })]);
  const sink = recordingSink();
  await collect({ home, sink, env: {} });
  assert.equal(sink.of("tool").length, 2);
  assert.equal(sink.of("toolFailed").length, 1);
  assert.equal(sink.of("interrupt").length, 1);
});

test("pi uses nested message timestamps when the entry timestamp is invalid", async (t) => {
  const home = await homeDir(t);
  await session(home, "timestamps.jsonl", [
    message("valid", { role: "user", content: "Invented timestamp.", timestamp: ms }, "invalid"),
    message("seconds", { role: "user", content: "Invented seconds." }, ms / 1000),
    message("invalid", { role: "user", content: "Invented invalid timestamp." }, "invalid"),
  ]);
  const sink = recordingSink();
  await collect({ home, sink, env: {} });
  assert.deepEqual(sink.of("prompt").map((call) => call[2]), [ms, ms]);
});

test("pi merges explicitly linked child sessions into the parent", async (t) => {
  const home = await homeDir(t);
  const parent = await session(home, "z-parent.jsonl", [
    { type: "session", id: "parent", cwd: "/invented/parent" },
    message("parent-user", { role: "user", content: "Invented parent." }),
  ]);
  await session(home, "a-child.jsonl", [
    { type: "session", id: "child", parentSession: parent, cwd: "/invented/child" },
    message("child-response", { role: "assistant", usage: { output: 3 } }),
  ]);
  const sink = recordingSink();
  await collect({ home, sink, env: {} });
  assert.deepEqual(sink.of("session"), [["pi", "parent"]]);
  assert.equal(sink.of("response")[0][1], "parent");
  assert.equal(sink.of("project").length, 2);
});

test("pi does not follow parent links outside discovered session files", async (t) => {
  const home = await homeDir(t);
  await session(home, "child.jsonl", [
    { type: "session", id: "child", parentSession: "../../missing.jsonl" },
    message("user", { role: "user", content: "Invented standalone child." }),
  ]);
  const sink = recordingSink();
  await collect({ home, sink, env: {} });
  assert.deepEqual(sink.of("session"), [["pi", "child"]]);
});

test("pi reads only regular JSONL files one folder below sessions", async (t) => {
  const home = await homeDir(t);
  const file = await session(home, "main.jsonl", [message("user", { role: "user", content: "Invented normal prompt." })]);
  const dir = path.dirname(file);
  await writeFile(path.join(dir, "ignored.txt"), JSON.stringify(message("ignored", { role: "user", content: "Invented ignored prompt." })));
  await mkdir(path.join(dir, "nested"));
  await cp(file, path.join(dir, "nested", "ignored.jsonl"));
  await cp(file, path.join(dir, "..", "ignored.jsonl"));
  await symlink(file, path.join(dir, "symlink.jsonl"));
  const sink = recordingSink();
  await collect({ home, sink, env: {} });
  assert.equal(sink.of("session").length, 1);
  assert.equal(sink.of("prompt").length, 1);
});

test("pi ignores PI_CODING_AGENT_DIR when it names Felan's folder", async (t) => {
  const home = await homeDir(t);
  await session(home, "own.jsonl", [message("m1", { role: "user", content: "From pi itself" })]);
  const felan = path.join(home, ".felan", "sessions", "invented", "other.jsonl");
  await mkdir(path.dirname(felan), { recursive: true });
  await writeFile(felan, JSON.stringify(message("m2", { role: "user", content: "From Felan" })));
  const sink = recordingSink();
  assert.deepEqual(await collect({ home, sink, env: { PI_CODING_AGENT_DIR: path.join(home, ".felan") } }), { found: true });
  assert.deepEqual(sink.of("prompt").map((p) => p[3]), ["From pi itself"]);
});
