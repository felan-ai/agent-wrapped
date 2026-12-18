import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { run } from "../scripts/collect.mjs";

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aw-collect-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, "out");
  const messages = [];
  return { dir, out, messages, log: (message) => messages.push(message) };
}

function successful(key = "claude") {
  return {
    key,
    async collect({ sink, year }) {
      const ts = new Date(year, 0, 2, 3).getTime();
      sink.session(key, "synthetic-session", { unsupervised: true });
      sink.project(key, "/invented/Hidden-Project");
      sink.prompt(key, "synthetic-session", ts, "Please repair this synthetic issue?");
      sink.response(key, "synthetic-session", ts, { input: 1000, output: 50 });
      return { found: true };
    },
  };
}

test("run writes the public and private contracts and prints all facts without private text", async (t) => {
  const { out, log, messages } = setup(t);
  const result = await run({ argv: ["--year", "2026", "--handle", " invented.user ", "--out", out],
    collectors: [successful()], now: new Date("2026-12-18T09:00:00Z"), log });
  assert.equal(result.code, 0);
  assert.deepEqual(result.found, ["claude"]);
  const stats = JSON.parse(fs.readFileSync(path.join(out, "stats.json"), "utf8"));
  const privateData = JSON.parse(fs.readFileSync(path.join(out, "private.json"), "utf8"));
  assert.deepEqual(stats, result.stats);
  assert.equal(stats.handle, "@invented.user");
  assert.equal(stats.totals.tokens, 1050);
  assert.ok(privateData.terms.includes("hidden-project"));
  assert.deepEqual(Object.keys(privateData), ["terms"]);
  const publicText = JSON.stringify(stats) + messages.join("\n");
  assert.ok(!publicText.toLowerCase().includes("hidden-project"));
  assert.ok(!publicText.includes("Please repair this synthetic issue"));
  assert.ok(!publicText.includes("/invented"));
  assert.ok(messages.some((message) => message.includes("Jan 2 to Jan 2")));
  const rows = messages.map((message) => message.trim().split(/\s{2,}/).join("|"));
  assert.ok(rows.includes("claude|Claude Code|1,050|1|1|1|5"));
  for (const fact of stats.facts) assert.ok(rows.includes(`${fact.id}|${fact.display}|${fact.label}`));
  assert.equal(messages.at(-1), "Next: write out/screenplay.json, then run: node scripts/check.mjs");
});

test("a throwing collector adds a note and does not stop another collector", async (t) => {
  const { out, log, messages } = setup(t);
  const result = await run({ argv: ["--year", "2026", "--out", out], now: new Date("2026-12-18T09:00:00Z"), log,
    collectors: [{ key: "codex", collect() { throw new Error("synthetic failure"); } }, successful()] });
  assert.equal(result.code, 0);
  assert.deepEqual(result.stats.notes, ["Codex: could not read its logs (synthetic failure)"]);
  assert.ok(messages.some((message) => message.trim() === result.stats.notes[0]));
  assert.equal(result.stats.totals.agents, 1);
});

test("filesystem failures and private project names stay out of public notes and output", async (t) => {
  const { out, log, messages } = setup(t);
  const result = await run({ argv: ["--year", "2026", "--out", out], log, collectors: [successful(),
    { key: "codex", collect() { throw Object.assign(new Error("cannot read /invented/Hidden-Project/log.json"), { code: "EACCES" }); } },
    { key: "pi", collect() { throw new Error("Hidden-Project at /invented/Hidden-Project/log.json"); } },
  ] });
  assert.equal(result.code, 0);
  assert.ok(result.stats.notes[0].includes("EACCES"));
  const publicText = JSON.stringify(result.stats) + messages.join("\n");
  assert.ok(!publicText.toLowerCase().includes("hidden-project"));
  assert.ok(!publicText.includes("/invented"));
});

