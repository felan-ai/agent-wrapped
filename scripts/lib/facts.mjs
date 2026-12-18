import { compact, count, share, hour, minutes, label } from "./format.mjs";

function longestStreak(days) {
  let longest = 0;
  let run = 0;
  let previous = null;
  for (const day of [...days].sort()) {
    const current = Date.parse(day + "T00:00:00Z") / 86400000;
    run = current === previous + 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
    previous = current;
  }
  return longest;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function buildFacts({ agents, totals, projects, prompts, tools, compactions, interruptions,
  days, dailyTokens, parallel, soloMinutes, permissions }) {
  const facts = [];
  function add(id, value, text, format = count, agent) {
    const fact = { id, value, display: format(value), label: label(text, value) };
    if (agent !== undefined) fact.agent = agent;
    facts.push(fact);
  }

  if (totals.tokens > 0) add("tokens", totals.tokens, "tokens", compact);
  add("sessions", totals.sessions, "sessions");
  add("active_days", totals.active_days, "active days");
  add("agents", totals.agents, "agents");
  if (projects > 0) add("projects", projects, "projects");
  if (totals.prompts > 0) {
    add("prompts", totals.prompts, "prompts");
    const peak = prompts.hours.indexOf(Math.max(...prompts.hours));
    add("peak_hour", peak, "peak hour", hour);
    add("night_prompts", prompts.night, "prompts after midnight");
    add("weekend_share", prompts.weekend / totals.prompts, "of prompts on weekends", share);
    add("median_prompt_words", median(prompts.words), "words per prompt");
    add("thank_yous", prompts.thanks, "thank-yous");
    add("pleases", prompts.pleases, "pleases");
    add("question_share", prompts.questions / totals.prompts, "of prompts were questions", share);
    add("prompts_per_day", Math.round(totals.prompts / totals.active_days), "prompts per active day");
  }
  if (tools.calls > 0) {
    add("tool_calls", totals.tool_calls, "tool calls");
    for (const [kind, id, text] of [
      ["shell", "shell_commands", "shell commands"],
      ["read", "files_read", "files read"],
      ["edit", "edits", "edits"],
      ["search", "searches", "searches"],
      ["subagent", "subagents", "subagents sent out"],
    ]) {
      if (tools.kinds[kind] > 0) add(id, tools.kinds[kind], text);
    }
    if (tools.failed > 0) add("failed_tool_calls", tools.failed, "failed tool calls");
  }
  if (compactions > 0) add("compactions", compactions, "compactions");
  if (interruptions > 0) add("interruptions", interruptions, "interruptions");
  add("longest_streak", longestStreak(days), "days in a row");
  let busiest = 0;
  for (const tokens of dailyTokens.values()) busiest = Math.max(busiest, tokens);
  if (busiest > 0) add("busiest_day_tokens", busiest, "tokens in one day", compact);
  if (parallel >= 2) add("max_parallel", parallel, "running at once");
  if (soloMinutes >= 1) add("longest_solo_run", soloMinutes, "longest run left alone", minutes);
  if (totals.tokens > 0) add("top_agent_share", agents[0].share, "of the year with one agent", share, agents[0].key);
  if (permissions.known > 0) {
    add("unsupervised_share", permissions.off / permissions.known, "of sessions with permission checks off", share);
  }
  for (const agent of agents) {
    const addAgent = (id, value, text, format = count) => add(`${agent.key}.${id}`, value, text, format, agent.key);
    if (agent.tokens > 0) addAgent("tokens", agent.tokens, "tokens", compact);
    if (totals.tokens > 0) addAgent("share", agent.share, "of the year", share);
    addAgent("sessions", agent.sessions, "sessions");
    if (agent.prompts > 0) addAgent("prompts", agent.prompts, "prompts");
    addAgent("active_days", agent.active_days, "active days");
    if (agent.tool_calls > 0) addAgent("tool_calls", agent.tool_calls, "tool calls");
    if (agent.failed_tool_calls > 0) addAgent("failed_tool_calls", agent.failed_tool_calls, "failed tool calls");
  }
  return facts;
}
