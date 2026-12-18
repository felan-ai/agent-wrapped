import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AGENTS, HUMAN, KIT_IDS } from "../scripts/lib/catalog.mjs";
import { readJson, writeJson } from "../scripts/lib/util.mjs";
import { resolve, validate } from "../scripts/lib/screenplay.mjs";
import { run } from "../scripts/check.mjs";

const stats = readJson(new URL("./fixtures/stats.sample.json", import.meta.url));
const screenplay = readJson(new URL("./fixtures/screenplay.sample.json", import.meta.url));
const film = readJson(new URL("./fixtures/film.sample.json", import.meta.url));
const copy = (value) => structuredClone(value);

function broken(change, expectedPath, pattern, sourceStats = stats, terms = []) {
  const value = copy(screenplay);
  change(value);
  const result = validate(value, sourceStats, terms);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.path === expectedPath && (!pattern || pattern.test(error.message))), JSON.stringify(result));
  return result;
}

function accepts(change, sourceStats = stats, terms = []) {
  const value = copy(screenplay);
  change(value);
  assert.deepEqual(validate(value, sourceStats, terms), { ok: true, errors: [] });
}

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aw-screenplay-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  writeJson(path.join(dir, "stats.json"), stats);
  writeJson(path.join(dir, "screenplay.json"), screenplay);
  return dir;
}

function check(dir, extra = []) {
  const lines = [];
  const code = run({ argv: ["--out", dir, ...extra], log: (line) => lines.push(line) });
  return { code, text: lines.join("\n"), lines };
}

test("the fixture screenplay validates and resolves to the exact film contract", () => {
  assert.deepEqual(validate(screenplay, stats), { ok: true, errors: [] });
  assert.deepEqual(resolve(screenplay, stats), film);
});

test("top level fields are required and unknown fields name their key", () => {
  for (const key of Object.keys(screenplay)) broken((value) => { delete value[key]; }, key, new RegExp(key));
  broken((value) => { value.extra = true; }, "extra", /extra/);
});

test("kit must be a catalog ID", () => {
  broken((value) => { value.kit = "horror"; }, "kit");
  broken((value) => { value.kit = null; }, "kit");
  for (const kit of KIT_IDS) accepts((value) => { value.kit = kit; });
});

test("why uses 10 to 160 trimmed characters", () => {
  for (const length of [0, 9, 161]) broken((value) => { value.why = "x".repeat(length); }, "why");
  for (const length of [10, 160]) accepts((value) => { value.why = `  ${"x".repeat(length)}  `; });
});

test("hook fact must exist and be global", () => {
  for (const fact of ["absent", "claude.tokens", null]) broken((value) => { value.hook.fact = fact; }, "hook.fact");
});

test("hook has exactly three strings of 2 to 18 characters", () => {
  for (const words of [[], ["aa", "bb"], ["aa", "bb", "cc", "dd"]]) broken((value) => { value.hook.words = words; }, "hook.words");
  for (const word of ["a", "x".repeat(19), 3]) broken((value) => { value.hook.words[0] = word; }, "hook.words[0]");
  accepts((value) => { value.hook.words = ["aa", "x".repeat(18), "cc"]; });
});

test("cast has two or three distinct entries, including at most one human", () => {
  broken((value) => { value.cast = value.cast.slice(0, 1); }, "cast");
  broken((value) => { value.cast.push({ agent: "human", role: "The human" }); }, "cast");
  broken((value) => { value.cast[1].agent = "claude"; }, "cast[1].agent", /at most once/);
  broken((value) => { value.cast[0].agent = "human"; value.cast[1].agent = "human"; }, "cast[1].agent", /at most once/);
  accepts((value) => { value.cast.pop(); });
});

test("cast agents must be present in stats or human", () => {
  for (const agent of ["other", "felan", null, "toString"]) broken((value) => { value.cast[0].agent = agent; }, "cast[0].agent");
  accepts((value) => { value.cast[2] = { agent: "human", role: "The human" }; });
});

test("cast includes two measured agents when available", () => {
  broken((value) => { value.cast = [value.cast[0], { agent: "human", role: "The human" }]; }, "cast", /two different agents/);
});

test("cast roles use 2 to 22 characters", () => {
  for (const role of ["a", "x".repeat(23), null]) broken((value) => { value.cast[0].role = role; }, "cast[0].role");
  for (const role of ["aa", "x".repeat(22)]) accepts((value) => { value.cast[0].role = role; });
});

