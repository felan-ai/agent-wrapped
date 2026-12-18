import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import * as zlib from "node:zlib";
import { pipeline } from "node:stream/promises";
import { toMs } from "../sink.mjs";

export const key = "codex";

async function* rollouts(dir) {
  for (const entry of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* rollouts(file);
    else if (entry.isFile() && /^rollout-.*\.jsonl(?:\.zst)?$/.test(entry.name)) yield file;
  }
}

function count(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function failed(output) {
  if (typeof output === "string") {
    try { return failed(JSON.parse(output)); } catch {}
    return [...output.matchAll(/^(?:Process exited with code\s+|Exit code:\s*)(-?\d+)\b/gim)].some((m) => Number(m[1]) !== 0);
  }
  if (!output || typeof output !== "object") return false;
  if (Array.isArray(output)) return output.some((part) => part?.type === "text" && failed(part.text));
  const code = output.exit_code ?? output.exitCode ?? output.metadata?.exit_code;
  return (typeof code === "number" && Number.isInteger(code) && code !== 0)
    || (typeof code === "string" && /^-?\d+$/.test(code) && Number(code) !== 0);
}

function fallbackText(payload) {
  if (!Array.isArray(payload.content)) return "";
  return payload.content.filter((part) => part?.type === "input_text" && typeof part.text === "string")
    .map((part) => part.text)
    .filter((text) => !/^\s*(?:<environment_context\b|<user_instructions\b|<permissions\b|<turn_aborted\b|<subagent_notification\b|<INSTRUCTIONS\b|# AGENTS\.md instructions)/i.test(text))
    .join("\n");
}

async function readRollout(file, sink, sessions) {
  let sessionId = path.basename(file).replace(/\.zst$/, "");
  const filePrompts = new Map();
  const input = fs.createReadStream(file);
  const compressed = file.endsWith(".zst");
  const stream = compressed ? zlib.createZstdDecompress() : input;
  let streamError = false;
  const done = compressed ? pipeline(input, stream).catch(() => { streamError = true; }) : Promise.resolve();
  try {
    for await (const line of readline.createInterface({ input: stream, crlfDelay: Infinity })) {
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (!row || typeof row !== "object" || !row.payload || typeof row.payload !== "object") continue;
      const payload = row.payload;
      const ts = toMs(row.timestamp);
      if (row.type === "session_meta" && typeof payload.id === "string" && payload.id) sessionId = payload.id;
      if (!["session_meta", "turn_context", "event_msg", "response_item", "compacted"].includes(row.type)) continue;
      if (!sessions.has(sessionId)) sessions.set(sessionId, { previous: null, calls: new Set(), failures: new Set(), responses: new Set(), prompts: new Set() });
      const state = sessions.get(sessionId);
      if (!filePrompts.has(sessionId)) filePrompts.set(sessionId, { items: [], events: [], fallback: [] });
      const prompts = filePrompts.get(sessionId);
      if (row.type === "turn_context") {
        if (typeof payload.cwd === "string" && payload.cwd) sink.project(key, payload.cwd);
        if (payload.approval_policy != null) {
          const unsupervised = payload.approval_policy === "never";
          state.unsupervised = state.unsupervised === undefined ? unsupervised : state.unsupervised && unsupervised;
        }
      }
      if (row.type === "event_msg" && payload.type === "token_count") {
        const total = payload.info?.total_token_usage;
        if (!total || typeof total.total_tokens !== "number" || !Number.isFinite(total.total_tokens) || total.total_tokens < 0) continue;
        const signature = JSON.stringify([ts, total.total_tokens, total.input_tokens, total.cached_input_tokens, total.output_tokens]);
        if (state.responses.has(signature)) continue;
        state.responses.add(signature);
        const previous = state.previous;
        if (total.total_tokens === previous?.total_tokens) continue;
        state.previous = total;
        // last_token_usage is the response's own usage. The running total cannot stand in for
        // it: a resumed or forked session starts its counter at the parent's total, and
        // counting that first value would add the parent's whole history again.
        const last = payload.info.last_token_usage;
        const grew = previous && total.total_tokens > previous.total_tokens;
        const usage = last && typeof last === "object"
          ? (field) => count(last[field])
          : (field) => Math.max(0, count(total[field]) - (grew ? count(previous[field]) : 0));
        const cached = usage("cached_input_tokens");
        sink.response(key, sessionId, ts, {
          input: Math.max(0, usage("input_tokens") - cached),
          output: usage("output_tokens"), cacheRead: cached, cacheWrite: 0,
        });
      }
      if (row.type === "event_msg" && payload.type === "turn_aborted") sink.interrupt(key, sessionId, ts);
      if (row.type === "compacted") sink.compaction(key, sessionId, ts);
      if (row.type === "event_msg" && payload.type === "user_message" && typeof payload.message === "string") {
        prompts.events.push([ts, payload.message]);
      }
      if (row.type === "event_msg" && payload.type === "item_completed" && payload.item?.type === "UserMessage") {
        const text = (Array.isArray(payload.item.content) ? payload.item.content : [])
          .filter((part) => typeof part?.text === "string").map((part) => part.text).join("\n");
        if (text.trim()) prompts.items.push([ts, text]);
      }
      if (row.type !== "response_item") continue;
      if (payload.type === "message" && payload.role === "user" && !row.metadata?.inherited_user_message) {
        const text = fallbackText(payload);
        if (text.trim()) prompts.fallback.push([ts, text]);
      }
      if (["function_call", "custom_tool_call", "local_shell_call"].includes(payload.type)) {
        const id = payload.call_id || payload.id;
        if (id && state.calls.has(id)) continue;
        if (id) state.calls.add(id);
        const name = payload.type === "local_shell_call" ? "shell" : payload.name;
        if (typeof name === "string" && name) sink.tool(key, sessionId, ts, name);
      }
      if (["function_call_output", "custom_tool_call_output", "local_shell_call_output"].includes(payload.type)) {
        const id = payload.call_id || payload.id;
        if (id && state.calls.has(id) && !state.failures.has(id) && failed(payload.output ?? payload)) {
          sink.toolFailed(key, sessionId, ts);
          state.failures.add(id);
        }
      }
    }
  } catch {
    streamError = true;
  } finally {
    input.destroy();
    if (compressed) stream.destroy();
    await done;
  }
  if (streamError) sink.note(key, "Some Codex logs could not be read. Check file access and compressed log integrity, then collect again.");
  for (const [id, prompts] of filePrompts) {
    // Completed user items exclude the injected instructions that also appear as response items.
    const source = prompts.items.length ? prompts.items : prompts.events.length ? prompts.events : prompts.fallback;
    const seen = sessions.get(id).prompts;
    for (const [ts, text] of source) {
      const signature = JSON.stringify([ts, text]);
      if (seen.has(signature)) continue;
      seen.add(signature);
      sink.prompt(key, id, ts, text);
    }
  }
}

export async function collect({ home, sink, env = process.env }) {
  const root = env.CODEX_HOME || path.join(home, ".codex");
  const dirs = [path.join(root, "sessions"), path.join(root, "archived_sessions")];
  const present = await Promise.all(dirs.map((dir) => fs.promises.stat(dir).then((s) => s.isDirectory()).catch(() => false)));
  if (!present.some(Boolean)) return { found: false };
  const files = new Map();
  for (const dir of dirs) {
    for await (const file of rollouts(dir)) {
      const name = path.basename(file).replace(/\.zst$/, "");
      if (!files.has(name) || !file.endsWith(".zst")) files.set(name, file);
    }
  }
  const sessions = new Map();
  let skipped = false;
  for (const file of [...files.values()].sort((a, b) => path.basename(a).localeCompare(path.basename(b)))) {
    if (file.endsWith(".zst") && typeof zlib.createZstdDecompress !== "function") { skipped = true; continue; }
    await readRollout(file, sink, sessions);
  }
  if (skipped) sink.note(key, "Compressed Codex logs need Node 22.19 or later. Upgrade Node and collect again.");
  for (const [id, { unsupervised }] of sessions) sink.session(key, id, unsupervised === undefined ? {} : { unsupervised });
  return { found: true };
}
