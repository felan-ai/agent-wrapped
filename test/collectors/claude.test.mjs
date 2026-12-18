import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { collect, key } from "../../scripts/lib/collectors/claude.mjs";
import { recordingSink } from "../../scripts/lib/sink.mjs";

const fixtures = fileURLToPath(new URL("../fixtures/claude/", import.meta.url));
const year = 2026;
const stamp = (day = 10) => new Date(year, 0, day, 12).toISOString();
const ms = (day = 10) => Date.parse(stamp(day));
const response = (id = "response-one", requestId = "request-one", usage = { input_tokens: 100 }, day = 10) => ({
  type: "assistant", timestamp: stamp(day), requestId,
  message: { id, usage, content: [] },
});

async function fixture(t, files = {}, custom = false) {
  await mkdir(fixtures, { recursive: true });
  const home = await mkdtemp(path.join(fixtures, "home-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const config = path.join(home, custom ? "custom-config" : ".claude");
  for (const [name, data] of Object.entries(files)) {
    const file = path.join(config, name);
    await mkdir(path.dirname(file), { recursive: true });
    const text = typeof data === "string" ? data : Array.isArray(data)
      ? data.map((row) => JSON.stringify(row)).join("\n") + "\n" : JSON.stringify(data);
    await writeFile(file, text);
  }
  const sink = recordingSink();
  const result = await collect({ home, year, sink, env: custom ? { CLAUDE_CONFIG_DIR: config } : {} });
  return { sink, result };
}

test("exports the agent key and reports a missing config folder", async (t) => {
  const { sink, result } = await fixture(t);
  assert.equal(key, "claude");
  assert.deepEqual(result, { found: false });
  assert.deepEqual(sink.calls, []);
});

test("dedupes a response split over three lines and keeps the first usage", async (t) => {
  const first = response("one", "request-one", {
    input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40,
  });
  const { sink } = await fixture(t, {
    "projects/invented/session-one.jsonl": [first, response("one", "request-one"), response("one", "request-one")],
    "projects/z-invented/session-two.jsonl": [response("one", "request-one")],
  });
  assert.deepEqual(sink.of("response"), [["claude", "session-one", ms(), { input: 10, output: 20, cacheRead: 30, cacheWrite: 40 }]]);
});

test("uses both response identifiers and counts identifier-free lines separately", async (t) => {
  const rows = [response("one", "request-one"), response("two", "request-one"), response("one", "request-two"),
    response(null, null), response(null, null), response("id-only", null), response("id-only", null),
    response(null, "request-only"), response(null, "request-only"), response("zero", "zero", {})];
  const { sink } = await fixture(t, { "projects/invented/session.jsonl": rows });
  assert.equal(sink.of("response").length, 7);
});

test("counts tools independently of repeated usage and failed tool results", async (t) => {
  const first = response();
  first.message.content = [{ type: "tool_use", name: "Read", input: { file_path: "/invented/project/file" } }];
  const second = response();
  second.message.content = [{ type: "tool_use", name: "Bash" }];
  const { sink } = await fixture(t, { "projects/invented/session.jsonl": [first, second, {
    type: "user", timestamp: stamp(), message: { content: [
      { type: "tool_result", is_error: true }, { type: "tool_result", is_error: false }, { type: "tool_result", is_error: true },
      { type: "text", text: "A synthetic tool explanation" },
    ] },
  }] });
  assert.deepEqual(sink.of("tool"), [["claude", "session", ms(), "Read"], ["claude", "session", ms(), "Bash"]]);
  assert.equal(sink.of("response").length, 1);
  assert.equal(sink.of("toolFailed").length, 2);
  assert.equal(sink.of("turn").length, 0);
});

test("counts human turns and interruptions but not metadata or sidechains", async (t) => {
  const user = (content, extra = {}) => ({ type: "user", timestamp: stamp(), message: { content }, ...extra });
  const { sink } = await fixture(t, { "projects/invented/session.jsonl": [
    user("Invent a small example"), user([{ type: "text", text: "Try the example" }]),
    user("[Request interrupted by user for tool use]"), user("  "),
    user("Synthetic metadata", { isMeta: true }), user("Synthetic sidechain", { isSidechain: true }),
    user([{ type: "image" }]),
  ] });
  assert.equal(sink.of("turn").length, 2);
  assert.deepEqual(sink.of("interrupt"), [["claude", "session", ms()]]);
  assert.equal(sink.of("prompt").length, 0);
});

test("counts a compaction boundary and its summary once, with standalone summary support", async (t) => {
  const boundary = { type: "system", subtype: "compact_boundary", uuid: "boundary-one", timestamp: stamp() };
  const summary = {
    type: "user", uuid: "summary-one", parentUuid: "boundary-one", isCompactSummary: true,
    timestamp: stamp(), message: { content: "An invented summary" },
  };
  const { sink } = await fixture(t, { "projects/invented/session.jsonl": [boundary, summary, boundary, summary, {
    type: "user", uuid: "summary-two", isCompactSummary: true, timestamp: stamp(11),
    message: { content: "An invented standalone summary" },
  }] });
  assert.deepEqual(sink.of("compaction"), [["claude", "session", ms()], ["claude", "session", ms(11)]]);
  assert.equal(sink.of("turn").length, 0);
});

test("pairs legacy compaction markers without identifiers", async (t) => {
  const { sink } = await fixture(t, { "projects/invented/session.jsonl": [
    { type: "system", subtype: "compact_boundary", timestamp: stamp() },
    { type: "user", isCompactSummary: true, timestamp: stamp(), message: { content: "Synthetic summary" } },
  ] });
  assert.equal(sink.of("compaction").length, 1);
});

test("reports permission modes once per session and attributes subagents to their parent", async (t) => {
  const line = (permissionMode) => ({ ...response(), permissionMode });
  const { sink } = await fixture(t, {
    "projects/invented/parent.jsonl": [line("default")],
    "projects/invented/parent/subagents/agent-synthetic.jsonl": [{
      ...response("subagent-response", "subagent-request"), permissionMode: "bypassPermissions",
    }],
    "projects/invented/guarded.jsonl": [line("plan"), line("acceptEdits")],
    "projects/invented/unknown.jsonl": [response()],
    "projects/invented/dont-ask.jsonl": [line("dontAsk")],
  });
  const sessions = new Map(sink.of("session").map(([, id, info]) => [id, info]));
  assert.equal(sessions.size, 4);
  assert.deepEqual(sessions.get("parent"), { unsupervised: true });
  assert.deepEqual(sessions.get("guarded"), { unsupervised: false });
  assert.deepEqual(sessions.get("dont-ask"), { unsupervised: true });
  assert.equal(sessions.get("unknown"), undefined);
  assert.equal(sink.of("session").find(([, id]) => id === "unknown").length, 2);
  assert.ok(!sessions.has("agent-synthetic"));
  assert.ok(sink.of("response").some(([, id]) => id === "parent"));
});

test("reports history prompts and unique projects, honoring the config override", async (t) => {
  const { sink, result } = await fixture(t, {
    "projects/invented/session.jsonl": [{ ...response(), cwd: "/invented/first" }, { ...response(), cwd: "/invented/first" }],
    "history.jsonl": [
      { display: "Make a synthetic example", timestamp: ms(), project: "/invented/first", sessionId: "session" },
      { display: "Try again", timestamp: ms(), project: "/invented/second" },
    ],
  }, true);
  assert.deepEqual(result, { found: true });
  assert.deepEqual(sink.of("prompt"), [
    ["claude", "session", ms(), "Make a synthetic example"], ["claude", "history", ms(), "Try again"],
  ]);
  assert.deepEqual(sink.of("project"), [["claude", "/invented/first"], ["claude", "/invented/second"]]);
});

test("scales cached tokens, excludes transcripts after the cutoff, and reports a remainder", async (t) => {
  const rows = [response("one", "one"), response("one", "one"), response("one", "one"),
    response("two", "two", { input_tokens: 100 }, 12), response("two", "two", { input_tokens: 100 }, 12),
    response("two", "two", { input_tokens: 100 }, 12)];
  const { sink } = await fixture(t, {
    "projects/invented/session.jsonl": rows,
    "stats-cache.json": {
      firstSessionDate: stamp(1), lastComputedDate: "2026-01-11",
      modelUsage: { synthetic: { inputTokens: 600, outputTokens: 100, cacheReadInputTokens: 400, cacheCreationInputTokens: 100 } },
      dailyActivity: [
        { date: "2026-01-10", sessionCount: 1, toolCallCount: 5 },
        { date: "2026-01-11", sessionCount: 2, toolCallCount: 9 },
        { date: "2026-01-12", sessionCount: 1, toolCallCount: 6 },
      ],
      dailyModelTokens: [
        { date: "2026-01-10", tokensByModel: { synthetic: 300 } },
        { date: "2026-01-11", tokensByModel: { synthetic: 600 } },
      ],
    },
  });
  assert.equal(sink.of("response").length, 2);
  assert.deepEqual(sink.of("pastDay"), [["claude", "2026-01-11", { sessions: 2, toolCalls: 9, tokens: 200 }]]);
  assert.deepEqual(sink.of("pastTokens"), [["claude", 100]]);
  assert.match(sink.of("note")[0][1], /1 earlier day.*0\.333333/);
});

test("uses the fallback ratio for cache-only installs and reports activity-only days", async (t) => {
  const { sink, result } = await fixture(t, { "stats-cache.json": {
    firstSessionDate: stamp(1), lastComputedDate: "2026-01-11",
    modelUsage: { synthetic: { inputTokens: 1000 } },
    dailyActivity: [{ date: "2026-01-10", sessionCount: 4, toolCallCount: 20 }, { date: "2026-01-11", sessionCount: 2 }],
    dailyModelTokens: [{ date: "2026-01-10", tokensByModel: { first: 300, second: 100 } }],
  } });
  assert.deepEqual(result, { found: true });
  assert.deepEqual(sink.of("pastDay"), [
    ["claude", "2026-01-10", { sessions: 4, toolCalls: 20, tokens: 188 }],
    ["claude", "2026-01-11", { sessions: 2, toolCalls: 0, tokens: 0 }],
  ]);
  assert.deepEqual(sink.of("pastTokens"), [["claude", 282]]);
  assert.match(sink.of("note")[0][1], /0\.47/);
});

test("uses daily totals for caches spanning years and notes the possible undercount", async (t) => {
  const { sink } = await fixture(t, { "stats-cache.json": {
    firstSessionDate: "2025-01-01T12:00:00Z", lastComputedDate: "2026-01-11",
    modelUsage: { synthetic: { inputTokens: 90000 } },
    dailyModelTokens: [
      { date: "2025-12-01", tokensByModel: { synthetic: 80000 } },
      { date: "2026-01-10", tokensByModel: { synthetic: 1000 } },
    ],
  } });
  assert.deepEqual(sink.of("pastDay"), [["claude", "2026-01-10", { sessions: 0, toolCalls: 0, tokens: 470 }]]);
  assert.deepEqual(sink.of("pastTokens"), [["claude", 0]]);
  assert.match(sink.of("note")[0][1], /cannot be split by year.*may undercount/);
});

test("a non-usage transcript line prevents a cache-only day from being counted twice", async (t) => {
  const { sink } = await fixture(t, {
    "projects/invented/session.jsonl": [{ type: "progress", timestamp: stamp() }],
    "stats-cache.json": {
      firstSessionDate: stamp(1), lastComputedDate: "2026-01-10", modelUsage: { synthetic: { inputTokens: 1000 } },
      dailyModelTokens: [{ date: "2026-01-10", tokensByModel: { synthetic: 1000 } }],
    },
  });
  assert.deepEqual(sink.of("pastDay"), []);
  assert.deepEqual(sink.of("pastTokens"), [["claude", 470]]);
});

test("skips corrupt, oversized, and non-object lines and handles a final line without a newline", async (t) => {
  const oversized = JSON.stringify({ ...response("oversized", "oversized"), padding: "x".repeat(3_000_000) });
  const { sink } = await fixture(t, {
    "projects/invented/session.jsonl": `not json\nnull\n[]\n${oversized}\n${JSON.stringify(response())}`,
    "history.jsonl": `invalid\n${JSON.stringify({ display: "Synthetic prompt", timestamp: ms() })}`,
  });
  assert.equal(sink.of("response").length, 1);
  assert.equal(sink.of("prompt").length, 1);
});

test("ignores invalid numeric usage and malformed cache data without exposing contents", async (t) => {
  const { sink } = await fixture(t, {
    "projects/invented/session.jsonl": [response("one", "one", {
      input_tokens: -1, output_tokens: "100", cache_read_input_tokens: null, cache_creation_input_tokens: 5,
    })],
    "stats-cache.json": "broken synthetic cache",
  });
  assert.deepEqual(sink.of("response")[0][3], { input: 0, output: 0, cacheRead: 0, cacheWrite: 5 });
  assert.equal(sink.of("note").length, 1);
  assert.ok(!JSON.stringify(sink.of("note")).includes("broken synthetic cache"));
});

test("history alone is enough to find a config folder", async (t) => {
  const { result, sink } = await fixture(t, { "history.jsonl": [{ display: "Synthetic prompt", timestamp: ms() }] });
  assert.deepEqual(result, { found: true });
  assert.equal(sink.of("prompt").length, 1);
});

test("does not count a deleted day's sessions twice when history.jsonl already names them", async (t) => {
  const { sink } = await fixture(t, {
    "history.jsonl": [
      { display: "Synthetic prompt", timestamp: ms(10), sessionId: "kept-in-history-a" },
      { display: "Another synthetic prompt", timestamp: ms(10), sessionId: "kept-in-history-b" },
      { display: "A third synthetic prompt", timestamp: ms(10), sessionId: "kept-in-history-a" },
    ],
    "stats-cache.json": {
      firstSessionDate: stamp(1), lastComputedDate: "2026-01-11",
      modelUsage: {},
      dailyActivity: [{ date: "2026-01-10", sessionCount: 5, toolCallCount: 3 }, { date: "2026-01-11", sessionCount: 1, toolCallCount: 0 }],
    },
  });
  assert.deepEqual(sink.of("pastDay"), [
    ["claude", "2026-01-10", { sessions: 3, toolCalls: 3, tokens: 0 }],
    ["claude", "2026-01-11", { sessions: 1, toolCalls: 0, tokens: 0 }],
  ]);
});
