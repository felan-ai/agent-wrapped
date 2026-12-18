const grouped = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });

export function count(value) {
  return grouped.format(value);
}

export function compact(value) {
  const scale = value >= 1e9 ? 1e9 : value >= 1e6 ? 1e6 : null;
  if (!scale) return count(value);
  const scaled = value / scale;
  return scaled.toFixed(scaled >= 100 ? 0 : 1).replace(/\.0$/, "") + (scale === 1e9 ? "B" : "M");
}

export function share(value) {
  const rounded = Math.round(value * 100);
  return value > 0 && rounded === 0 ? "<1%" : `${rounded}%`;
}

export function hour(value) {
  return `${value % 12 || 12} ${value < 12 ? "AM" : "PM"}`;
}

export function minutes(value) {
  const hours = Math.floor(value / 60);
  const rest = value % 60;
  return hours ? `${hours}h${rest ? ` ${rest}m` : ""}` : `${rest}m`;
}

const SINGULAR = {
  sessions: "session",
  "active days": "active day",
  agents: "agent",
  projects: "project",
  prompts: "prompt",
  "tool calls": "tool call",
  "shell commands": "shell command",
  "files read": "file read",
  edits: "edit",
  searches: "search",
  "subagents sent out": "subagent sent out",
  compactions: "compaction",
  interruptions: "interruption",
  "failed tool calls": "failed tool call",
  "thank-yous": "thank-you",
  pleases: "please",
  "days in a row": "day in a row",
  "words per prompt": "word per prompt",
};

export function label(text, value) {
  return value === 1 ? SINGULAR[text] || text : text;
}
