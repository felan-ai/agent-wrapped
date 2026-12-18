import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { zstdCompressSync } from "node:zlib";
import { collect, key } from "../../scripts/lib/collectors/codex.mjs";
import { recordingSink } from "../../scripts/lib/sink.mjs";

const timestamp = "2026-06-01T10:00:00.000Z";
const ts = Date.parse(timestamp);
const row = (type, payload) => ({ timestamp, type, payload });
const usage = (input, cached, output) => ({ input_tokens: input, cached_input_tokens: cached, output_tokens: output, reasoning_output_tokens: 2, total_tokens: input + output });
const tokenRow = (total, last = total) => row("event_msg", { type: "token_count", info: { total_token_usage: total, last_token_usage: last } });

async function setup(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "wrapped-codex-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  return home;
}

async function write(home, name, rows, compressed = false, archived = false) {
  const dir = path.join(home, ".codex", archived ? "archived_sessions" : "sessions", "2026", "06", "01");
  await fs.mkdir(dir, { recursive: true });
  const content = rows.map((r) => typeof r === "string" ? r : JSON.stringify(r)).join("\n") + "\n";
  await fs.writeFile(path.join(dir, name), compressed ? zstdCompressSync(Buffer.from(content)) : content);
}

function fixture() {
  return [
    row("session_meta", { id: "session-invented" }),
    row("turn_context", { cwd: "/invented/project", approval_policy: "never" }),
    "not valid json",
    "null",
    row("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>invented context</environment_context>" }] }),
    row("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "Please add a test." }] }),
    row("event_msg", { type: "user_message", message: "Please add a test." }),
    tokenRow(usage(100, 40, 20)),
    tokenRow(usage(160, 70, 30), usage(60, 30, 10)),
    tokenRow(usage(160, 70, 30)),
    row("response_item", { type: "function_call", call_id: "call-a", name: "exec_command" }),
    row("response_item", { type: "function_call_output", call_id: "call-a", output: "Process exited with code 2\nOutput:\nInvented failure" }),
    row("event_msg", { type: "turn_aborted" }),
    row("compacted", { message: "Invented summary" }),
  ];
}

test("Codex reports each response's own usage, prompts, tools and session policy", async (t) => {
  const home = await setup(t);
  await write(home, "rollout-synthetic.jsonl", fixture());
  const sink = recordingSink();
  assert.equal(key, "codex");
  assert.deepEqual(await collect({ home, year: 2026, sink, env: {} }), { found: true });
  assert.deepEqual(sink.of("session"), [[key, "session-invented", { unsupervised: true }]]);
  assert.deepEqual(sink.of("project"), [[key, "/invented/project"]]);
  assert.deepEqual(sink.of("response"), [
    [key, "session-invented", ts, { input: 60, output: 20, cacheRead: 40, cacheWrite: 0 }],
    [key, "session-invented", ts, { input: 30, output: 10, cacheRead: 30, cacheWrite: 0 }],
  ]);
  assert.deepEqual(sink.of("prompt"), [[key, "session-invented", ts, "Please add a test."]]);
  assert.deepEqual(sink.of("tool"), [[key, "session-invented", ts, "exec_command"]]);
  for (const method of ["toolFailed", "interrupt", "compaction"]) assert.deepEqual(sink.of(method), [[key, "session-invented", ts]]);
  assert.equal(sink.of("note").length, 0);
});

test("Codex streams zstd archives and does not count an uncompressed copy twice", async (t) => {
  const home = await setup(t);
  await write(home, "rollout-synthetic.jsonl.zst", fixture(), true, true);
  let sink = recordingSink();
  await collect({ home, sink, env: {} });
  assert.equal(sink.of("response").length, 2);
  assert.equal(sink.of("session").length, 1);
  await write(home, "rollout-synthetic.jsonl", fixture());
  sink = recordingSink();
  await collect({ home, sink, env: {} });
  assert.equal(sink.of("response").length, 2);
  assert.equal(sink.of("prompt").length, 1);
});

