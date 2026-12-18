import fs from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { toMs } from "../sink.mjs";

export const key = "claude";

const MAX_LINE = 3_000_000;
const CACHE_FIELDS = ["inputTokens", "outputTokens", "cacheReadInputTokens", "cacheCreationInputTokens"];
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const count = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
const sum = (values) => values.reduce((total, value) => total + count(value), 0);

function dayOf(ts, year) {
  if (ts === null) return null;
  const date = new Date(ts);
  if (date.getFullYear() !== year) return null;
  return `${year}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function validDay(value, year) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value &&
    (year === undefined || date.getUTCFullYear() === year);
}

async function exists(file, directory = false) {
  try {
    const info = await stat(file);
    return directory ? info.isDirectory() : info.isFile();
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
    throw new Error("Could not inspect Claude Code logs. Check the config folder's read permissions.");
  }
}

async function* filesIn(folder) {
  let entries;
  try {
    entries = await readdir(folder, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return;
    throw new Error("Could not read Claude Code projects. Check the config folder's read permissions.");
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) yield* filesIn(file);
    else if (entry.isFile() && entry.name.endsWith(".jsonl")) yield file;
  }
}

async function* records(file) {
  let chunks = [];
  let size = 0;
  let oversized = false;
  function parse() {
    if (oversized || size === 0) return null;
    try {
      const value = JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
      return object(value) ? value : null;
    } catch {
      return null;
    }
  }
  try {
    for await (const chunk of fs.createReadStream(file)) {
      let start = 0;
      while (start < chunk.length) {
        const newline = chunk.indexOf(10, start);
        const end = newline === -1 ? chunk.length : newline;
        if (!oversized) {
          size += end - start;
          if (size > MAX_LINE) {
            oversized = true;
            chunks = [];
          } else chunks.push(chunk.subarray(start, end));
        }
        if (newline === -1) break;
        const value = parse();
        if (value) yield value;
        chunks = [];
        size = 0;
        oversized = false;
        start = newline + 1;
      }
    }
    const value = parse();
    if (value) yield value;
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw new Error("Could not read a Claude Code log. Check the config folder's read permissions and try again.");
  }
}

function sessionId(root, file) {
  const parts = path.relative(root, file).split(path.sep);
  const subagents = parts.lastIndexOf("subagents");
  return subagents > 0 ? parts[subagents - 1] : path.basename(file, ".jsonl");
}

function reportCompactions(sink, id, markers) {
  markers.sort((a, b) => (a.ts ?? Infinity) - (b.ts ?? Infinity));
  const boundaries = new Set(markers.filter((m) => m.boundary && m.uuid).map((m) => m.uuid));
  const seen = new Set();
  let pendingBoundary = false;
  for (const marker of markers) {
    if (marker.uuid && seen.has(marker.uuid)) continue;
    if (marker.uuid) seen.add(marker.uuid);
    if (marker.boundary) {
      sink.compaction(key, id, marker.ts);
      pendingBoundary = true;
    } else {
      if (!pendingBoundary && !boundaries.has(marker.parent)) sink.compaction(key, id, marker.ts);
      pendingBoundary = false;
    }
  }
}

async function reportCache(folder, year, sink, days, naive, deduped, historySessions) {
  let cache;
  try {
    cache = JSON.parse(await readFile(path.join(folder, "stats-cache.json"), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") sink.note(key, "The stats cache could not be read. Deleted transcripts are not included. Check the cache file and try again.");
    return;
  }
  if (!object(cache) || !validDay(cache.lastComputedDate)) {
    sink.note(key, "The stats cache has no valid last computed date. Deleted transcripts are not included. Check the cache file and try again.");
    return;
  }
  const naiveTotal = sum([...naive.values()]);
  const ratio = naiveTotal > 0 ? sum([...deduped.values()]) / naiveTotal : 0.47;
  const cachedDays = new Map();
  const cachedDay = (date) => {
    if (!cachedDays.has(date)) cachedDays.set(date, { sessions: 0, toolCalls: 0, tokens: 0 });
    return cachedDays.get(date);
  };
  for (const row of Array.isArray(cache.dailyActivity) ? cache.dailyActivity : []) {
    if (!object(row) || !validDay(row.date, year)) continue;
    const day = cachedDay(row.date);
    day.sessions += count(row.sessionCount);
    day.toolCalls += count(row.toolCallCount);
  }
  for (const row of Array.isArray(cache.dailyModelTokens) ? cache.dailyModelTokens : []) {
    if (!object(row) || !validDay(row.date, year)) continue;
    cachedDay(row.date).tokens += object(row.tokensByModel) ? sum(Object.values(row.tokensByModel)) : 0;
  }
  let cacheNaive;
  if (dayOf(toMs(cache.firstSessionDate), year)) {
    cacheNaive = object(cache.modelUsage) ? sum(Object.values(cache.modelUsage).filter(object)
      .map((usage) => sum(CACHE_FIELDS.map((field) => usage[field])))) : 0;
  } else {
    cacheNaive = sum([...cachedDays.values()].map((day) => day.tokens));
    sink.note(key, "The stats cache includes earlier years whose totals cannot be split by year. Daily totals are used for this year and may undercount deleted transcripts.");
  }
  const covered = sum([...naive].filter(([date]) => date <= cache.lastComputedDate).map(([, tokens]) => tokens));
  const estimate = Math.round(Math.max(0, cacheNaive - covered) * ratio);
  let dailyTokens = 0;
  let pastDays = 0;
  for (const [date, day] of [...cachedDays].sort(([a], [b]) => a.localeCompare(b))) {
    if (days.has(date)) continue;
    const tokens = Math.round(day.tokens * ratio);
    // Sessions that left prompts in history.jsonl are already counted under their own ids.
    const sessions = Math.max(0, day.sessions - (historySessions.get(date)?.size || 0));
    sink.pastDay(key, date, { sessions, toolCalls: day.toolCalls, tokens });
    dailyTokens += tokens;
    pastDays++;
  }
  sink.pastTokens(key, Math.max(0, estimate - dailyTokens));
  if (estimate > 0) {
    sink.note(key, `Transcripts for ${pastDays} earlier ${pastDays === 1 ? "day" : "days"} were deleted. Their tokens are an estimate from the stats cache, scaled by ${Number(ratio.toFixed(6))} to remove lines the cache counts twice.`);
  }
}

export async function collect({ home, year, sink, env = process.env }) {
  const folder = env.CLAUDE_CONFIG_DIR || path.join(home, ".claude");
  const projects = path.join(folder, "projects");
  const found = (await Promise.all([
    exists(projects, true), exists(path.join(folder, "history.jsonl")), exists(path.join(folder, "stats-cache.json")),
  ])).some(Boolean);
  if (!found) return { found: false };
  const sessions = new Map();
  const seenResponses = new Set();
  const seenProjects = new Set();
  const days = new Set();
  const naive = new Map();
  const deduped = new Map();
  function project(value) {
    if (typeof value !== "string" || !value || seenProjects.has(value)) return;
    seenProjects.add(value);
    sink.project(key, value);
  }
  for await (const file of filesIn(projects)) {
    const id = sessionId(projects, file);
    if (!sessions.has(id)) sessions.set(id, { modes: false, unsupervised: false, compactions: [] });
    const session = sessions.get(id);
    for await (const row of records(file)) {
      const ts = toMs(row.timestamp);
      const day = dayOf(ts, year);
      if (day) days.add(day);
      project(row.cwd);
      if (typeof row.permissionMode === "string" && row.permissionMode) {
        session.modes = true;
        session.unsupervised ||= row.permissionMode === "bypassPermissions" || row.permissionMode === "dontAsk";
      }
      const boundary = row.type === "system" && row.subtype === "compact_boundary";
      if (boundary || row.isCompactSummary === true) {
        session.compactions.push({ boundary, ts, uuid: row.uuid, parent: row.parentUuid });
      }
      const message = object(row.message) ? row.message : {};
      const content = Array.isArray(message.content) ? message.content.filter(object) : [];
      if (row.type === "assistant") {
        for (const block of content) {
          if (block.type === "tool_use" && typeof block.name === "string") sink.tool(key, id, ts, block.name);
        }
        const usage = object(message.usage) ? message.usage : {};
        const tokens = {
          input: count(usage.input_tokens), output: count(usage.output_tokens),
          cacheRead: count(usage.cache_read_input_tokens), cacheWrite: count(usage.cache_creation_input_tokens),
        };
        const total = sum(Object.values(tokens));
        if (!total) continue;
        if (day) naive.set(day, (naive.get(day) || 0) + total);
        const messageId = typeof message.id === "string" && message.id ? message.id : null;
        const requestId = typeof row.requestId === "string" && row.requestId ? row.requestId : null;
        if (messageId || requestId) {
          const responseId = JSON.stringify([messageId, requestId]);
          if (seenResponses.has(responseId)) continue;
          seenResponses.add(responseId);
        }
        sink.response(key, id, ts, tokens);
        if (day) deduped.set(day, (deduped.get(day) || 0) + total);
      } else if (row.type === "user") {
        for (const block of content) {
          if (block.type === "tool_result" && block.is_error === true) sink.toolFailed(key, id, ts);
        }
        if (row.isMeta || row.isSidechain || row.isCompactSummary || content.some((block) => block.type === "tool_result")) continue;
        const text = (typeof message.content === "string" ? message.content : content
          .filter((block) => block.type === "text" && typeof block.text === "string").map((block) => block.text).join("\n")).trim();
        if (text.startsWith("[Request interrupted by user")) sink.interrupt(key, id, ts);
        else if (text) sink.turn(key, id, ts);
      }
    }
  }
  for (const [id, session] of sessions) {
    if (session.modes) sink.session(key, id, { unsupervised: session.unsupervised });
    else sink.session(key, id);
    reportCompactions(sink, id, session.compactions);
  }
  const historySessions = new Map();
  for await (const row of records(path.join(folder, "history.jsonl"))) {
    if (typeof row.display === "string") {
      const id = typeof row.sessionId === "string" && row.sessionId ? row.sessionId : "history";
      const ts = toMs(row.timestamp);
      const day = dayOf(ts, year);
      if (day) {
        if (!historySessions.has(day)) historySessions.set(day, new Set());
        historySessions.get(day).add(id);
      }
      sink.prompt(key, id, ts, row.display);
    }
    project(row.project);
  }
  await reportCache(folder, year, sink, days, naive, deduped, historySessions);
  return { found: true };
}
