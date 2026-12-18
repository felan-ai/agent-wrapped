import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { createAggregator } from "../scripts/lib/aggregate.mjs";
import { SINK_METHODS } from "../scripts/lib/sink.mjs";

const now = new Date("2026-12-31T12:00:00Z");
const local = (month, day, hour = 12, minute = 0, year = 2026) => new Date(year, month - 1, day, hour, minute).getTime();
const finish = (sink, found = []) => sink.finish({ handle: "@invented", now, found });
const fact = (stats, id) => stats.facts.find((entry) => entry.id === id);
const keys = (value) => Object.keys(value).sort();

test("the sink and output have the shared contract's key sets", () => {
  const sink = createAggregator({ year: 2026 });
  for (const method of SINK_METHODS) assert.equal(typeof sink[method], "function");
  sink.prompt("claude", "one", local(1, 2), "Please fix it?");
  sink.response("claude", "one", local(1, 2), { input: 100 });
  const { stats } = finish(sink);
  const sample = JSON.parse(fs.readFileSync(new URL("./fixtures/stats.sample.json", import.meta.url), "utf8"));
  assert.deepEqual(keys(stats), keys(sample));
  assert.deepEqual(keys(stats.agents[0]), keys(sample.agents[0]));
  assert.deepEqual(keys(stats.totals), keys(sample.totals));
  assert.deepEqual(keys(stats.covers), keys(sample.covers));
  for (const entry of stats.facts) {
    assert.deepEqual(keys(entry), keys(sample.facts.find((item) => Boolean(item.agent) === Boolean(entry.agent))));
  }
  assert.equal(stats.generated_at, now.toISOString());
  assert.equal(stats.handle, "@invented");
  assert.equal(stats.schema, 1);
});

test("all timestamped events filter by the local year", () => {
  const sink = createAggregator({ year: 2026 });
  for (const year of [2025, 2027]) {
    const ts = local(12, 31, 23, 59, year);
    sink.response("claude", `old-${year}`, ts, { input: 900 });
    sink.prompt("claude", `old-${year}`, ts, "A synthetic prompt?");
    sink.turn("claude", `old-${year}`, ts);
    sink.tool("claude", `old-${year}`, ts, "bash");
    sink.toolFailed("claude", `old-${year}`, ts);
    sink.compaction("claude", `old-${year}`, ts);
    sink.interrupt("claude", `old-${year}`, ts);
    sink.pastDay("codex", `${year}-01-01`, { tokens: 900, sessions: 8, toolCalls: 9 });
  }
  sink.session("felan", "metadata-only", { unsupervised: true });
  sink.turn("claude", "first", local(1, 1, 0));
  sink.response("claude", "last", local(12, 31, 23, 59), { output: 1 });
  const { stats } = finish(sink, ["claude", "codex", "felan"]);
  assert.deepEqual(stats.agents.map((entry) => entry.key), ["claude"]);
  assert.equal(stats.totals.tokens, 1);
  assert.equal(stats.totals.sessions, 2);
  assert.equal(stats.totals.prompts, 0);
  assert.equal(stats.totals.tool_calls, 0);
  assert.deepEqual(stats.covers, { from: "2026-01-01", to: "2026-12-31", display: "Jan 1 to Dec 31" });
  assert.equal(fact(stats, "compactions"), undefined);
  assert.equal(fact(stats, "interruptions"), undefined);
});

test("local dates and hours use local getters rather than UTC", () => {
  const sink = createAggregator({ year: 2026 });
  const ts = local(1, 2, 0, 15);
  sink.prompt("pi", "local", ts, "A question?");
  const { stats } = finish(sink);
  assert.equal(stats.covers.from, "2026-01-02");
  assert.equal(fact(stats, "peak_hour").value, 0);
  assert.equal(fact(stats, "peak_hour").display, "12 AM");
});

test("local year boundaries differ from UTC in a non-UTC timezone", () => {
  const moduleUrl = new URL("../scripts/lib/aggregate.mjs", import.meta.url).href;
  const script = `
    import { createAggregator } from ${JSON.stringify(moduleUrl)};
    const sink = createAggregator({ year: 2026 });
    sink.prompt("pi", "before", Date.parse("2026-01-01T04:59:00Z"), "Outside the local year");
    sink.prompt("pi", "start", Date.parse("2026-01-01T05:00:00Z"), "Inside the local year");
    sink.response("pi", "end", Date.parse("2027-01-01T04:59:00Z"), { input: 1 });
    sink.response("pi", "after", Date.parse("2027-01-01T05:00:00Z"), { input: 900 });
    const { stats } = sink.finish();
    console.log(JSON.stringify({ covers: stats.covers, totals: stats.totals, hour: stats.facts.find((f) => f.id === "peak_hour").value }));
  `;
  const child = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
    env: { ...process.env, TZ: "America/New_York" }, encoding: "utf8",
  });
  assert.equal(child.status, 0);
  const result = JSON.parse(child.stdout);
  assert.equal(result.covers.from, "2026-01-01");
  assert.equal(result.covers.to, "2026-12-31");
  assert.equal(result.totals.prompts, 1);
  assert.equal(result.totals.tokens, 1);
  assert.equal(result.hour, 0);
});