test("JSON parse errors cannot copy prompt fragments into public notes", async (t) => {
  const { out, log, messages } = setup(t);
  const result = await run({ argv: ["--year", "2026", "--out", out], log,
    collectors: [successful(), { key: "codex", collect() { JSON.parse("Synthetic secret prompt fragment"); } }] });
  assert.equal(result.code, 0);
  assert.deepEqual(result.stats.notes, ["Codex: could not read its logs (invalid log data)"]);
  assert.ok(!JSON.stringify(result.stats).includes("Synthetic secret"));
  assert.ok(!messages.join("\n").includes("Synthetic secret"));
});

test("no in-year activity returns code 2 even when logs were found", async (t) => {
  const { out, log, messages } = setup(t);
  const result = await run({ argv: ["--year", "2026", "--out", out], log, collectors: [{ key: "pi", collect({ sink }) {
    sink.response("pi", "old", new Date(2025, 0, 2).getTime(), { input: 1 });
    return { found: true };
  } }] });
  assert.equal(result.code, 2);
  assert.deepEqual(result.found, ["pi"]);
  assert.equal(result.stats.totals.agents, 0);
  assert.ok(messages.includes("No coding agent logs found for 2026."));
  assert.ok(fs.existsSync(path.join(out, "stats.json")));
  assert.ok(fs.existsSync(path.join(out, "private.json")));
});

test("an injected empty collector list does not load installed collectors", async (t) => {
  const { out, log } = setup(t);
  const result = await run({ argv: ["--year", "2026", "--out", out], collectors: [], log });
  assert.equal(result.code, 2);
  assert.deepEqual(result.found, []);
  assert.deepEqual(result.stats.notes, []);
});

test("the default year switches after February", async (t) => {
  const { out, log } = setup(t);
  for (const [month, expected] of [[0, 2025], [1, 2025], [2, 2026], [11, 2026]]) {
    let received;
    const result = await run({ argv: ["--out", out], log, now: new Date(2026, month, 15), collectors: [{ key: "pi", collect({ year }) {
      received = year;
      return { found: false };
    } }] });
    assert.equal(result.code, 2);
    assert.equal(received, expected);
    assert.equal(result.stats.year, expected);
  }
});

test("handle normalization accepts allowed characters and none", async (t) => {
  const { out, log } = setup(t);
  for (const [input, expected] of [["@test-name_1.x", "@test-name_1.x"], ["  none  ", null], ["NONE", null], ["a".repeat(29), "@" + "a".repeat(29)]]) {
    const result = await run({ argv: ["--handle", input, "--year", "2026", "--out", out], log, collectors: [successful()] });
    assert.equal(result.code, 0);
    assert.equal(result.stats.handle, expected);
  }
  const absent = await run({ argv: ["--year", "2026", "--out", out], log, collectors: [successful()] });
  assert.equal(absent.stats.handle, null);
});

test("bad handles fail before reading collectors or writing files", async (t) => {
  const { out, log, messages } = setup(t);
  let called = false;
  const collectors = [{ key: "pi", collect() { called = true; } }];
  for (const value of ["@", "bad name", "bad/name", "a".repeat(30), "@@name", "name!", "é", " "]) {
    const result = await run({ argv: ["--out", out, "--handle", value], log, collectors });
    assert.equal(result.code, 1);
  }
  assert.equal(called, false);
  assert.equal(fs.existsSync(out), false);
  assert.ok(messages.every((message) => !message.includes("bad/name")));
});

test("invalid flags, years, and missing values fail without collecting", async (t) => {
  const { out, log } = setup(t);
  for (const args of [["--unknown", "x"], ["--year"], ["--out", "--year"], ["--year", "20x6"], ["--year", "0000"], ["--year", "2026.5"], ["--year", "10000"]]) {
    const result = await run({ argv: ["--out", out, ...args], collectors: [], log });
    assert.equal(result.code, 1);
  }
  assert.equal(fs.existsSync(out), false);
});

