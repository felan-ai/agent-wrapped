import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { collect, key } from "../../scripts/lib/collectors/opencode.mjs";
import { recordingSink } from "../../scripts/lib/sink.mjs";

const require = createRequire(import.meta.url);
const emit = process.emitWarning;
process.emitWarning = function (warning, ...args) {
  if (args[0] === "ExperimentalWarning" && /SQLite/.test(String(warning))) return;
  return Reflect.apply(emit, this, [warning, ...args]);
};
let DatabaseSync;
try { ({ DatabaseSync } = require("node:sqlite")); } finally { process.emitWarning = emit; }
const ts = Date.parse("2026-06-01T10:00:00.000Z");

async function setup(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "wrapped-opencode-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  return { home, root: path.join(home, ".local", "share", "opencode") };
}

async function database(root) {
  await fs.mkdir(root, { recursive: true });
  const db = new DatabaseSync(path.join(root, "opencode.db"));
  db.exec(`
    CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT, directory TEXT, time_created INTEGER, time_updated INTEGER, time_compacting INTEGER);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
  `);
  db.prepare("INSERT INTO session VALUES (?, ?, ?, ?, ?, ?)").run("session-invented", "project-invented", "/invented/project", ts, ts, null);
  const insertMessage = db.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)");
  insertMessage.run("user-a", "session-invented", ts, ts, JSON.stringify({ role: "user", time: { created: ts } }));
  insertMessage.run("assistant-a", "session-invented", ts, ts, JSON.stringify({ role: "assistant", path: { cwd: "/invented/project" }, time: { created: ts }, tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 30, write: 10 } } }));
  insertMessage.run("broken", "session-invented", ts, ts, "not valid json");
  const insertPart = db.prepare("INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)");
  const part = (id, messageId, data) => insertPart.run(id, messageId, "session-invented", ts, ts, JSON.stringify(data));
  part("part-a", "user-a", { type: "text", text: "Please write a tiny test." });
  part("part-b", "user-a", { type: "text", text: "Use invented data." });
  part("part-c", "user-a", { type: "text", text: "Injected instructions", synthetic: true });
  part("part-d", "user-a", { type: "text", text: "Ignored instructions", ignored: true });
  part("part-e", "assistant-a", { type: "tool", tool: "bash", state: { status: "error", time: { start: ts, end: ts } } });
  part("part-f", "assistant-a", { type: "tool", tool: "read", state: { status: "completed" } });
  part("part-g", "assistant-a", { type: "compaction", auto: true });
  insertPart.run("broken-part", "user-a", "session-invented", ts, ts, "{");
  db.close();
}

async function json(root, file, value) {
  const target = path.join(root, "storage", file);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, JSON.stringify(value));
}

test("opencode reads the current schema, skips corrupt records and leaves the database unchanged", async (t) => {
  const { home, root } = await setup(t);
  await database(root);
  const before = await fs.readFile(path.join(root, "opencode.db"));
  const sink = recordingSink();
  assert.equal(key, "opencode");
  assert.deepEqual(await collect({ home, sink, year: 2026, env: {} }), { found: true });
  assert.deepEqual(sink.of("session"), [[key, "session-invented"]]);
  assert.deepEqual(sink.of("response"), [[key, "session-invented", ts, { input: 100, output: 20, cacheRead: 30, cacheWrite: 10 }]]);
  assert.deepEqual(sink.of("prompt"), [[key, "session-invented", ts, "Please write a tiny test.\nUse invented data."]]);
  assert.deepEqual(sink.of("tool"), [[key, "session-invented", ts, "bash"], [key, "session-invented", ts, "read"]]);
  assert.deepEqual(sink.of("toolFailed"), [[key, "session-invented", ts]]);
  assert.deepEqual(sink.of("compaction"), [[key, "session-invented", ts]]);
  assert.ok(sink.of("project").every((args) => args[1] === "/invented/project"));
  assert.equal(sink.of("note").length, 0);
  assert.deepEqual(await fs.readFile(path.join(root, "opencode.db")), before);
});