test("tokens include every response component, dated estimates, and undated estimates", () => {
  const sink = createAggregator({ year: 2026 });
  sink.response("claude", "a", local(1, 2), { input: 10, output: 20, cacheRead: 30, cacheWrite: 40 });
  sink.response("claude", "a", local(1, 2), {});
  sink.pastDay("claude", "2026-01-02", { tokens: 50, sessions: 2, toolCalls: 4 });
  sink.pastDay("claude", "2026-01-03", { tokens: 25, sessions: 3 });
  sink.pastTokens("claude", 75);
  sink.response("codex", "a", local(1, 3), { input: 100 });
  sink.pastDay("codex", "2026-01-04", { tokens: 0 });
  sink.pastTokens("codex", 0);
  const { stats } = finish(sink);
  assert.equal(stats.agents[0].tokens, 250);
  assert.equal(stats.agents[0].tokens_estimated, true);
  assert.equal(stats.agents[0].sessions, 6);
  assert.equal(stats.agents[0].active_days, 2);
  assert.equal(stats.agents[0].tool_calls, 4);
  assert.equal(stats.agents[1].tokens_estimated, false);
  assert.equal(stats.totals.tokens, 350);
  assert.equal(stats.totals.sessions, 7);
  assert.equal(stats.totals.active_days, 3);
  assert.equal(fact(stats, "busiest_day_tokens").value, 150);
  assert.equal(fact(stats, "tool_calls"), undefined);
  assert.equal(fact(stats, "claude.tool_calls").value, 4);
});

test("shares and star boundaries use token totals and catalog tie order", () => {
  const sink = createAggregator({ year: 2026 });
  for (const [agent, tokens] of [["felan", 1], ["pi", 10], ["opencode", 50], ["codex", 200], ["claude", 739]]) {
    sink.response(agent, "one", local(2, 1), { input: tokens });
  }
  const { stats } = finish(sink);
  assert.deepEqual(stats.agents.map((entry) => entry.stars), [5, 4, 3, 2, 1]);
  assert.deepEqual(stats.agents.map((entry) => entry.share), [0.739, 0.2, 0.05, 0.01, 0.001]);
  assert.equal(fact(stats, "felan.share").display, "<1%");
  assert.equal(fact(stats, "top_agent_share").agent, "claude");
  const tied = createAggregator({ year: 2026 });
  for (const agent of ["felan", "codex", "claude"]) tied.response(agent, "one", local(2, 1), { output: 100 });
  assert.deepEqual(finish(tied).stats.agents.map((entry) => entry.key), ["claude", "codex", "felan"]);
  const half = createAggregator({ year: 2026 });
  half.pastTokens("claude", 1);
  half.pastTokens("codex", 1);
  assert.deepEqual(finish(half).stats.agents.map((entry) => entry.stars), [5, 5]);
});

test("a single token-free agent has zero share and five stars", () => {
  const sink = createAggregator({ year: 2026 });
  sink.tool("pi", "one", local(2, 1), "read");
  const { stats } = finish(sink);
  assert.equal(stats.agents[0].share, 0);
  assert.equal(stats.agents[0].stars, 5);
  assert.equal(fact(stats, "tokens"), undefined);
  assert.equal(fact(stats, "pi.share"), undefined);
});

test("injected content, slash commands, empty and oversized prompts leave no activity or turns", () => {
  const sink = createAggregator({ year: 2026 });
  for (const text of ["", " \n ", " <system>invented</system>", " [injected]", " {injected}", " /clear", "a".repeat(2001)]) {
    sink.prompt("claude", "ignored", local(1, 2), text);
  }
  assert.equal(finish(sink).stats.agents.length, 0);
  sink.response("codex", "one", local(1, 2, 3), {});
  sink.prompt("codex", "one", local(1, 2, 3, 2), "/ignored");
  sink.tool("codex", "one", local(1, 2, 3, 4), "read");
  sink.prompt("pi", "limit", local(1, 2), "a".repeat(2000));
  const { stats } = finish(sink);
  assert.equal(stats.totals.prompts, 1);
  assert.equal(fact(stats, "longest_solo_run").value, 4);
  assert.equal(fact(stats, "median_prompt_words").value, 1);
});