test("home and environment injection reach collectors, with a CLI home override", async (t) => {
  const { dir, out, log } = setup(t);
  const env = { SYNTHETIC_OPTION: "yes" };
  const received = [];
  const collectors = { pi: ({ home, env: passedEnv, year }) => { received.push({ home, env: passedEnv, year }); return { found: true }; } };
  await run({ argv: ["--year", "2026", "--out", out], home: "synthetic-home", env, collectors, log });
  await run({ argv: ["--year", "2026", "--out", out, "--home", dir], home: "synthetic-home", env, collectors, log });
  assert.deepEqual(received, [{ home: "synthetic-home", env, year: 2026 }, { home: dir, env, year: 2026 }]);
});

test("an unwritable output target returns code 1 without printing filesystem paths", async (t) => {
  const { dir, log, messages } = setup(t);
  const file = path.join(dir, "regular-file");
  fs.writeFileSync(file, "synthetic");
  const result = await run({ argv: ["--year", "2026", "--out", path.join(file, "out")], collectors: [successful()], log });
  assert.equal(result.code, 1);
  assert.equal(messages.at(-1), "Could not write the output files. Choose a writable directory with --out.");
  assert.ok(!messages.join("\n").includes(dir));
});

test("the CLI imports synthetic modules, survives import failures, and sets process exit codes", (t) => {
  const { out } = setup(t);
  const url = new URL("../scripts/collect.mjs", import.meta.url).href;
  function invoke(activity, extra = []) {
    const script = `
      import { registerHooks } from "node:module";
      import { fileURLToPath } from "node:url";
      registerHooks({
        resolve(specifier, context, next) {
          if (specifier.startsWith("./lib/collectors/")) return { url: "synthetic:" + specifier.split("/").at(-1), shortCircuit: true };
          return next(specifier, context);
        },
        load(url, context, next) {
          if (!url.startsWith("synthetic:")) return next(url, context);
          const key = url.slice(10, -4);
          if (key === "codex") throw Object.assign(new Error("synthetic missing module"), { code: "ERR_MODULE_NOT_FOUND" });
          let source;
          if (key === "pi") source = 'throw new Error("synthetic module evaluation failure");';
          else if (key === "opencode") source = 'export const key = "opencode";';
          else source = 'export const key = ' + JSON.stringify(key) + '; export function collect({ sink, year }) { '
            + (key === "claude" && ${JSON.stringify(activity)} ? 'sink.response(key, "synthetic", new Date(year, 0, 2).getTime(), { input: 5 });' : '')
            + 'return { found: true }; }';
          return { format: "module", source, shortCircuit: true };
        },
      });
      process.argv = [process.execPath, fileURLToPath(${JSON.stringify(url)}), "--year", "2026", "--out", ${JSON.stringify(out)}, ...${JSON.stringify(extra)}];
      await import(${JSON.stringify(url)});
    `;
    return spawnSync(process.execPath, ["--input-type=module", "--eval", script], { encoding: "utf8" });
  }
  const success = invoke(true);
  assert.equal(success.status, 0);
  const stats = JSON.parse(fs.readFileSync(path.join(out, "stats.json"), "utf8"));
  assert.equal(stats.totals.tokens, 5);
  assert.deepEqual(stats.agents.map((agent) => agent.key), ["claude"]);
  assert.equal(stats.notes.length, 3);
  assert.ok(stats.notes.some((note) => note.includes("ERR_MODULE_NOT_FOUND")));
  assert.ok(stats.notes.some((note) => note.includes("synthetic module evaluation failure")));
  assert.ok(success.stdout.includes("Next: write out/screenplay.json"));
  const empty = invoke(false);
  assert.equal(empty.status, 2);
  assert.ok(empty.stdout.includes("No coding agent logs found for 2026."));
  const invalid = invoke(true, ["--handle", "bad name"]);
  assert.equal(invalid.status, 1);
  assert.ok(!invalid.stdout.includes("synthetic module evaluation failure"));
});
