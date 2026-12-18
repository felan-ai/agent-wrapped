import os from "node:os";
import path from "node:path";
import { AGENTS, AGENT_KEYS } from "./catalog.mjs";
import { toolKind } from "./sink.mjs";
import { buildFacts } from "./facts.mjs";

function amount(value = 0) {
  if (!Number.isSafeInteger(value) || value < 0) throw new TypeError("Counts must be nonnegative safe integers. Check the collector.");
  return value;
}

function dayOf(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function longestSolo(events) {
  let longest = 0;
  for (const entries of events.values()) {
    const sorted = [...entries].sort((a, b) => a.ts - b.ts || Number(b.turn) - Number(a.turn));
    let first = null;
    let last = null;
    for (const event of sorted) {
      if (event.turn) {
        first = null;
        last = null;
      } else {
        if (last === null || event.ts - last > 300000) first = event.ts;
        last = event.ts;
        longest = Math.max(longest, last - first);
      }
    }
  }
  return Math.floor(longest / 60000);
}

function safeNote(text, terms) {
  const pattern = [...terms].sort((a, b) => b.length - a.length)
    .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  let safe = text.replace(/[\u0000-\u001f\u007f]+/g, " ");
  if (pattern) safe = safe.replace(new RegExp(pattern, "gi"), "\u0000");
  safe = safe.replace(/(?:[A-Za-z]:[\\/]|\/|~[\\/])[^\s)\]"'<>]+/g, "[private path]");
  return safe.replaceAll("\u0000", "[private]");
}

export function createAggregator({ year }) {
  if (!Number.isInteger(year) || year < 1000 || year > 9999) throw new TypeError("Choose a four-digit year with --year.");
  const states = new Map();
  const projects = new Set();
  const terms = new Set();
  const notes = [];
  const days = new Set();
  const dailyTokens = new Map();
  const buckets = new Map();
  const events = new Map();
  const prompts = { hours: Array(24).fill(0), words: [], night: 0, weekend: 0, thanks: 0, pleases: 0, questions: 0 };
  const tools = { calls: 0, kinds: {}, failed: 0 };
  let compactions = 0;
  let interruptions = 0;

  function state(agent) {
    if (!AGENT_KEYS.includes(agent)) throw new TypeError("Unknown agent. Use a catalog agent key.");
    if (!states.has(agent)) states.set(agent, {
      tokens: 0, estimated: false, sessions: new Set(), info: new Map(), days: new Set(),
      pastSessions: 0, prompts: 0, toolCalls: 0, failed: 0, active: false,
    });
    return states.get(agent);
  }

  function event(agent, id, ts) {
    const agentState = state(agent);
    if (typeof id !== "string") throw new TypeError("Session ids must be strings. Check the collector.");
    // A log line with no usable timestamp cannot be placed in the year. It is dropped like
    // any other event outside the year, so one odd line does not cost an agent its whole count.
    if (typeof ts !== "number" || !Number.isFinite(ts) || Number.isNaN(new Date(ts).getTime())) return null;
    const date = new Date(ts);
    if (date.getFullYear() !== year) return null;
    const day = dayOf(date);
    agentState.active = true;
    agentState.sessions.add(id);
    agentState.days.add(day);
    days.add(day);
    return { agentState, date, day };
  }

  function record(agent, id, ts, turn) {
    const key = JSON.stringify([agent, id]);
    if (!events.has(key)) events.set(key, []);
    events.get(key).push({ ts, turn });
    return key;
  }

  function addDaily(day, tokens) {
    dailyTokens.set(day, (dailyTokens.get(day) || 0) + tokens);
  }

  const sink = {
    session(agent, id, info = {}) {
      const agentState = state(agent);
      if (typeof id !== "string") throw new TypeError("Session ids must be strings. Check the collector.");
      if (typeof info?.unsupervised === "boolean") agentState.info.set(id, info.unsupervised);
    },
    response(agent, id, ts, tokens = {}) {
      const data = event(agent, id, ts);
      if (!data) return;
      if (!tokens || typeof tokens !== "object") throw new TypeError("Response tokens must be an object. Check the collector.");
      const total = ["input", "output", "cacheRead", "cacheWrite"].reduce((sum, key) => sum + amount(tokens[key]), 0);
      data.agentState.tokens += total;
      addDaily(data.day, total);
      const key = record(agent, id, ts, false);
      const bucket = Math.floor(ts / 300000);
      if (!buckets.has(bucket)) buckets.set(bucket, new Set());
      buckets.get(bucket).add(key);
    },
    prompt(agent, id, ts, text) {
      if (typeof text !== "string") throw new TypeError("Prompt text must be a string. Check the collector.");
      const trimmed = text.trim();
      if (!trimmed || trimmed.length > 2000 || /^[<\[{/]/.test(trimmed)) return;
      const data = event(agent, id, ts);
      if (!data) return;
      data.agentState.prompts++;
      prompts.hours[data.date.getHours()]++;
      prompts.words.push((trimmed.match(/[\p{L}']+/gu) || []).length);
      if (/\b(thanks|thank you|thx|ty)\b/i.test(trimmed)) prompts.thanks++;
      if (/\b(please|pls|plz)\b/i.test(trimmed)) prompts.pleases++;
      if (trimmed.endsWith("?")) prompts.questions++;
      if (data.date.getHours() <= 4) prompts.night++;
      if ([0, 6].includes(data.date.getDay())) prompts.weekend++;
      record(agent, id, ts, true);
    },
    turn(agent, id, ts) {
      if (event(agent, id, ts)) record(agent, id, ts, true);
    },
    tool(agent, id, ts, name) {
      const data = event(agent, id, ts);
      if (!data) return;
      data.agentState.toolCalls++;
      tools.calls++;
      const kind = toolKind(name);
      tools.kinds[kind] = (tools.kinds[kind] || 0) + 1;
      record(agent, id, ts, false);
    },
    toolFailed(agent, id, ts) {
      const data = event(agent, id, ts);
      if (!data) return;
      data.agentState.failed++;
      tools.failed++;
    },
    compaction(agent, id, ts) {
      if (event(agent, id, ts)) compactions++;
    },
    interrupt(agent, id, ts) {
      if (event(agent, id, ts)) interruptions++;
    },
    project(agent, dir) {
      state(agent);
      if (typeof dir !== "string" || !dir.trim()) throw new TypeError("Project directories must be nonempty strings. Check the collector.");
      const normalized = (dir.includes("\\") ? path.win32 : path).normalize(dir).replace(/[\\/]+$/, "");
      projects.add(normalized);
      terms.add(path.win32.basename(normalized).toLowerCase());
    },
    pastDay(agent, day, counts = {}) {
      const agentState = state(agent);
      if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
        Number.isNaN(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) {
        throw new TypeError("Past dates must be valid YYYY-MM-DD dates. Check the collector.");
      }
      if (Number(day.slice(0, 4)) !== year) return;
      if (!counts || typeof counts !== "object") throw new TypeError("Past day counts must be an object. Check the collector.");
      const tokens = amount(counts.tokens);
      const sessions = amount(counts.sessions);
      const toolCalls = amount(counts.toolCalls);
      agentState.active = true;
      agentState.days.add(day);
      days.add(day);
      agentState.pastSessions += sessions;
      agentState.tokens += tokens;
      agentState.toolCalls += toolCalls;
      if (tokens > 0) agentState.estimated = true;
      addDaily(day, tokens);
    },
    pastTokens(agent, tokens) {
      const agentState = state(agent);
      const total = amount(tokens);
      if (total > 0) {
        agentState.active = true;
        agentState.tokens += total;
        agentState.estimated = true;
      }
    },
    note(agent, text) {
      state(agent);
      if (typeof text !== "string") throw new TypeError("Collector notes must be strings. Check the collector.");
      notes.push({ agent, text });
    },
    finish({ handle = null, now = new Date(), found = [] } = {}) {
      if (!Array.isArray(found) || found.some((agent) => !AGENT_KEYS.includes(agent))) {
        throw new TypeError("Found agents must use catalog keys. Check the collector.");
      }
      const generated = new Date(now);
      if (Number.isNaN(generated.getTime())) throw new TypeError("Use a valid generation date.");
      const active = AGENT_KEYS.filter((key) => states.get(key)?.active);
      const totalTokens = active.reduce((sum, key) => sum + states.get(key).tokens, 0);
      const agents = active.map((key) => {
        const data = states.get(key);
        const dates = [...data.days].sort();
        const share = totalTokens ? data.tokens / totalTokens : 0;
        return {
          key, name: AGENTS[key].name, tokens: data.tokens, tokens_estimated: data.estimated, share,
          sessions: data.sessions.size + data.pastSessions, prompts: data.prompts, active_days: data.days.size,
          tool_calls: data.toolCalls, failed_tool_calls: data.failed, first_day: dates[0] || null,
          last_day: dates.at(-1) || null,
          stars: active.length === 1 || share >= 0.5 ? 5 : share >= 0.2 ? 4 : share >= 0.05 ? 3 : share >= 0.01 ? 2 : 1,
        };
      }).sort((a, b) => b.tokens - a.tokens || AGENT_KEYS.indexOf(a.key) - AGENT_KEYS.indexOf(b.key));
      const totals = { tokens: totalTokens, sessions: 0, prompts: 0, active_days: days.size, tool_calls: 0, agents: agents.length };
      for (const agent of agents) {
        totals.sessions += agent.sessions;
        totals.prompts += agent.prompts;
        totals.tool_calls += agent.tool_calls;
      }
      const permissions = { known: 0, off: 0 };
      for (const key of active) {
        const data = states.get(key);
        for (const id of data.sessions) {
          if (!data.info.has(id)) continue;
          permissions.known++;
          if (data.info.get(id)) permissions.off++;
        }
      }
      let parallel = 0;
      for (const sessions of buckets.values()) parallel = Math.max(parallel, sessions.size);
      const facts = buildFacts({ agents, totals, projects: projects.size, prompts, tools, compactions, interruptions,
        days, dailyTokens, parallel, soloMinutes: longestSolo(events), permissions });
      const dates = [...days].sort();
      const from = dates[0] || null;
      const to = dates.at(-1) || null;
      const displayDate = (day) => new Date(day + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
      const covers = { from, to, display: from ? `${displayDate(from)} to ${displayDate(to)}` : "No dated activity" };
      try { terms.add(os.userInfo().username.toLowerCase()); } catch {}
      const excluded = new Set(AGENT_KEYS.concat(Object.values(AGENTS).map((agent) => agent.name.toLowerCase())));
      const privateTerms = [...terms].filter((term) => term.length >= 4 && !excluded.has(term)).sort();
      const stats = {
        schema: 1, year, generated_at: generated.toISOString(), covers, handle, agents, totals, facts,
        notes: notes.map(({ agent, text }) => `${AGENTS[agent].name}: ${safeNote(text, privateTerms)}`),
      };
      return { stats, privateTerms };
    },
  };
  return sink;
}
