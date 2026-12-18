import test from "node:test";
import assert from "node:assert/strict";
import { compact, count, share, hour, minutes, label } from "../scripts/lib/format.mjs";
import { createAggregator } from "../scripts/lib/aggregate.mjs";

const ts = new Date(2026, 0, 2, 12).getTime();
const facts = (sink) => sink.finish({ now: new Date("2026-12-31T00:00:00Z") }).stats.facts;
const ids = (sink) => facts(sink).map((fact) => fact.id);

test("compact uses grouped small counts and the specified million and billion precision", () => {
  for (const [value, expected] of [
    [0, "0"], [1, "1"], [135000, "135,000"], [999999, "999,999"],
    [1000000, "1M"], [4500000, "4.5M"], [44800000, "44.8M"], [612000000, "612M"],
    [99990000, "100M"], [1000000000, "1B"], [41300000000, "41.3B"],
    [100000000000, "100B"], [612600000000, "613B"],
  ]) assert.equal(compact(value), expected);
});

test("count, shares, hours, and minutes have stable plain text formats", () => {
  assert.equal(count(135000), "135,000");
  assert.equal(count(2.5), "2.5");
  for (const [value, expected] of [[0, "0%"], [1, "100%"], [0.755, "76%"], [0.004, "<1%"], [0.005, "1%"]]) {
    assert.equal(share(value), expected);
  }
  for (const [value, expected] of [[0, "12 AM"], [3, "3 AM"], [12, "12 PM"], [15, "3 PM"], [23, "11 PM"]]) {
    assert.equal(hour(value), expected);
  }
  for (const [value, expected] of [[0, "0m"], [47, "47m"], [60, "1h"], [540, "9h"], [552, "9h 12m"]]) {
    assert.equal(minutes(value), expected);
  }
});

test("every count label has its required singular and phrase labels stay unchanged", () => {
  const pairs = {
    sessions: "session", "active days": "active day", agents: "agent", projects: "project", prompts: "prompt",
    "tool calls": "tool call", "shell commands": "shell command", "files read": "file read", edits: "edit",
    searches: "search", "subagents sent out": "subagent sent out", compactions: "compaction",
    interruptions: "interruption", "failed tool calls": "failed tool call", "thank-yous": "thank-you",
    pleases: "please", "days in a row": "day in a row", "words per prompt": "word per prompt",
  };
  for (const [plural, singular] of Object.entries(pairs)) {
    assert.equal(label(plural, 1), singular);
    assert.equal(label(plural, 0), plural);
    assert.equal(label(plural, 2), plural);
  }
  for (const phrase of ["of the year", "prompts after midnight", "tokens in one day", "running at once", "peak hour", "tokens"]) {
    assert.equal(label(phrase, 1), phrase);
  }
});

test("empty input has only the required count and streak facts", () => {
  const sink = createAggregator({ year: 2026 });
  assert.deepEqual(ids(sink), ["sessions", "active_days", "agents", "longest_streak"]);
  for (const fact of facts(sink)) assert.equal(fact.value, 0);
});

test("prompt facts keep zero values and follow the spec order", () => {
  const sink = createAggregator({ year: 2026 });
  sink.prompt("pi", "one", ts, "hello");
  assert.deepEqual(ids(sink), [
    "sessions", "active_days", "agents", "prompts", "peak_hour", "night_prompts", "weekend_share",
    "median_prompt_words", "thank_yous", "pleases", "question_share", "prompts_per_day", "longest_streak",
    "pi.sessions", "pi.prompts", "pi.active_days",
  ]);
  const byId = Object.fromEntries(facts(sink).map((fact) => [fact.id, fact]));
  assert.equal(byId.thank_yous.value, 0);
  assert.equal(byId.pleases.value, 0);
  assert.equal(byId.question_share.display, "0%");
  assert.equal(byId.median_prompt_words.label, "word per prompt");
  assert.equal(byId["pi.sessions"].label, "session");
  assert.equal(byId.longest_streak.label, "day in a row");
});

test("tool kind facts, failures, compactions, and interruptions use sink counts and singular labels", () => {
  const sink = createAggregator({ year: 2026 });
  for (const name of ["mcp__test__bash", "read", "apply_patch", "grep", "Agent", "unclassified"]) sink.tool("claude", "one", ts, name);
  sink.pastDay("claude", "2026-01-02", { toolCalls: 10 });
  sink.toolFailed("claude", "one", ts);
  sink.compaction("claude", "one", ts);
  sink.interrupt("claude", "one", ts);
  const list = facts(sink);
  const byId = Object.fromEntries(list.map((fact) => [fact.id, fact]));
  assert.equal(byId.tool_calls.value, 16);
  for (const id of ["shell_commands", "files_read", "edits", "searches", "subagents", "failed_tool_calls", "compactions", "interruptions"]) {
    assert.equal(byId[id].value, 1);
  }
  assert.equal(byId.subagents.label, "subagent sent out");
  assert.equal(byId.failed_tool_calls.label, "failed tool call");
  assert.equal(byId.compactions.label, "compaction");
  assert.equal(byId.interruptions.label, "interruption");
  assert.deepEqual(list.slice(3, 12).map((fact) => fact.id), [
    "tool_calls", "shell_commands", "files_read", "edits", "searches", "subagents", "failed_tool_calls", "compactions", "interruptions",
  ]);
});

test("zero tool kinds and failures do not produce facts", () => {
  const sink = createAggregator({ year: 2026 });
  sink.tool("pi", "one", ts, "unclassified");
  const names = ids(sink);
  assert.ok(names.includes("tool_calls"));
  for (const id of ["shell_commands", "files_read", "edits", "searches", "subagents", "failed_tool_calls", "compactions", "interruptions", "max_parallel", "longest_solo_run", "unsupervised_share"]) {
    assert.ok(!names.includes(id));
  }
});

test("per-agent facts have the required order, agent key, and conditional fields", () => {
  const sink = createAggregator({ year: 2026 });
  sink.response("codex", "one", ts, { input: 100 });
  sink.prompt("codex", "one", ts, "Fix?");
  sink.tool("codex", "one", ts, "bash");
  sink.toolFailed("codex", "one", ts);
  sink.turn("felan", "two", ts);
  const list = facts(sink);
  const agentFacts = list.filter((fact) => fact.id.startsWith("codex."));
  assert.deepEqual(agentFacts.map((fact) => fact.id), [
    "codex.tokens", "codex.share", "codex.sessions", "codex.prompts", "codex.active_days", "codex.tool_calls", "codex.failed_tool_calls",
  ]);
  assert.ok(agentFacts.every((fact) => fact.agent === "codex"));
  assert.deepEqual(list.filter((fact) => fact.id.startsWith("felan.")).map((fact) => fact.id), ["felan.share", "felan.sessions", "felan.active_days"]);
});

test("the median keeps a half word and peak-hour ties choose the earliest hour", () => {
  const sink = createAggregator({ year: 2026 });
  sink.prompt("pi", "one", new Date(2026, 0, 2, 15).getTime(), "one two");
  sink.prompt("pi", "one", new Date(2026, 0, 2, 3).getTime(), "one two three");
  const list = facts(sink);
  assert.equal(list.find((fact) => fact.id === "median_prompt_words").value, 2.5);
  assert.equal(list.find((fact) => fact.id === "peak_hour").value, 3);
});