test("prompt features use trimmed text, Unicode words, local hours, and weekend dates", () => {
  const sink = createAggregator({ year: 2026 });
  sink.prompt("claude", "one", local(1, 3, 3), " Thanks, please fix this? ");
  sink.prompt("claude", "one", local(1, 3, 3, 1), "thank you!");
  sink.prompt("claude", "one", local(1, 5, 3), "THX pls");
  sink.prompt("claude", "one", local(1, 5, 4), "ty plz?");
  sink.prompt("claude", "one", local(1, 5, 5), "café isn't broken");
  sink.prompt("claude", "one", local(1, 5, 12), "123");
  const { stats } = finish(sink);
  assert.equal(stats.totals.prompts, 6);
  assert.equal(fact(stats, "peak_hour").value, 3);
  assert.equal(fact(stats, "night_prompts").value, 4);
  assert.equal(fact(stats, "weekend_share").value, 2 / 6);
  assert.equal(fact(stats, "median_prompt_words").value, 2);
  assert.equal(fact(stats, "thank_yous").value, 4);
  assert.equal(fact(stats, "pleases").value, 3);
  assert.equal(fact(stats, "question_share").value, 2 / 6);
  assert.equal(fact(stats, "prompts_per_day").value, 3);
});

test("streak uses the union of active dates and handles daylight saving changes", () => {
  const sink = createAggregator({ year: 2026 });
  for (const day of [6, 7, 8, 9]) sink.turn("claude", "one", local(3, day));
  sink.pastDay("pi", "2026-03-10", {});
  sink.pastDay("codex", "2026-03-10", {});
  sink.pastDay("codex", "2026-03-12", {});
  const { stats } = finish(sink);
  assert.equal(stats.totals.active_days, 6);
  assert.equal(fact(stats, "longest_streak").value, 5);
});

test("parallel responses count distinct agent and session pairs in fixed five minute buckets", () => {
  const sink = createAggregator({ year: 2026 });
  const start = Math.ceil(local(4, 1) / 300000) * 300000;
  sink.response("claude", "same", start, {});
  sink.response("claude", "same", start + 1000, {});
  sink.response("codex", "same", start + 299999, {});
  sink.response("claude", "other", start + 2000, {});
  sink.tool("pi", "tool-only", start + 3000, "bash");
  sink.response("felan", "next", start + 300000, {});
  assert.equal(fact(finish(sink).stats, "max_parallel").value, 3);
});

test("solo runs sort events, break at prompts or turns, and break at gaps over five minutes", () => {
  for (const method of ["prompt", "turn"]) {
    const sink = createAggregator({ year: 2026 });
    sink.tool("claude", "one", local(4, 1, 12, 8), "bash");
    sink.response("claude", "one", local(4, 1, 12, 0), {});
    sink.tool("claude", "one", local(4, 1, 12, 4), "read");
    sink[method]("claude", "one", local(4, 1, 12, 5), "Continue");
    assert.equal(fact(finish(sink).stats, "longest_solo_run").value, 4);
  }
  const sink = createAggregator({ year: 2026 });
  for (const minute of [0, 5, 11, 16, 21]) sink.tool("codex", "gap", local(4, 1, 12, minute), "read");
  sink.tool("codex", "other-session", local(4, 1, 12, 22), "read");
  assert.equal(fact(finish(sink).stats, "longest_solo_run").value, 10);
});

test("solo run minutes are floored and short runs are omitted", () => {
  const sink = createAggregator({ year: 2026 });
  const start = local(4, 1);
  sink.response("pi", "one", start, {});
  sink.tool("pi", "one", start + 59999, "read");
  assert.equal(fact(finish(sink).stats, "longest_solo_run"), undefined);
  sink.tool("pi", "one", start + 119999, "read");
  assert.equal(fact(finish(sink).stats, "longest_solo_run").value, 1);
});

test("permissions count only in-year sessions with explicit boolean metadata", () => {
  const sink = createAggregator({ year: 2026 });
  for (const [id, info] of [["off", true], ["on", false], ["unknown", undefined], ["invalid", "true"], ["old", true]]) {
    sink.session("claude", id, { unsupervised: info });
    sink.response("claude", id, local(1, 2, 12, 0, id === "old" ? 2025 : 2026), {});
  }
  sink.session("codex", "metadata-only", { unsupervised: true });
  assert.equal(fact(finish(sink).stats, "unsupervised_share").value, 0.5);
});

