import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { toMs } from "../sink.mjs";

const MAX_LINE_BYTES = 3_000_000;
const READ_NOTE = "Some session logs could not be read. Check their read permissions and collect again.";

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value) {
  return typeof value === "string" && value.length > 0;
}

function parseLine(parts, size) {
  try {
    const row = JSON.parse(Buffer.concat(parts, size).toString("utf8"));
    return object(row) ? row : null;
  } catch {
    return null;
  }
}

async function* records(file, unreadable) {
  const stream = createReadStream(file);
  let parts = [];
  let size = 0;
  let oversized = false;
  try {
    for await (const chunk of stream) {
      let start = 0;
      while (start < chunk.length) {
        const newline = chunk.indexOf(10, start);
        const end = newline === -1 ? chunk.length : newline;
        size += end - start;
        if (size > MAX_LINE_BYTES) {
          oversized = true;
          parts = [];
        }
        if (!oversized) parts.push(chunk.subarray(start, end));
        if (newline !== -1) {
          if (!oversized && size) {
            const row = parseLine(parts, size);
            if (row) yield row;
          }
          parts = [];
          size = 0;
          oversized = false;
        }
        start = end + 1;
      }
    }
    if (!oversized && size) {
      const row = parseLine(parts, size);
      if (row) yield row;
    }
  } catch (error) {
    if (!["ENOENT", "ENOTDIR", "EACCES", "EPERM", "EISDIR"].includes(error.code)) {
      throw new Error("Could not read session logs. Check the session storage and collect again.");
    }
    unreadable();
  } finally {
    stream.destroy();
  }
}

async function sessionFiles(dir, unreadable) {
  const files = [];
  const folders = await readdir(dir, { withFileTypes: true });
  for (const folder of folders.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!folder.isDirectory()) continue;
    const parent = path.join(dir, folder.name);
    let entries;
    try {
      entries = await readdir(parent, { withFileTypes: true });
    } catch {
      unreadable();
      continue;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isFile() && entry.name.endsWith(".jsonl")) files.push(path.resolve(parent, entry.name));
    }
  }
  return files;
}

async function header(file, unreadable) {
  for await (const row of records(file, unreadable)) {
    if (row.type === "session") return row;
  }
  return {};
}

function rootSession(file, metadata) {
  let current = file;
  const seen = new Set();
  while (!seen.has(current)) {
    seen.add(current);
    const info = metadata.get(current);
    const parent = text(info.header.parentSession)
      ? path.resolve(path.dirname(current), info.header.parentSession) : null;
    if (!parent || !metadata.has(parent)) return info.id;
    current = parent;
  }
  return metadata.get(file).id;
}

function tokens(usage) {
  return Object.fromEntries(["input", "output", "cacheRead", "cacheWrite"].map((name) => {
    const value = usage?.[name];
    return [name, Number.isSafeInteger(value) && value >= 0 ? value : 0];
  }));
}

function promptText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((part) => object(part) && part.type === "text" && typeof part.text === "string")
    .map((part) => part.text).join(" ");
}

async function collectFile({ file, agent, sessionId, state, responses, sink, unreadable }) {
  let line = 0;
  for await (const row of records(file, unreadable)) {
    line++;
    const message = object(row.message) ? row.message : {};
    const ts = toMs(row.timestamp) ?? toMs(message.timestamp);
    if (ts === null) continue;
    if (row.type === "compaction") {
      sink.compaction(agent, sessionId, ts);
      continue;
    }
    if (row.type !== "message") continue;
    const entryId = text(row.id) ? row.id : `${file}:${line}`;
    if (message.role === "user") {
      sink.prompt(agent, sessionId, ts, promptText(message.content));
    } else if (message.role === "assistant") {
      const responseId = text(message.responseId) ? `response:${message.responseId}` : `entry:${sessionId}:${entryId}`;
      const usage = tokens(message.usage);
      if (Object.values(usage).some((value) => value > 0) && !responses.has(responseId)) {
        responses.add(responseId);
        sink.response(agent, sessionId, ts, usage);
      }
      if (message.stopReason === "aborted" && !state.interrupts.has(responseId)) {
        state.interrupts.add(responseId);
        sink.interrupt(agent, sessionId, ts);
      }
      if (!Array.isArray(message.content)) continue;
      for (const [index, part] of message.content.entries()) {
        if (!object(part) || part.type !== "toolCall" || !text(part.name)) continue;
        const id = text(part.id) ? `call:${part.id}` : `${responseId}:part:${index}`;
        if (state.tools.has(id)) continue;
        state.tools.add(id);
        if (!text(part.id)) state.pending.set(part.name, (state.pending.get(part.name) || 0) + 1);
        sink.tool(agent, sessionId, ts, part.name);
      }
    } else if (message.role === "toolResult") {
      const id = text(message.toolCallId) ? `call:${message.toolCallId}` : `result:${entryId}`;
      if (state.results.has(id)) continue;
      state.results.add(id);
      const pending = state.pending.get(message.toolName) || 0;
      if (!state.tools.has(id) && text(message.toolName)) {
        if (pending) state.pending.set(message.toolName, pending - 1);
        else sink.tool(agent, sessionId, ts, message.toolName);
        state.tools.add(id);
      }
      if (message.isError === true) sink.toolFailed(agent, sessionId, ts);
    }
  }
}

export async function collectSessions({ agent, dir, sink }) {
  let noted = false;
  const unreadable = () => {
    if (!noted) sink.note(agent, READ_NOTE);
    noted = true;
  };
  try {
    if (!(await stat(dir)).isDirectory()) return { found: false };
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(error.code)) return { found: false };
    unreadable();
    return { found: true };
  }
  let files;
  try {
    files = await sessionFiles(dir, unreadable);
  } catch {
    unreadable();
    return { found: true };
  }
  const metadata = new Map();
  for (const file of files) {
    const info = await header(file, unreadable);
    metadata.set(file, { header: info, id: text(info.id) ? info.id : path.basename(file) });
    if (text(info.cwd)) sink.project(agent, info.cwd);
  }
  const states = new Map();
  const responses = new Set();
  for (const file of files) {
    const sessionId = rootSession(file, metadata);
    if (!states.has(sessionId)) {
      sink.session(agent, sessionId);
      states.set(sessionId, { tools: new Set(), results: new Set(), interrupts: new Set(), pending: new Map() });
    }
    await collectFile({ file, agent, sessionId, state: states.get(sessionId), responses, sink, unreadable });
  }
  return { found: true };
}
