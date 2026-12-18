import { fileURLToPath } from "node:url";
import path from "node:path";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const DEFAULT_OUT = path.join(ROOT, "out");
export const REPO = "github.com/felan-ai/agent-wrapped";

// The agents whose logs are read, in the order ties are broken.
export const AGENTS = {
  claude: { name: "Claude Code", color: "#E0703C" },
  codex: { name: "Codex", color: "#4C82FF" },
  opencode: { name: "opencode", color: "#E8B31A" },
  pi: { name: "pi", color: "#A07BFF" },
  felan: { name: "Felan", color: "#3FAE7C" },
};
export const AGENT_KEYS = Object.keys(AGENTS);
export const HUMAN = { name: "The human", color: "#F3EAD7" };

// The genres a screenplay can pick. film/trailer.js holds each one's look, motion and sound
// under the same id. fits is the guidance shown to the agent that writes the screenplay.
export const KITS = {
  heist: { label: "Heist", fits: "Several agents, many running at once, subagents sent out. A crew pulling a job." },
  thriller: { label: "Thriller", fits: "Late nights, long runs nobody watched, permission checks off. Something is working in the dark." },
  romcom: { label: "Rom-com", fits: "One agent got almost all the time, or the person kept leaving one agent for another." },
  documentary: { label: "Nature documentary", fits: "A steady daily habit: a long streak, regular hours, moderate numbers. The human observed in its habitat." },
  scifi: { label: "Sci-fi", fits: "Scale beyond reason: tens of billions of tokens, thousands of sessions or subagents." },
  sports: { label: "Sports movie", fits: "Streaks, marathons and endurance: long sessions, many active days, a late-season surge." },
};
export const KIT_IDS = Object.keys(KITS);

// Fixed lengths of the film's parts. The screenplay must fill exactly these slots.
export const SLOTS = { hookWords: 3, castMin: 2, castMax: 3, montage: 3, hush: 2, quotes: 2, card: 4 };
