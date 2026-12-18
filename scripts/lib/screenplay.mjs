import { AGENTS, HUMAN, KIT_IDS, KITS, REPO, SLOTS } from "./catalog.mjs";

const KEYS = ["kit", "why", "hook", "cast", "montage", "hush", "title", "tagline", "quotes"];
const NUMBER_WORDS = ["two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
const NUMBER_PATTERN = /\d[\d,]*(?:\.\d+)?/g;
const CHARACTERS = /^[\p{L}\p{M}\p{Nd} .,!?'"\-:;%&/+#()\u2018\u2019\u201c\u201d\u2026]*$/u;
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const trim = (value) => typeof value === "string" ? value.trim() : value;

function numbers(stats) {
  const allowed = new Set([String(stats.year)]);
  for (const fact of stats.facts) {
    for (const number of fact.display.match(NUMBER_PATTERN) || []) allowed.add(number.replaceAll(",", ""));
    if (Number.isInteger(fact.value)) allowed.add(String(fact.value));
    if (fact.value >= 0 && fact.value <= 1) allowed.add(String(Math.round(fact.value * 100)));
  }
  return allowed;
}

function privatePattern(term) {
  const escaped = term.trim().replace(/[\s_-]+/g, " ").split(" ")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[ _-]+");
  return new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escaped}(?![\\p{L}\\p{M}\\p{N}])`, "iu");
}

export function validate(screenplay, stats, privateTerms = []) {
  const errors = [];
  const error = (path, message) => errors.push({ path, message });
  const result = () => ({ ok: errors.length === 0, errors });
  if (!record(screenplay)) {
    error("screenplay", "Write a JSON object with the screenplay fields.");
    return result();
  }
  if (!record(stats) || !Array.isArray(stats.agents) || !Array.isArray(stats.facts)
    || !stats.agents.every((agent) => record(agent) && typeof agent.key === "string" && Object.hasOwn(AGENTS, agent.key))
    || !stats.facts.every((fact) => record(fact) && typeof fact.id === "string" && typeof fact.display === "string" && typeof fact.label === "string" && Number.isFinite(fact.value))) {
    error("stats", "Recreate stats.json with node scripts/collect.mjs before checking the screenplay.");
    return result();
  }
  for (const key of KEYS) if (!Object.hasOwn(screenplay, key)) error(key, `Add the missing ${key} field.`);
  for (const key of Object.keys(screenplay)) if (!KEYS.includes(key)) error(key, `Remove the unknown ${key} field.`);

  const facts = new Set(stats.facts.map((fact) => fact.id));
  const globalFacts = new Set([...facts].filter((id) => !id.includes(".")));
  const agents = new Set(stats.agents.map((agent) => agent.key));
  const allowed = numbers(stats);
  const privatePatterns = Array.isArray(privateTerms)
    ? privateTerms.filter((term) => typeof term === "string" && term.trim()).map(privatePattern) : [];

  function written(value, path, min, max, title = false) {
    if (typeof value !== "string") {
      error(path, "Write a string.");
      return;
    }
    const text = value.trim();
    const length = [...text].length;
    if (length < min || length > max) error(path, `Use ${min} to ${max} characters after trimming spaces.`);
    if (!CHARACTERS.test(title ? text.replaceAll("|", "") : text)) {
      error(path, "Use letters, digits, spaces and permitted punctuation. Remove line breaks and other characters.");
    }
    for (const number of new Set((text.match(NUMBER_PATTERN) || []).map((value) => value.replaceAll(",", "")))) {
      if (!allowed.has(number)) error(path, `The number ${number} was not measured. Use a number from the facts list.`);
    }
    const words = text.toLowerCase().match(/[\p{L}\p{M}]+/gu) || [];
    for (const word of new Set(words)) {
      const index = NUMBER_WORDS.indexOf(word);
      if (index !== -1 && !allowed.has(String(index + 2))) {
        error(path, `The number ${word} was not measured. Use a number from the facts list.`);
      }
    }
    if (privatePatterns.some((pattern) => pattern.test(text))) {
      error(path, "This line names a project or folder. Rewrite it without that name.");
    }
  }

  function object(value, path) {
    if (record(value)) return true;
    error(path, "Use a JSON object.");
    return false;
  }

  function list(value, path, min, max = min) {
    if (!Array.isArray(value)) {
      error(path, "Use an array.");
      return [];
    }
    if (value.length < min || value.length > max) {
      error(path, min === max ? `Use exactly ${min} entries.` : `Use ${min} to ${max} entries.`);
    }
    return value;
  }

  function globalFact(value, path) {
    if (!globalFacts.has(trim(value))) error(path, "Choose a global fact ID from stats.facts, without a dot.");
  }

  if (Object.hasOwn(screenplay, "kit") && !KIT_IDS.includes(trim(screenplay.kit))) error("kit", `Choose one of ${KIT_IDS.join(", ")}.`);
  if (Object.hasOwn(screenplay, "why")) written(screenplay.why, "why", 10, 160);
  if (Object.hasOwn(screenplay, "hook") && object(screenplay.hook, "hook")) {
    globalFact(screenplay.hook.fact, "hook.fact");
    list(screenplay.hook.words, "hook.words", SLOTS.hookWords)
      .forEach((word, i) => written(word, `hook.words[${i}]`, 2, 18));
  }
  if (Object.hasOwn(screenplay, "cast")) {
    const cast = list(screenplay.cast, "cast", SLOTS.castMin, SLOTS.castMax);
    const seen = new Set();
    const chosenAgents = new Set();
    cast.forEach((entry, i) => {
      const path = `cast[${i}]`;
      if (!object(entry, path)) return;
      const agent = trim(entry.agent);
      if (agent !== "human" && !agents.has(agent)) error(`${path}.agent`, "Choose an agent key from stats.agents or human.");
      if (seen.has(agent)) error(`${path}.agent`, "Use each agent, including human, at most once in the cast.");
      seen.add(agent);
      if (agents.has(agent)) chosenAgents.add(agent);
      written(entry.role, `${path}.role`, 2, 22);
      if (Object.hasOwn(entry, "fact")) {
        const fact = trim(entry.fact);
        if (agent === "human") globalFact(fact, `${path}.fact`);
        else if (typeof agent !== "string" || typeof fact !== "string" || !facts.has(fact) || !fact.startsWith(`${agent}.`)) {
          error(`${path}.fact`, "Choose a fact ID belonging to this agent from stats.facts.");
        }
      }
    });
    if (agents.size >= 2 && chosenAgents.size < 2) error("cast", "Include at least two different agents from stats.agents.");
  }
  if (Object.hasOwn(screenplay, "montage")) {
    const seen = new Set();
    list(screenplay.montage, "montage", SLOTS.montage).forEach((value, i) => {
      const fact = trim(value);
      globalFact(fact, `montage[${i}]`);
      if (seen.has(fact)) error(`montage[${i}]`, "Choose different facts for each montage entry.");
      if (fact === trim(screenplay.hook?.fact)) error(`montage[${i}]`, "Choose a fact different from hook.fact.");
      seen.add(fact);
    });
  }
  if (Object.hasOwn(screenplay, "hush")) {
    list(screenplay.hush, "hush", SLOTS.hush).forEach((line, i) => written(line, `hush[${i}]`, 2, 30));
  }
  if (Object.hasOwn(screenplay, "title")) {
    written(screenplay.title, "title", 1, 25, true);
    if (typeof screenplay.title === "string") {
      const lines = screenplay.title.trim().split("|");
      if (lines.length > 2) error("title", "Use at most one | for a line break.");
      if (lines.some((line) => [...line].length < 1 || [...line].length > 14)) error("title", "Use 1 to 14 characters on each title line.");
      if ([...lines.join("")].length > 24) error("title", "Use at most 24 characters in total, without the |.");
    }
  }
  if (Object.hasOwn(screenplay, "tagline")) written(screenplay.tagline, "tagline", 8, 64);
  if (Object.hasOwn(screenplay, "quotes")) {
    const seen = new Set();
    list(screenplay.quotes, "quotes", SLOTS.quotes).forEach((quote, i) => {
      const path = `quotes[${i}]`;
      if (!object(quote, path)) return;
      const agent = trim(quote.agent);
      if (!agents.has(agent)) error(`${path}.agent`, "Choose an agent key from stats.agents, not human.");
      if (agents.size >= 2 && seen.has(agent)) error(`${path}.agent`, "Choose two different agents for the quotes.");
      seen.add(agent);
      written(quote.text, `${path}.text`, 8, 64);
    });
  }
  return result();
}

export function resolve(screenplay, stats) {
  const facts = new Map(stats.facts.map((fact) => [fact.id, fact]));
  const agents = new Map(stats.agents.map((agent) => [agent.key, agent]));
  const get = (id) => facts.get(trim(id));
  const stat = (fact) => `${fact.display} ${fact.label}`;
  const compact = (fact) => ({ big: fact.display, label: fact.label });
  const identity = (agent) => agent === "human" ? { name: stats.handle || HUMAN.name, color: HUMAN.color } : AGENTS[agent];
  const kit = screenplay.kit.trim();
  const hook = get(screenplay.hook.fact);
  return {
    schema: 1,
    year: stats.year,
    handle: stats.handle || "",
    covers: stats.covers.display,
    repo: REPO,
    kit,
    kitLabel: KITS[kit].label,
    why: screenplay.why.trim(),
    hook: { big: hook.display, unit: hook.label, words: screenplay.hook.words.map(trim) },
    cast: screenplay.cast.map((entry) => {
      const agent = entry.agent.trim();
      let chosen;
      if (entry.fact) chosen = stat(get(entry.fact));
      else if (agent === "human") chosen = stat(get("prompts") || get("sessions"));
      else {
        const tokens = get(`${agent}.tokens`);
        const sessions = stat(get(`${agent}.sessions`));
        chosen = tokens ? `${tokens.display} tokens · ${sessions}` : sessions;
      }
      return { agent, ...identity(agent), role: entry.role.trim(), stat: chosen };
    }),
    montage: screenplay.montage.map((id) => compact(get(id))),
    hush: screenplay.hush.map(trim),
    title: screenplay.title.trim(),
    tagline: screenplay.tagline.trim(),
    quotes: screenplay.quotes.map((quote) => {
      const agent = quote.agent.trim();
      return { agent, ...identity(agent), stars: agents.get(agent).stars, text: quote.text.trim() };
    }),
    card: ["tokens", "active_days", "peak_hour", "agents", "sessions", "prompts", "tool_calls"]
      .map(get).filter((fact) => fact && (fact.id !== "agents" || fact.value >= 2)).slice(0, SLOTS.card).map(compact),
  };
}
