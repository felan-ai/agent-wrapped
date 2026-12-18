import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { collect, key } from "../../scripts/lib/collectors/felan.mjs";
import { recordingSink } from "../../scripts/lib/sink.mjs";

const fixture = fileURLToPath(new URL("../fixtures/felan/sessions", import.meta.url));
const ts = "2026-02-03T11:00:00Z";

async function homeDir(t) {
  const home = await mkdtemp(path.join(os.tmpdir(), "agent-wrapped-felan-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

test("Felan reports prompts, deduplicated usage, tools, failures, interruptions and compactions", async (t) => {
  const home = await homeDir(t);
  await cp(fixture, path.join(home, ".felan", "sessions"), { recursive: true });
  const sink = recordingSink();
  assert.equal(key, "felan");
  assert.deepEqual(await collect({ home, year: 2026, sink, env: {} }), { found: true });
  assert.deepEqual(sink.of("session"), [["felan", "felan-invented"]]);
  assert.deepEqual(sink.of("project"), [["felan", "/invented/felan-project"]]);
  assert.deepEqual(sink.of("prompt").map((call) => call[3]), ["Make the invented example work.", "Test the change and report back."]);
  assert.deepEqual(sink.of("response"), [["felan", "felan-invented", Date.parse("2026-02-03T11:03:00Z"), { input: 12, output: 6, cacheRead: 24, cacheWrite: 4 }]]);
  assert.deepEqual(sink.of("tool").map((call) => call[3]), ["read", "apply_patch", "bash"]);
  assert.equal(sink.of("toolFailed").length, 1);
  assert.equal(sink.of("interrupt").length, 1);
  assert.equal(sink.of("compaction").length, 1);
  assert.equal(sink.of("note").length, 0);
});

test("Felan reports a missing folder as not found", async (t) => {
  const sink = recordingSink();
  assert.deepEqual(await collect({ home: await homeDir(t), sink }), { found: false });
  assert.deepEqual(sink.calls, []);
});

test("Felan reports an existing empty sessions folder as found", async (t) => {
  const home = await homeDir(t);
  await mkdir(path.join(home, ".felan", "sessions"), { recursive: true });
  const sink = recordingSink();
  assert.deepEqual(await collect({ home, sink }), { found: true });
  assert.deepEqual(sink.calls, []);
});

test("Felan ignores pi's directory override", async (t) => {
  const home = await homeDir(t);
  await cp(fixture, path.join(home, ".felan", "sessions"), { recursive: true });
  const sink = recordingSink();
  await collect({ home, sink, env: { PI_CODING_AGENT_DIR: path.join(home, "missing-profile") } });
  assert.deepEqual(sink.of("session"), [["felan", "felan-invented"]]);
});

test("Felan skips oversized and corrupt records and preserves a final record without a newline", async (t) => {
  const home = await homeDir(t);
  const dir = path.join(home, ".felan", "sessions", "invented");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "bounded.jsonl"), [
    JSON.stringify({ type: "session", id: "bounded" }),
    JSON.stringify({ type: "message", timestamp: ts, message: { role: "user", content: "x".repeat(3_000_001) } }),
    "{invalid", "null",
    JSON.stringify({ type: "message", timestamp: ts, message: { role: "user", content: "Invented final prompt." } }),
  ].join("\r\n"));
  const sink = recordingSink();
  await collect({ home, sink });
  assert.deepEqual(sink.of("prompt"), [["felan", "bounded", Date.parse(ts), "Invented final prompt."]]);
});

test("Felan keeps unlinked files as separate sessions without assuming permission modes", async (t) => {
  const home = await homeDir(t);
  const dir = path.join(home, ".felan", "sessions", "invented");
  await mkdir(dir, { recursive: true });
  for (const id of ["parent", "unlinked-child"]) {
    await writeFile(path.join(dir, `${id}.jsonl`), [
      JSON.stringify({ type: "session", id, timestamp: ts }),
      JSON.stringify({ type: "message", id: "same-entry", timestamp: ts, message: { role: "assistant", usage: { input: 1 } } }),
    ].join("\n"));
  }
  const sink = recordingSink();
  await collect({ home, sink });
  assert.deepEqual(sink.of("session"), [["felan", "parent"], ["felan", "unlinked-child"]]);
  assert.equal(sink.of("response").length, 2);
});
