#!/usr/bin/env node
// Renders the film: checks the screenplay, resolves it against the stats, and hands the
// result to HyperFrames. Writes film.json, agent-wrapped.mp4 and poster.jpg to the out folder.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { DEFAULT_OUT, KIT_IDS, ROOT } from "./lib/catalog.mjs";
import { fail, readJson, writeJson } from "./lib/util.mjs";

// Pinned so a new HyperFrames release cannot change how the film looks.
const HYPERFRAMES = "hyperframes@0.10.46";
const MIN_NODE = [22, 19];
const FILM_DIR = path.join(ROOT, "film");
const SECONDS = 15;
// A frame of the title shot, after the tagline has come in. Used as the link preview image.
const POSTER_AT = 9.6;

function nodeIsRecent() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  return major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
}

function has(command) {
  return !spawnSync(command, ["-version"], { stdio: "ignore" }).error;
}

// On Windows npx is a .cmd file, which Node only starts through a shell. Arguments are
// quoted here because a shell would split a path with spaces.
function npx(args, options) {
  if (process.platform !== "win32") return spawnSync("npx", args, options);
  return spawnSync("npx.cmd", args.map((a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)), { ...options, shell: true });
}

function loadFilm(outDir, filmFile) {
  if (filmFile) {
    const film = readJson(filmFile);
    if (!KIT_IDS.includes(film.kit)) fail(`${filmFile}: "kit" must be one of ${KIT_IDS.join(", ")}.`);
    return film;
  }
  const need = (name, how) => {
    const file = path.join(outDir, name);
    if (!fs.existsSync(file)) fail(`Missing ${file}. ${how}`, 2);
    try {
      return readJson(file);
    } catch (error) {
      return fail(`${file} is not valid JSON: ${error.message}`, 2);
    }
  };
  const stats = need("stats.json", "Run: node scripts/collect.mjs");
  const screenplay = need("screenplay.json", "Write it from the facts in stats.json. AGENTS.md says how.");
  const privateFile = path.join(outDir, "private.json");
  const terms = fs.existsSync(privateFile) ? readJson(privateFile).terms || [] : [];
  return import("./lib/screenplay.mjs").then(({ validate, resolve }) => {
    const { ok, errors } = validate(screenplay, stats, terms);
    if (!ok) fail(errors.map((e) => `${e.path}: ${e.message}`).join("\n") + `\n\n${errors.length} problem(s) in the screenplay. Fix them and run this again.`);
    return resolve(screenplay, stats);
  });
}

export async function run({ argv = process.argv.slice(2), log = console.log } = {}) {
  const { values } = parseArgs({ args: argv, options: { out: { type: "string" }, film: { type: "string" } } });
  const outDir = path.resolve(values.out || DEFAULT_OUT);

  if (!nodeIsRecent()) fail(`Rendering needs Node ${MIN_NODE.join(".")} or newer. This is Node ${process.versions.node}.`, 2);
  if (!has("ffmpeg") || !has("ffprobe")) {
    fail("Rendering needs ffmpeg. Install it, then run this again.\n  macOS: brew install ffmpeg\n  Debian or Ubuntu: sudo apt install ffmpeg\n  Windows: winget install ffmpeg", 2);
  }

  const film = await loadFilm(outDir, values.film && path.resolve(values.film));
  fs.mkdirSync(outDir, { recursive: true });
  writeJson(path.join(outDir, "film.json"), film);

  const video = path.join(outDir, "agent-wrapped.mp4");
  const poster = path.join(outDir, "poster.jpg");
  const varsFile = path.join(outDir, ".film-vars.json");
  writeJson(varsFile, { film: JSON.stringify(film) });
  fs.rmSync(video, { force: true });

  log(`Rendering "${film.title.replace(/\|/g, " ")}" (${film.kitLabel}). The first run downloads a browser and can take a few minutes.`);
  const started = Date.now();
  const result = npx(["-y", HYPERFRAMES, "render", FILM_DIR, "--variables-file", varsFile, "--output", video, "--crf", "20", "--quiet"], {
    encoding: "utf8",
    env: { ...process.env, HYPERFRAMES_NO_TELEMETRY: "1", DO_NOT_TRACK: "1" },
    maxBuffer: 64 * 1024 * 1024,
  });
  fs.rmSync(varsFile, { force: true });
  if (result.error) fail(`Could not start npx: ${result.error.message}`, 2);
  if (result.status !== 0 || !fs.existsSync(video)) {
    const tail = `${result.stdout || ""}\n${result.stderr || ""}`.trim().split("\n").slice(-25).join("\n");
    fail(`HyperFrames did not produce a video.\n${tail}`);
  }

  const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "json", video], { encoding: "utf8" });
  const info = JSON.parse(probe.stdout || "{}");
  const duration = Number(info.format?.duration || 0);
  const kinds = (info.streams || []).map((s) => s.codec_type);
  if (Math.abs(duration - SECONDS) > 0.2) fail(`The video is ${duration.toFixed(1)} s long, expected ${SECONDS} s.`);
  if (!kinds.includes("audio")) fail("The video has no sound. Check that film/audio holds the .mp3 files.");

  spawnSync("ffmpeg", ["-v", "error", "-y", "-ss", String(POSTER_AT), "-i", video, "-frames:v", "1", "-q:v", "3", poster]);

  const megabytes = (fs.statSync(video).size / 1e6).toFixed(1);
  log(`Done in ${Math.round((Date.now() - started) / 1000)} s: ${video} (${megabytes} MB, ${duration.toFixed(1)} s, with sound)`);
  log("Next: node scripts/share.mjs");
  return { video, poster, film };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run();