test("a chosen cast fact belongs to its agent, or is global for human", () => {
  for (const fact of ["tokens", "codex.tokens", "claude.absent", null]) broken((value) => { value.cast[0].fact = fact; }, "cast[0].fact");
  broken((value) => { value.cast[2] = { agent: "human", role: "The human", fact: "claude.tokens" }; }, "cast[2].fact");
  accepts((value) => { value.cast[0].fact = "claude.tokens"; value.cast[2] = { agent: "human", role: "The human", fact: "prompts" }; });
});

test("montage has exactly three existing global facts", () => {
  for (const montage of [[], ["peak_hour", "night_prompts"], ["peak_hour", "night_prompts", "sessions", "prompts"]]) broken((value) => { value.montage = montage; }, "montage");
  for (const fact of ["claude.tokens", "absent", null]) broken((value) => { value.montage[0] = fact; }, "montage[0]");
});

test("montage facts are distinct and never repeat the hook", () => {
  broken((value) => { value.montage[1] = value.montage[0]; }, "montage[1]", /different facts/);
  broken((value) => { value.montage[0] = value.hook.fact; }, "montage[0]", /hook.fact/);
});

test("hush has exactly two strings of 2 to 30 characters", () => {
  for (const hush of [[], ["aa"], ["aa", "bb", "cc"]]) broken((value) => { value.hush = hush; }, "hush");
  for (const line of ["a", "x".repeat(31), null]) broken((value) => { value.hush[0] = line; }, "hush[0]");
  accepts((value) => { value.hush = ["aa", "x".repeat(30)]; });
});

test("title permits one line break, 1 to 14 characters per line, and 24 total", () => {
  for (const title of ["", "|Night", "Night|", "a|b|c", "x".repeat(15), `${"x".repeat(13)}|${"x".repeat(12)}`]) broken((value) => { value.title = title; }, "title");
  for (const title of ["x", "x".repeat(14), `${"x".repeat(14)}|${"x".repeat(10)}`]) accepts((value) => { value.title = title; });
});

test("tagline uses 8 to 64 characters", () => {
  for (const length of [7, 65]) broken((value) => { value.tagline = "x".repeat(length); }, "tagline");
  for (const length of [8, 64]) accepts((value) => { value.tagline = "x".repeat(length); });
});

test("quotes has exactly two entries", () => {
  for (const length of [0, 1, 3]) broken((value) => { value.quotes = Array.from({ length }, () => value.quotes[0]); }, "quotes");
});

test("quote agents are measured agents, not human, and differ when possible", () => {
  for (const agent of ["human", "felan", "other", null]) broken((value) => { value.quotes[0].agent = agent; }, "quotes[0].agent");
  broken((value) => { value.quotes[1].agent = "claude"; }, "quotes[1].agent", /different agents/);
});

test("quote text uses 8 to 64 characters", () => {
  for (const text of ["x".repeat(7), "x".repeat(65), null]) broken((value) => { value.quotes[0].text = text; }, "quotes[0].text");
  for (const text of ["x".repeat(8), "x".repeat(64)]) accepts((value) => { value.quotes[0].text = text; });
});

test("one measured agent allows a human cast member and two quotes by that agent", () => {
  const one = copy(stats);
  one.agents = one.agents.slice(0, 1);
  accepts((value) => {
    value.cast = [value.cast[0], { agent: "human", role: "The human" }];
    value.quotes[1].agent = "claude";
  }, one);
});

test("written text accepts Unicode letters and the permitted punctuation", () => {
  accepts((value) => { value.tagline = `Café 世界 हिन्दी .,!?'"-:;%&/+#()‘’“”…`; });
});

test("all written fields reject forbidden characters and only title allows a pipe", () => {
  const changes = [
    ["why", (value, text) => { value.why = text; }],
    ["hook.words[0]", (value, text) => { value.hook.words[0] = text; }],
    ["cast[0].role", (value, text) => { value.cast[0].role = text; }],
    ["hush[0]", (value, text) => { value.hush[0] = text; }],
    ["title", (value, text) => { value.title = text; }],
    ["tagline", (value, text) => { value.tagline = text; }],
    ["quotes[0].text", (value, text) => { value.quotes[0].text = text; }],
  ];
  for (const [field, change] of changes) {
    for (const character of ["<", ">", "{", "}", "\\", "\n", "\t", "🙂", "_", "@", "="]) {
      broken((value) => change(value, `Night${character}shift`), field, /permitted punctuation/);
    }
    if (field !== "title") broken((value) => change(value, "Night|shift"), field, /permitted punctuation/);
  }
});

