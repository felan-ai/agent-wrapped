import path from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_OUT } from "./lib/catalog.mjs";
import { readJson } from "./lib/util.mjs";
import { resolve, validate } from "./lib/screenplay.mjs";

function preview(film, log) {
  log(`Genre: ${film.kitLabel}`);
  log(`Hook: ${film.hook.big} ${film.hook.unit}. ${film.hook.words.join(" ")}`);
  for (const entry of film.cast) log(`Cast: ${entry.name}, ${entry.role}. ${entry.stat}`);
  for (const entry of film.montage) log(`Montage: ${entry.big} ${entry.label}`);
  for (const line of film.hush) log(`Hush: ${line}`);
  log(`Title: ${film.title.replaceAll("|", " / ")}`);
  log(`Tagline: ${film.tagline}`);
  for (const quote of film.quotes) log(`Quote: ${quote.name}, ${quote.stars} ${quote.stars === 1 ? "star" : "stars"}. ${quote.text}`);
  log(`End card: ${film.year} ${film.handle} ${film.covers}`);
  for (const entry of film.card) log(`${entry.big} ${entry.label}`);
  log(film.repo);
}

export function run({ argv = process.argv.slice(2), log = console.log } = {}) {
  let out = DEFAULT_OUT;
  let screenplayFile;
  for (let i = 0; i < argv.length; i++) {
    const option = argv[i];
    if ((option !== "--out" && option !== "--screenplay") || typeof argv[i + 1] !== "string" || !argv[i + 1] || argv[i + 1].startsWith("--")) {
      log("Usage: node scripts/check.mjs [--out dir] [--screenplay file]");
      return 2;
    }
    if (option === "--out") out = path.resolve(argv[++i]);
    else screenplayFile = path.resolve(argv[++i]);
  }
  screenplayFile ||= path.join(out, "screenplay.json");
  const statsFile = path.join(out, "stats.json");
  const privateFile = path.join(out, "private.json");
  const collect = `node scripts/collect.mjs --out ${JSON.stringify(out)}`;
  let stats;
  let screenplay;
  let privateTerms = [];
  try {
    stats = readJson(statsFile);
    if (!stats || !Number.isInteger(stats.year) || !stats.covers || typeof stats.covers.display !== "string"
      || (stats.handle !== undefined && typeof stats.handle !== "string") || !Array.isArray(stats.agents) || !Array.isArray(stats.facts)) {
      throw new Error("Expected the stats contract.");
    }
  } catch {
    log(`${statsFile}: Cannot read valid stats. Create it with ${collect}.`);
    return 2;
  }
  try {
    privateTerms = readJson(privateFile).terms;
    if (!Array.isArray(privateTerms) || !privateTerms.every((term) => typeof term === "string")) throw new Error("Expected a terms array.");
  } catch (error) {
    if (error.code !== "ENOENT") {
      log(`${privateFile}: Cannot read valid private terms. Create it with ${collect}.`);
      return 2;
    }
  }
  try {
    screenplay = readJson(screenplayFile);
  } catch (error) {
    const detail = error instanceof SyntaxError ? ` ${error.message}` : "";
    log(`${screenplayFile}: Cannot read the screenplay.${detail} Write this JSON file from the facts in ${statsFile}, then run node scripts/check.mjs again.`);
    return 2;
  }
  const checked = validate(screenplay, stats, privateTerms);
  if (!checked.ok) {
    for (const error of checked.errors) log(`${error.path}: ${error.message}`);
    log(`${checked.errors.length} ${checked.errors.length === 1 ? "error" : "errors"}.`);
    return 1;
  }
  let film;
  try {
    film = resolve(screenplay, stats);
  } catch {
    log(`${statsFile}: Required facts are missing. Create it with ${collect}.`);
    return 2;
  }
  log("Screenplay OK");
  preview(film, log);
  log("Next: node scripts/render.mjs");
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = run();
}