test("Codex falls back to typed response text without injected instructions", async (t) => {
  const home = await setup(t);
  await write(home, "rollout-fallback.jsonl", [
    row("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "# AGENTS.md instructions\nInvented instructions" }] }),
    row("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>invented</environment_context>" }] }),
    row("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "Build a tiny fixture." }, { type: "input_text", text: "Use invented data." }, { type: "input_image", image_url: "invented" }] }),
    { ...row("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "Inherited text" }] }), metadata: { inherited_user_message: true } },
  ]);
  const sink = recordingSink();
  await collect({ home, sink, env: {} });
  assert.deepEqual(sink.of("prompt"), [[key, "rollout-fallback.jsonl", ts, "Build a tiny fixture.\nUse invented data."]]);
  assert.deepEqual(sink.of("session"), [[key, "rollout-fallback.jsonl", {}]]);
});

test("Codex prefers completed user items and preserves intentional XML prompts", async (t) => {
  const home = await setup(t);
  await write(home, "rollout-item.jsonl", [
    row("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "Injected copy" }] }),
    row("event_msg", { type: "user_message", message: "Older event copy" }),
    row("event_msg", { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: "<request>Write a test</request>" }] } }),
  ]);
  const sink = recordingSink();
  await collect({ home, sink, env: {} });
  assert.deepEqual(sink.of("prompt"), [[key, "rollout-item.jsonl", ts, "<request>Write a test</request>"]]);
});

test("Codex handles reset counters, cached input bounds and mixed supervision", async (t) => {
  const home = await setup(t);
  await write(home, "rollout-reset.jsonl", [
    row("turn_context", { approval_policy: "never" }),
    tokenRow(usage(100, 40, 20)), tokenRow(usage(10, 12, 2)),
    row("turn_context", { approval_policy: { granular: { rules: true } } }),
    tokenRow({ total_tokens: "invalid" }),
  ]);
  const sink = recordingSink();
  await collect({ home, sink, env: {} });
  assert.deepEqual(sink.of("response")[1][3], { input: 0, output: 2, cacheRead: 12, cacheWrite: 0 });
  assert.equal(sink.of("response").length, 2);
  assert.deepEqual(sink.of("session"), [[key, "rollout-reset.jsonl", { unsupervised: false }]]);
});

test("Codex only reports matched explicit tool failures once", async (t) => {
  const home = await setup(t);
  const call = (type, id, extra = {}) => row("response_item", { type, call_id: id, ...extra });
  await write(home, "rollout-tools.jsonl", [
    call("local_shell_call", "shell"), call("local_shell_call_output", "shell", { output: { exit_code: 0 } }),
    call("custom_tool_call", "patch", { name: "apply_patch" }), call("custom_tool_call_output", "patch", { output: "An error occurred without an exit code." }),
    call("function_call", "json", { name: "exec_command" }), call("function_call_output", "json", { output: JSON.stringify({ metadata: { exit_code: 1 } }) }),
    call("function_call_output", "json", { output: { exit_code: 1 } }), call("function_call_output", "unmatched", { output: { exit_code: 2 } }),
    call("function_call", "parts", { name: "exec_command" }), call("function_call_output", "parts", { output: [{ type: "text", text: "Exit code: 3\nInvented output" }] }),
    call("function_call", "parts", { name: "exec_command" }),
  ]);
  const sink = recordingSink();
  await collect({ home, sink, env: {} });
  assert.equal(sink.of("tool").length, 4);
  assert.equal(sink.of("toolFailed").length, 2);
  assert.equal(sink.of("tool")[0][3], "shell");
});

test("Codex honors CODEX_HOME and reports a missing root", async (t) => {
  const home = await setup(t);
  let sink = recordingSink();
  assert.deepEqual(await collect({ home, sink, env: {} }), { found: false });
  assert.deepEqual(sink.calls, []);
  await write(home, "rollout-env.jsonl", fixture());
  sink = recordingSink();
  assert.deepEqual(await collect({ home: path.join(home, "absent"), sink, env: { CODEX_HOME: path.join(home, ".codex") } }), { found: true });
  assert.equal(sink.of("session").length, 1);
});