test("numbers permit digits, comma groups, decimals, times, percents, integers and year from facts", () => {
  for (const text of ["41.3B tokens", "9h 12m alone", "94% unsupervised", "2,410 sessions", "41300000000 tokens", "The year 2026", "Nine sessions", "Three agents", "One human, zero doubts, no pauses"]) {
    accepts((value) => { value.tagline = text; });
  }
});

test("whole percentages are rounded from values even when absent from display", () => {
  const measured = copy(stats);
  measured.facts.push({ id: "ratio", display: "a fraction", value: 0.665, label: "a ratio" });
  accepts((value) => { value.tagline = "67% completed"; }, measured);
});

test("unmeasured digits, decimals and number words name the number and give advice", () => {
  for (const [text, number] of [["99999 sessions", "99999"], ["41.4B tokens", "41.4"], ["Twenty sessions", "twenty"], ["95% completed", "95"]]) {
    broken((value) => { value.tagline = text; }, "tagline", new RegExp(`${number}.*number from the facts list`));
  }
  accepts((value) => { value.tagline = "Someone twentyish worked"; });
});

test("number checks apply to every written field", () => {
  const changes = [
    ["why", (value) => { value.why = "99999 nights"; }],
    ["hook.words[0]", (value) => { value.hook.words[0] = "99999 nights"; }],
    ["cast[0].role", (value) => { value.cast[0].role = "99999 nights"; }],
    ["hush[0]", (value) => { value.hush[0] = "99999 nights"; }],
    ["title", (value) => { value.title = "99999 nights"; }],
    ["tagline", (value) => { value.tagline = "99999 nights"; }],
    ["quotes[0].text", (value) => { value.quotes[0].text = "99999 nights"; }],
  ];
  for (const [field, change] of changes) broken(change, field, /99999.*facts list/);
});

test("private terms match case, spaces, hyphens and underscores without echoing the term", () => {
  for (const term of ["secret folder", "SECRET-FOLDER", "secret_folder"]) {
    for (const text of ["The Secret Folder waits", "The secret-folder waits", "The secret  folder waits"]) {
      const result = broken((value) => { value.tagline = text; }, "tagline", /project or folder.*Rewrite/, stats, [term]);
      assert.doesNotMatch(JSON.stringify(result), /secret/i);
    }
  }
  broken((value) => { value.tagline = "The secret_folder waits"; }, "tagline", /project or folder/, stats, ["secret-folder"]);
  broken((value) => { value.tagline = "The secret_folder_extra waits"; }, "tagline", /project or folder/, stats, ["secret-folder"]);
  broken((value) => { value.tagline = "The extra_secret_folder waits"; }, "tagline", /project or folder/, stats, ["secret-folder"]);
});

test("private terms use Unicode word boundaries and escape regex characters", () => {
  accepts((value) => { value.tagline = "Secret folderish waits"; }, stats, ["secret folder"]);
  accepts((value) => { value.tagline = "Resecret folder waits"; }, stats, ["secret folder"]);
  accepts((value) => { value.tagline = "夜secret folder夜 waits"; }, stats, ["secret folder"]);
  broken((value) => { value.tagline = "The (秘密) waits"; }, "tagline", /project or folder/, stats, ["秘密"]);
  broken((value) => { value.tagline = "The folder.test waits"; }, "tagline", /project or folder/, stats, ["folder.test"]);
  accepts((value) => { value.tagline = "The folderXtest waits"; }, stats, ["folder.test"]);
});

test("private terms are checked in every written field", () => {
  const changes = [
    ["why", (value) => { value.why = "Hidden project"; }],
    ["hook.words[0]", (value) => { value.hook.words[0] = "Hidden project"; }],
    ["cast[0].role", (value) => { value.cast[0].role = "Hidden project"; }],
    ["hush[0]", (value) => { value.hush[0] = "Hidden project"; }],
    ["title", (value) => { value.title = "Hidden project"; }],
    ["tagline", (value) => { value.tagline = "Hidden project"; }],
    ["quotes[0].text", (value) => { value.quotes[0].text = "Hidden project"; }],
  ];
  for (const [field, change] of changes) broken(change, field, /project or folder/, stats, ["hidden project"]);
});

test("wrong types report errors without throwing", () => {
  for (const value of [null, [], 42, "screenplay"]) assert.equal(validate(value, stats).ok, false);
  for (const key of Object.keys(screenplay)) {
    for (const value of [null, 42, true]) broken((entry) => { entry[key] = value; }, key);
  }
  broken((value) => { value.cast[0] = null; }, "cast[0]");
  broken((value) => { value.quotes[0] = null; }, "quotes[0]");
  for (const agent of [[], {}, { toString: null }]) {
    broken((value) => { value.cast[0].agent = agent; value.cast[0].fact = "claude.tokens"; }, "cast[0].agent");
    broken((value) => { value.quotes[0].agent = agent; }, "quotes[0].agent");
  }
  for (const value of [null, {}, { agents: [], facts: [null] }]) assert.equal(validate(screenplay, value).ok, false);
});