test("opencode supports legacy session, message and part storage", async (t) => {
  const { home, root } = await setup(t);
  await json(root, "session/project-a/session-legacy.json", { id: "session-legacy", directory: "/invented/legacy" });
  await json(root, "message/session-legacy/user-a.json", { id: "user-a", role: "user", time: { created: ts } });
  await json(root, "message/session-legacy/assistant-a.json", { id: "assistant-a", sessionID: "session-legacy", role: "assistant", time: { created: ts }, tokens: { input: 12, output: 8, cache: { read: 4, write: 2 } } });
  await json(root, "part/user-a/text-a.json", { id: "text-a", messageID: "user-a", type: "text", text: "Test the legacy collector." });
  await json(root, "part/assistant-a/tool-a.json", { id: "tool-a", messageID: "assistant-a", type: "tool", tool: "read", state: { status: "completed" } });
  await fs.writeFile(path.join(root, "storage", "message", "session-legacy", "broken.json"), "not valid json");
  const sink = recordingSink();
  assert.deepEqual(await collect({ home, sink, env: {} }), { found: true });
  assert.deepEqual(sink.of("session"), [[key, "session-legacy"]]);
  assert.deepEqual(sink.of("project"), [[key, "/invented/legacy"]]);
  assert.deepEqual(sink.of("response"), [[key, "session-legacy", ts, { input: 12, output: 8, cacheRead: 4, cacheWrite: 2 }]]);
  assert.deepEqual(sink.of("prompt"), [[key, "session-legacy", ts, "Test the legacy collector."]]);
  assert.equal(sink.of("tool").length, 1);
});

test("opencode prefers the database over legacy copies and honors XDG_DATA_HOME", async (t) => {
  const { home } = await setup(t);
  const data = path.join(home, "custom-data");
  const root = path.join(data, "opencode");
  await database(root);
  await json(root, "session/project-a/legacy.json", { id: "legacy" });
  const sink = recordingSink();
  await collect({ home, sink, env: { XDG_DATA_HOME: data } });
  assert.deepEqual(sink.of("session"), [[key, "session-invented"]]);
});

test("opencode reports missing and empty folders", async (t) => {
  const { home, root } = await setup(t);
  const sink = recordingSink();
  assert.deepEqual(await collect({ home, sink, env: {} }), { found: false });
  await fs.mkdir(root, { recursive: true });
  assert.deepEqual(await collect({ home, sink, env: {} }), { found: true });
  assert.deepEqual(sink.calls, []);
});

test("opencode notes unreadable databases without exposing content", async (t) => {
  const { home, root } = await setup(t);
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, "opencode.db"), "Invented corrupt database content");
  const sink = recordingSink();
  assert.deepEqual(await collect({ home, sink, env: {} }), { found: true });
  assert.equal(sink.of("note").length, 1);
  assert.doesNotMatch(sink.of("note")[0][1], /Invented|corrupt database content/);
});

test("opencode suppresses only the SQLite experimental warning", async (t) => {
  const { home, root } = await setup(t);
  await database(root);
  const moduleUrl = new URL("../../scripts/lib/collectors/opencode.mjs", import.meta.url).href;
  const sinkUrl = new URL("../../scripts/lib/sink.mjs", import.meta.url).href;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { collect } from ${JSON.stringify(moduleUrl)};
    import { recordingSink } from ${JSON.stringify(sinkUrl)};
    const original = process.emitWarning;
    await collect({ home: ${JSON.stringify(home)}, sink: recordingSink(), env: {} });
    if (original !== process.emitWarning) process.exitCode = 1;
    process.emitWarning("Invented unrelated warning", "ExperimentalWarning");
  `], { encoding: "utf8" });
  assert.equal(child.status, 0);
  assert.doesNotMatch(child.stderr, /SQLite is an experimental/);
  assert.match(child.stderr, /Invented unrelated warning/);
});

test("opencode clamps invalid token fields and falls back to database timestamps", async (t) => {
  const { home, root } = await setup(t);
  await database(root);
  const db = new DatabaseSync(path.join(root, "opencode.db"));
  db.prepare("UPDATE message SET data = ? WHERE id = ?").run(JSON.stringify({ role: "assistant", tokens: { input: -1, output: "20", cache: { read: 4, write: null } } }), "assistant-a");
  db.close();
  const sink = recordingSink();
  await collect({ home, sink, env: {} });
  assert.deepEqual(sink.of("response"), [[key, "session-invented", ts, { input: 0, output: 0, cacheRead: 4, cacheWrite: 0 }]]);
});