test("project basenames and username form unique sorted private terms and never enter public notes", () => {
  const sink = createAggregator({ year: 2026 });
  sink.project("claude", "/invented/Secret-Folder/");
  sink.project("codex", "/other/Secret-Folder");
  sink.project("codex", "C:\\invented\\Other-Place\\");
  for (const dir of ["/invented/abc", "/invented/claude", "/invented/Claude Code", "/invented/codex", "/invented/opencode", "/invented/felan"]) sink.project("pi", dir);
  sink.note("claude", "Missing Secret-Folder at /invented/Secret-Folder/log.json\nTry again.");
  sink.response("claude", "one", local(1, 2), {});
  const { stats, privateTerms } = finish(sink);
  assert.deepEqual(privateTerms, [...privateTerms].sort());
  assert.equal(privateTerms.filter((term) => term === "secret-folder").length, 1);
  assert.ok(privateTerms.includes("other-place"));
  const username = os.userInfo().username.toLowerCase();
  if (username.length >= 4 && !["claude", "claude code", "codex", "opencode", "felan"].includes(username)) assert.ok(privateTerms.includes(username));
  assert.ok(privateTerms.every((term) => term.length >= 4));
  for (const excluded of ["abc", "claude", "claude code", "codex", "opencode", "felan"]) assert.ok(!privateTerms.includes(excluded));
  const publicJson = JSON.stringify(stats).toLowerCase();
  assert.ok(!publicJson.includes("secret-folder"));
  assert.ok(!publicJson.includes("/invented"));
  assert.match(stats.notes[0], /^Claude Code: Missing \[private\]/);
  assert.equal(fact(stats, "projects").value, 9);
});

test("empty and undated activity preserve the output shape without invented dates", () => {
  const sink = createAggregator({ year: 2026 });
  assert.deepEqual(finish(sink).stats.covers, { from: null, to: null, display: "No dated activity" });
  sink.pastTokens("pi", 100);
  const { stats } = finish(sink);
  assert.equal(stats.agents[0].first_day, null);
  assert.equal(stats.agents[0].last_day, null);
  assert.equal(stats.totals.active_days, 0);
  assert.equal(fact(stats, "busiest_day_tokens"), undefined);
});

test("notes redact multiword project names and literal regular expression characters", () => {
  const sink = createAggregator({ year: 2026 });
  sink.project("pi", "/invented/Secret Folder");
  sink.project("pi", "/invented/project[a].test");
  sink.note("pi", "Missing /invented/Secret Folder/log and project[a].test");
  const text = finish(sink).stats.notes.join("\n");
  assert.ok(!text.includes("Secret"));
  assert.ok(!text.includes("Folder"));
  assert.ok(!text.includes("project[a].test"));
  assert.ok(!text.includes("/invented"));
});

test("invalid boundary data fails with collector guidance", () => {
  assert.throws(() => createAggregator({ year: "2026" }), /four-digit year/);
  const sink = createAggregator({ year: 2026 });
  assert.throws(() => sink.turn("unknown", "one", local(1, 1)), /catalog/);
  assert.throws(() => sink.turn("pi", 1, local(1, 1)), /Session ids/);
  assert.throws(() => sink.response("pi", "one", local(1, 1), { input: -1 }), /nonnegative/);
  assert.throws(() => sink.pastTokens("pi", Infinity), /nonnegative/);
  assert.throws(() => sink.pastDay("pi", "2026-02-30", {}), /valid YYYY-MM-DD/);
  assert.throws(() => sink.pastDay("pi", "2026-2-3", {}), /valid YYYY-MM-DD/);
  assert.throws(() => sink.project("pi", ""), /nonempty/);
  assert.throws(() => sink.prompt("pi", "one", local(1, 1), {}), /Prompt text/);
});

test("an event with no usable timestamp is dropped without failing the agent", () => {
  const sink = createAggregator({ year: 2026 });
  sink.response("pi", "one", local(3, 1), { input: 10 });
  for (const ts of [null, undefined, NaN, "2026-03-01"]) {
    sink.response("pi", "two", ts, { input: 1000 });
    sink.tool("pi", "two", ts, "bash");
    sink.prompt("pi", "two", ts, "A synthetic prompt");
    sink.turn("pi", "two", ts);
  }
  const { stats } = sink.finish({ now: local(12, 1) });
  assert.equal(stats.agents[0].tokens, 10);
  assert.equal(stats.agents[0].sessions, 1);
  assert.equal(stats.agents[0].prompts, 0);
});
