import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { AGENT_KEYS, DEFAULT_OUT } from "./lib/catalog.mjs";
import { createAggregator } from "./lib/aggregate.mjs";
import { compact, count } from "./lib/format.mjs";
import { writeJson } from "./lib/util.mjs";

function options(argv, home, now) {
  const result = {
    year: now.getFullYear() - (now.getMonth() < 2 ? 1 : 0), handle: null,
    out: DEFAULT_OUT, home,
  };
  const allowed = new Set(["--year", "--handle", "--out", "--home"]);
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (!allowed.has(flag)) throw new Error("Use only --year, --handle, --out, and --home.");
    if (typeof value !== "string" || !value.trim() || value.startsWith("--")) throw new Error(`Provide a value after ${flag}.`);
    if (flag === "--year") {
      if (!/^\d{4}$/.test(value) || Number(value) < 1000) throw new Error("Choose a four-digit year with --year.");
      result.year = Number(value);
    } else if (flag === "--handle") {
      const trimmed = value.trim();
      if (trimmed.toLowerCase() === "none") {
        result.handle = null;
      } else {
        const normalized = trimmed.startsWith("@") ? trimmed : `@${trimmed}`;
        if (normalized.length > 30 || !/^@[A-Za-z0-9_.-]+$/.test(normalized)) {
          throw new Error("Use --handle with at most 30 characters including @, using letters, numbers, underscores, dots, or hyphens, or use none.");
        }
        result.handle = normalized;
      }
    } else {
      result[flag.slice(2)] = path.resolve(value);
    }
  }
  return result;
}

async function loadCollectors() {
  return Promise.all(AGENT_KEYS.map(async (key) => {
    try {
      const module = await import(`./lib/collectors/${key}.mjs`);
      if (module.key !== key || typeof module.collect !== "function") throw new Error("Collector exports are invalid. Check its installation.");
      return module;
    } catch (error) {
      return { key, collect() { throw error; } };
    }
  }));
}

function errorMessage(error) {
  // Filesystem and JSON parse errors can include paths or prompt fragments.
  if (typeof error?.code === "string") return `read failed with ${error.code.replace(/[^A-Z0-9_]/g, "")}`;
  if (error instanceof SyntaxError) return "invalid log data";
  return error instanceof Error ? error.message : "unknown read error";
}

export async function run({ argv = [], collectors, home = os.homedir(), now = new Date(), log = console.log, env = process.env } = {}) {
  let config;
  try {
    const date = new Date(typeof now === "function" ? now() : now);
    if (Number.isNaN(date.getTime())) throw new Error("Use a valid current date.");
    config = options(argv, home, date);
    now = date;
  } catch (error) {
    log(error.message);
    return { code: 1 };
  }
  const sink = createAggregator({ year: config.year });
  const found = [];
  const available = collectors === undefined ? await loadCollectors() : collectors;
  const list = Array.isArray(available) ? available : Object.entries(available).map(([key, value]) => (
    typeof value === "function" ? { key, collect: value } : { ...value, key }
  ));
  for (const collector of list) {
    if (!AGENT_KEYS.includes(collector?.key)) continue;
    try {
      const result = await collector.collect({ home: config.home, year: config.year, sink, env });
      if (result?.found && !found.includes(collector.key)) found.push(collector.key);
    } catch (error) {
      sink.note(collector.key, `could not read its logs (${errorMessage(error)})`);
    }
  }
  const { stats, privateTerms } = sink.finish({ handle: config.handle, now, found });
  try {
    fs.mkdirSync(config.out, { recursive: true });
    writeJson(path.join(config.out, "private.json"), { terms: privateTerms });
    writeJson(path.join(config.out, "stats.json"), stats);
  } catch {
    log("Could not write the output files. Choose a writable directory with --out.");
    return { code: 1 };
  }
  if (stats.agents.length === 0) {
    for (const note of stats.notes) log(note);
    log(`No coding agent logs found for ${config.year}.`);
    return { code: 2, stats, privateTerms, found };
  }
  const table = (rows) => {
    const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => String(row[column]).length)));
    for (const row of rows) log("  " + row.map((cell, column) => String(cell).padEnd(widths[column])).join("  ").trimEnd());
  };
  log(`Agent Wrapped ${stats.year}, ${stats.covers.display}${stats.handle ? ` (${stats.handle})` : ""}`);
  log("\nAgents. stars is the rating each agent gives the person, computed from its share of the year.");
  table([["key", "name", "tokens", "sessions", "prompts", "active days", "stars"],
    ...stats.agents.map((a) => [a.key, a.name, compact(a.tokens), count(a.sessions), count(a.prompts), count(a.active_days), a.stars])]);
  log("\nFacts. The screenplay picks numbers by these ids and may only mention numbers shown here.");
  table(stats.facts.map((fact) => [fact.id, fact.display, fact.label]));
  if (stats.notes.length) {
    log("\nNotes");
    for (const note of stats.notes) log("  " + note);
  }
  log(`\nWrote ${path.join(config.out, "stats.json")}`);
  log("Next: write out/screenplay.json, then run: node scripts/check.mjs");
  return { code: 0, stats, privateTerms, found };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  run({ argv: process.argv.slice(2) }).then((result) => { process.exitCode = result.code; }).catch(() => {
    console.error("Collection failed. Check the collector installation and try again.");
    process.exitCode = 1;
  });
}