test("validation collects independent errors in one pass", () => {
  const value = copy(screenplay);
  value.kit = "unknown";
  value.why = "x";
  value.hook.fact = "absent";
  value.quotes[0].text = "99999 <nights>";
  const result = validate(value, stats);
  for (const field of ["kit", "why", "hook.fact", "quotes[0].text"]) assert.ok(result.errors.some((error) => error.path === field));
  assert.ok(result.errors.length >= 5);
});

test("resolve trims strings without mutating its inputs", () => {
  const value = copy(screenplay);
  for (const key of ["kit", "why", "title", "tagline"]) value[key] = `  ${value[key]}  `;
  value.hook.fact = ` ${value.hook.fact} `;
  value.hook.words = value.hook.words.map((text) => ` ${text} `);
  value.hush = value.hush.map((text) => ` ${text} `);
  value.montage = value.montage.map((text) => ` ${text} `);
  value.cast = value.cast.map((entry) => Object.fromEntries(Object.entries(entry).map(([key, text]) => [key, ` ${text} `])));
  value.quotes = value.quotes.map((entry) => ({ agent: ` ${entry.agent} `, text: ` ${entry.text} ` }));
  const before = copy(value);
  const beforeStats = copy(stats);
  assert.deepEqual(validate(value, stats), { ok: true, errors: [] });
  assert.deepEqual(resolve(value, stats), film);
  assert.deepEqual(value, before);
  assert.deepEqual(stats, beforeStats);
});

test("resolve cast defaults use tokens and sessions, or sessions without tokens", () => {
  const source = copy(stats);
  source.facts = source.facts.filter((fact) => fact.id !== "codex.tokens");
  const output = resolve(screenplay, source);
  assert.equal(output.cast[0].stat, "31.2B tokens · 2,104 sessions");
  assert.equal(output.cast[1].stat, "297 sessions");
  assert.equal(output.cast[2].stat, "9 sessions");
  assert.equal(output.cast[1].name, AGENTS.codex.name);
  assert.equal(output.cast[1].color, AGENTS.codex.color);
});

test("resolve human identity, chosen fact and prompt or session defaults", () => {
  const value = copy(screenplay);
  value.cast[2] = { agent: "human", role: "The human" };
  let output = resolve(value, stats);
  assert.deepEqual(output.cast[2], { agent: "human", name: stats.handle, color: HUMAN.color, role: "The human", stat: "10,561 prompts" });
  const source = copy(stats);
  delete source.handle;
  source.facts = source.facts.filter((fact) => fact.id !== "prompts");
  output = resolve(value, source);
  assert.equal(output.handle, "");
  assert.equal(output.cast[2].name, HUMAN.name);
  assert.equal(output.cast[2].stat, "2,410 sessions");
  value.cast[2].fact = "active_days";
  assert.equal(resolve(value, source).cast[2].stat, "287 active days");
});

test("end card picks available facts in order and omits fewer than two agents", () => {
  const source = copy(stats);
  source.facts = source.facts.filter((fact) => !["tokens", "active_days", "peak_hour"].includes(fact.id));
  source.facts.find((fact) => fact.id === "agents").value = 1;
  const value = copy(screenplay);
  value.hook.fact = "sessions";
  value.montage[0] = "prompts";
  assert.deepEqual(resolve(value, source).card, [
    { big: "2,410", label: "sessions" },
    { big: "10,561", label: "prompts" },
    { big: "135,000", label: "tool calls" },
  ]);
  const count = source.facts.find((fact) => fact.id === "agents");
  count.value = 2;
  count.display = "2";
  assert.deepEqual(resolve(value, source).card, [
    { big: "2", label: "agents" },
    { big: "2,410", label: "sessions" },
    { big: "10,561", label: "prompts" },
    { big: "135,000", label: "tool calls" },
  ]);
});

