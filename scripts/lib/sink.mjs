// The contract between the log collectors and the code that counts.
//
// A collector reads one agent's logs and reports what it finds by calling the methods
// below on a sink. It returns nothing else. Prompt text reaches prompt() and is reduced
// to counts there. Folder paths reach project() and stay on this machine.
//
//   session(agent, sessionId, info?)        One session exists. info.unsupervised is true when the
//                                           session ran with permission checks off, false when it
//                                           ran with them on, and absent when the logs do not say.
//   response(agent, sessionId, ts, tokens)  One model response, counted once. tokens is
//                                           { input, output, cacheRead, cacheWrite }. The collector
//                                           removes duplicates before calling.
//   prompt(agent, sessionId, ts, text)      One message a person typed. Also counts as a turn.
//   turn(agent, sessionId, ts)              A person spoke, without counting a prompt. For logs
//                                           whose prompts are counted from another file.
//   tool(agent, sessionId, ts, name)        One tool call, by the tool's name in the log.
//   toolFailed(agent, sessionId, ts)        One tool call that returned an error.
//   compaction(agent, sessionId, ts)        The agent compacted its context.
//   interrupt(agent, sessionId, ts)         The person stopped the agent mid-response.
//   project(agent, dir)                     A working folder the agent ran in.
//   pastDay(agent, date, counts)            A day whose transcripts are gone but whose totals
//                                           survive elsewhere. date is "YYYY-MM-DD" local time.
//                                           counts is { sessions, toolCalls, tokens }, each optional.
//   pastTokens(agent, tokens)               Tokens from deleted transcripts that no day can claim.
//   note(agent, text)                       A caveat to show next to this agent's numbers.
//
// agent is one of AGENT_KEYS in catalog.mjs. sessionId is any string that is stable within
// one agent. ts is epoch milliseconds. Collectors may report events from any year. The sink
// drops what falls outside the year it counts.

export const SINK_METHODS = [
  "session", "response", "prompt", "turn", "tool", "toolFailed", "compaction",
  "interrupt", "project", "pastDay", "pastTokens", "note",
];

// A sink that only writes down what it was told. Collector tests assert on calls.
export function recordingSink() {
  const calls = [];
  const sink = { calls, of: (method) => calls.filter((c) => c[0] === method).map((c) => c.slice(1)) };
  for (const method of SINK_METHODS) sink[method] = (...args) => { calls.push([method, ...args]); };
  return sink;
}

// Log timestamps come as ISO strings, epoch seconds or epoch milliseconds.
export function toMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value > 1e11 ? value : value * 1000;
  if (typeof value === "string" && value) {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}

const TOOL_KINDS = {
  shell: ["bash", "exec_command", "exec", "shell", "local_shell", "shell_command", "write_stdin", "js", "bashoutput", "killshell", "killbash"],
  read: ["read", "read_file", "view", "view_image", "ls", "list", "list_dir", "notebookread", "cat"],
  edit: ["edit", "write", "write_file", "multiedit", "apply_patch", "patch", "notebookedit", "str_replace_editor", "create_file"],
  search: ["grep", "glob", "find", "search", "tool_search", "toolsearch", "websearch", "web_search", "webfetch", "web_fetch", "fetch", "fetch_content"],
  subagent: ["task", "agent", "spawn_agent"],
};
const KIND_BY_NAME = new Map(Object.entries(TOOL_KINDS).flatMap(([kind, names]) => names.map((n) => [n, kind])));

// Tools reached through MCP are logged as mcp__server__tool. The last part names the tool.
export function toolKind(name) {
  const short = String(name || "").split("__").pop().toLowerCase();
  return KIND_BY_NAME.get(short) || "other";
}