test("Codex notes damaged compressed files without exposing their content", async (t) => {
  const home = await setup(t);
  await write(home, "rollout-damaged.jsonl.zst", ["Invented invalid compressed content"]);
  const sink = recordingSink();
  assert.deepEqual(await collect({ home, sink, env: {} }), { found: true });
  assert.equal(sink.of("note").length, 1);
  assert.doesNotMatch(sink.of("note")[0][1], /Invented|rollout-damaged/);
});

test("Codex separates sessions concatenated into one rollout", async (t) => {
  const home = await setup(t);
  await write(home, "rollout-concatenated.jsonl", [
    row("session_meta", { id: "first-session" }),
    row("turn_context", { approval_policy: "never" }),
    row("event_msg", { type: "user_message", message: "First request" }),
    tokenRow(usage(100, 40, 20)),
    row("session_meta", { id: "second-session" }),
    row("turn_context", { approval_policy: "on-request" }),
    row("event_msg", { type: "user_message", message: "Second request" }),
    tokenRow(usage(50, 20, 10)),
  ]);
  const sink = recordingSink();
  await collect({ home, sink, env: {} });
  assert.deepEqual(sink.of("session"), [[key, "first-session", { unsupervised: true }], [key, "second-session", { unsupervised: false }]]);
  assert.deepEqual(sink.of("prompt"), [[key, "first-session", ts, "First request"], [key, "second-session", ts, "Second request"]]);
  assert.deepEqual(sink.of("response")[1], [key, "second-session", ts, { input: 30, output: 10, cacheRead: 20, cacheWrite: 0 }]);
});

test("Codex preserves session counters across rollout files and skips duplicate responses", async (t) => {
  const home = await setup(t);
  await write(home, "rollout-a.jsonl", [row("session_meta", { id: "shared-session" }), tokenRow(usage(100, 40, 20))]);
  await write(home, "rollout-b.jsonl", [row("session_meta", { id: "shared-session" }), tokenRow(usage(100, 40, 20)), tokenRow(usage(160, 70, 30), usage(60, 30, 10))]);
  const sink = recordingSink();
  await collect({ home, sink, env: {} });
  assert.equal(sink.of("session").length, 1);
  assert.equal(sink.of("response").length, 2);
  assert.deepEqual(sink.of("response")[1][3], { input: 30, output: 10, cacheRead: 30, cacheWrite: 0 });
});

test("Codex does not count the total a resumed session inherits from its parent", async (t) => {
  const home = await setup(t);
  await write(home, "rollout-fork.jsonl", [
    row("session_meta", { id: "forked-session" }),
    tokenRow(usage(900000, 700000, 50000), usage(1000, 600, 100)),
    tokenRow(usage(901500, 700900, 50200), usage(1500, 900, 200)),
  ]);
  const sink = recordingSink();
  await collect({ home, sink, env: {} });
  assert.deepEqual(sink.of("response").map((r) => r[3]), [
    { input: 400, output: 100, cacheRead: 600, cacheWrite: 0 },
    { input: 600, output: 200, cacheRead: 900, cacheWrite: 0 },
  ]);
});

test("Codex falls back to the change in the running total when a response has no usage of its own", async (t) => {
  const home = await setup(t);
  const bare = (total) => row("event_msg", { type: "token_count", info: { total_token_usage: total } });
  await write(home, "rollout-old.jsonl", [bare(usage(100, 40, 20)), bare(usage(160, 70, 30))]);
  const sink = recordingSink();
  await collect({ home, sink, env: {} });
  assert.deepEqual(sink.of("response").map((r) => r[3]), [
    { input: 60, output: 20, cacheRead: 40, cacheWrite: 0 },
    { input: 30, output: 10, cacheRead: 30, cacheWrite: 0 },
  ]);
});

test("Codex does not invent a session for a wholly corrupt rollout", async (t) => {
  const home = await setup(t);
  await write(home, "rollout-corrupt.jsonl", ["broken", "null", "{}"]);
  const sink = recordingSink();
  await collect({ home, sink, env: {} });
  assert.deepEqual(sink.calls, []);
});