test("check succeeds without optional private.json and prints every film section", (t) => {
  const dir = folder(t);
  const result = check(dir);
  assert.equal(result.code, 0);
  assert.match(result.text, /^Screenplay OK\n/);
  for (const text of ["Genre: Thriller", "Hook: 41.3B tokens", "Cast: Claude Code", "Montage: 3 AM", "Hush: Nobody checked.", "Title: Unattended", "Tagline: It kept working.", "Quote: Claude Code, 5 stars", "End card: 2026 @nightshift", "287 active days", "github.com/felan-ai/agent-wrapped", "Next: node scripts/render.mjs"]) assert.ok(result.text.includes(text), text);
  assert.equal(result.lines.filter((line) => line.startsWith("Cast:")).length, 3);
  assert.equal(result.lines.filter((line) => line.startsWith("Montage:")).length, 3);
  assert.equal(result.lines.filter((line) => line.startsWith("Hush:")).length, 2);
  assert.equal(result.lines.filter((line) => line.startsWith("Quote:")).length, 2);
});

test("check reads an explicit screenplay path", (t) => {
  const dir = folder(t);
  fs.renameSync(path.join(dir, "screenplay.json"), path.join(dir, "chosen.json"));
  assert.equal(check(dir, ["--screenplay", path.join(dir, "chosen.json")]).code, 0);
});

test("check reports each validation error, the count, and code 1 without preview", (t) => {
  const dir = folder(t);
  const value = copy(screenplay);
  value.kit = "absent";
  value.why = "x";
  writeJson(path.join(dir, "screenplay.json"), value);
  const result = check(dir);
  assert.equal(result.code, 1);
  assert.match(result.text, /^kit: /);
  assert.match(result.text, /\nwhy: /);
  assert.match(result.text, /\n2 errors\.$/);
  assert.doesNotMatch(result.text, /Screenplay OK|Genre:|Next:/);
});

test("check loads private terms and never echoes a rejected line", (t) => {
  const dir = folder(t);
  writeJson(path.join(dir, "private.json"), { terms: ["nobody checked"] });
  const result = check(dir);
  assert.equal(result.code, 1);
  assert.match(result.text, /project or folder/);
  assert.doesNotMatch(result.text, /nobody checked/i);
});

test("check missing or unparsable stats returns code 2 with path and collect command", (t) => {
  const dir = folder(t);
  const file = path.join(dir, "stats.json");
  for (const contents of [null, "{", "null", "{}", '{"year":2026,"agents":[],"facts":[],"covers":{}}']) {
    if (contents === null) fs.rmSync(file);
    else fs.writeFileSync(file, contents);
    const result = check(dir);
    assert.equal(result.code, 2);
    assert.ok(result.text.includes(file));
    assert.match(result.text, /node scripts\/collect\.mjs/);
  }
});

test("check missing or malformed screenplay returns code 2 with path and next command", (t) => {
  const dir = folder(t);
  const file = path.join(dir, "screenplay.json");
  fs.rmSync(file);
  let result = check(dir);
  assert.equal(result.code, 2);
  assert.ok(result.text.includes(file));
  assert.match(result.text, /Write this JSON file.*node scripts\/check\.mjs/);
  fs.writeFileSync(file, "{");
  result = check(dir);
  assert.equal(result.code, 2);
  let message;
  try { JSON.parse("{"); } catch (error) { message = error.message; }
  assert.ok(result.text.includes(message));
});

test("check rejects unreadable or malformed optional private terms instead of skipping privacy", (t) => {
  const dir = folder(t);
  const file = path.join(dir, "private.json");
  for (const contents of ["{", "null", "{}", '{"terms":[3]}']) {
    fs.writeFileSync(file, contents);
    const result = check(dir);
    assert.equal(result.code, 2);
    assert.ok(result.text.includes(file));
    assert.match(result.text, /node scripts\/collect\.mjs/);
  }
  fs.rmSync(file);
  fs.mkdirSync(file);
  assert.equal(check(dir).code, 2);
});

test("check reports malformed stats facts and missing resolver prerequisites without a crash", (t) => {
  const dir = folder(t);
  const source = copy(stats);
  source.facts[0] = null;
  writeJson(path.join(dir, "stats.json"), source);
  assert.equal(check(dir).code, 1);
  source.facts = stats.facts.filter((fact) => fact.id !== "claude.sessions");
  writeJson(path.join(dir, "stats.json"), source);
  const result = check(dir);
  assert.equal(result.code, 2);
  assert.match(result.text, /Required facts are missing.*collect\.mjs/);
});

test("check rejects unknown flags, missing values and positional arguments", () => {
  for (const argv of [["--unknown"], ["--out"], ["--screenplay"], ["--out", "--screenplay", "file"], ["file"], ["--out", ""]]) {
    const lines = [];
    assert.equal(run({ argv, log: (line) => lines.push(line) }), 2);
    assert.match(lines.join("\n"), /Usage: node scripts\/check\.mjs/);
  }
});
