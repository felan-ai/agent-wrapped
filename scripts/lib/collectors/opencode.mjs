import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { toMs } from "../sink.mjs";

export const key = "opencode";
const require = createRequire(import.meta.url);

function sqlite() {
  const emit = process.emitWarning;
  process.emitWarning = function (warning, ...args) {
    if (args[0] === "ExperimentalWarning" && /SQLite/.test(String(warning))) return;
    return Reflect.apply(emit, this, [warning, ...args]);
  };
  try { return require("node:sqlite").DatabaseSync; } catch { return null; }
  finally { process.emitWarning = emit; }
}

function object(value) {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return null; }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function count(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function id(value, fallback) {
  return typeof value === "string" && value ? value : fallback;
}

function report(messages, parts, sink, sessionIds) {
  const byMessage = new Map();
  for (const part of parts) {
    if (!byMessage.has(part.messageId)) byMessage.set(part.messageId, []);
    byMessage.get(part.messageId).push(part);
  }
  for (const message of messages) {
    const { data, sessionId, ts } = message;
    sessionIds.add(sessionId);
    if (typeof data.path?.cwd === "string" && data.path.cwd) sink.project(key, data.path.cwd);
    if (data.role === "assistant") {
      const tokens = object(data.tokens);
      if (tokens) sink.response(key, sessionId, ts, {
        input: count(tokens.input), output: count(tokens.output),
        cacheRead: count(tokens.cache?.read), cacheWrite: count(tokens.cache?.write),
      });
    }
    const messageParts = byMessage.get(message.id) || [];
    if (data.role === "user") {
      const text = messageParts.filter((part) => part.data.type === "text" && !part.data.synthetic && !part.data.ignored && typeof part.data.text === "string")
        .map((part) => part.data.text).join("\n");
      if (text.trim()) sink.prompt(key, sessionId, ts, text);
    }
  }
  const times = new Map(messages.map((message) => [message.id, message.ts]));
  for (const part of parts) {
    const { data, sessionId } = part;
    if (!sessionId) continue;
    sessionIds.add(sessionId);
    const ts = part.ts ?? times.get(part.messageId) ?? null;
    if (data.type === "tool" && typeof data.tool === "string" && data.tool) {
      sink.tool(key, sessionId, ts, data.tool);
      if (data.state?.status === "error") sink.toolFailed(key, sessionId, ts);
    }
    if (data.type === "compaction") sink.compaction(key, sessionId, ts);
  }
}

function readDatabase(file, sink) {
  const DatabaseSync = sqlite();
  if (!DatabaseSync) {
    sink.note(key, "opencode logs need node:sqlite. Use Node 22.19 or later and collect again.");
    return;
  }
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
    const sessions = new Set();
    if (tables.has("session")) {
      const columns = new Set(db.prepare("PRAGMA table_info(session)").all().map((row) => row.name));
      const fields = ["id", "directory"].filter((field) => columns.has(field));
      if (fields.includes("id")) for (const row of db.prepare(`SELECT ${fields.join(", ")} FROM session`).iterate()) {
        if (typeof row.id === "string" && row.id) sessions.add(row.id);
        if (typeof row.directory === "string" && row.directory) sink.project(key, row.directory);
      }
    }
    const messages = [];
    if (tables.has("message")) for (const row of db.prepare("SELECT id, session_id, time_created, data FROM message ORDER BY time_created, id").iterate()) {
      const data = object(row.data);
      if (!data || typeof row.session_id !== "string" || !row.session_id) continue;
      messages.push({ id: row.id, sessionId: row.session_id, ts: toMs(data.time?.created) ?? toMs(row.time_created), data });
    }
    const parts = [];
    if (tables.has("part")) for (const row of db.prepare("SELECT id, message_id, session_id, time_created, data FROM part ORDER BY time_created, id").iterate()) {
      const data = object(row.data);
      if (!data || typeof row.session_id !== "string" || !row.session_id || typeof row.message_id !== "string" || !row.message_id) continue;
      parts.push({ id: row.id, messageId: row.message_id, sessionId: row.session_id, ts: toMs(data.state?.time?.start ?? data.time?.start) ?? toMs(row.time_created), data });
    }
    report(messages, parts, sink, sessions);
    for (const id of sessions) sink.session(key, id);
  } catch {
    sink.note(key, "Some opencode database records could not be read. Check database access and schema compatibility, then collect again.");
  } finally {
    db?.close();
  }
}

async function* jsonFiles(dir) {
  for (const entry of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* jsonFiles(file);
    else if (entry.isFile() && entry.name.endsWith(".json")) {
      let data;
      try { data = object(await fs.promises.readFile(file, "utf8")); } catch { continue; }
      if (data) yield { file, data };
    }
  }
}

async function readLegacy(root, sink) {
  const sessions = new Set();
  for await (const { file, data } of jsonFiles(path.join(root, "session"))) {
    sessions.add(id(data.id, path.basename(file, ".json")));
    if (typeof data.directory === "string" && data.directory) sink.project(key, data.directory);
  }
  const messages = [];
  for await (const { file, data } of jsonFiles(path.join(root, "message"))) {
    messages.push({ id: id(data.id, path.basename(file, ".json")), sessionId: id(data.sessionID, path.basename(path.dirname(file))), ts: toMs(data.time?.created), data });
  }
  const sessionByMessage = new Map(messages.map((message) => [message.id, message.sessionId]));
  const parts = [];
  for await (const { file, data } of jsonFiles(path.join(root, "part"))) {
    const messageId = id(data.messageID, path.basename(path.dirname(file)));
    parts.push({ id: id(data.id, path.basename(file, ".json")), messageId, sessionId: id(data.sessionID, sessionByMessage.get(messageId)), ts: toMs(data.state?.time?.start ?? data.time?.start), data });
  }
  report(messages, parts, sink, sessions);
  for (const id of sessions) sink.session(key, id);
}

export async function collect({ home, sink, env = process.env }) {
  const root = path.join(env.XDG_DATA_HOME || path.join(home, ".local", "share"), "opencode");
  if (!await fs.promises.stat(root).then((s) => s.isDirectory()).catch(() => false)) return { found: false };
  const file = path.join(root, "opencode.db");
  if (await fs.promises.stat(file).then((s) => s.isFile()).catch(() => false)) readDatabase(file, sink);
  else await readLegacy(path.join(root, "storage"), sink);
  return { found: true };
}
