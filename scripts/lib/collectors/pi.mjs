import os from "node:os";
import path from "node:path";
import { collectSessions } from "./pi-format.mjs";

export const key = "pi";

export async function collect({ home = os.homedir(), sink, env = process.env }) {
  let agentDir = env.PI_CODING_AGENT_DIR || path.join(home, ".pi", "agent");
  if (agentDir === "~") agentDir = home;
  else if (agentDir.startsWith("~/") || agentDir.startsWith("~\\")) agentDir = path.join(home, agentDir.slice(2));
  // Felan is built on pi and points this variable at its own folder for its own process.
  // Run from inside Felan, it names the sessions felan.mjs already reads, not pi's.
  if (path.resolve(agentDir) === path.resolve(home, ".felan")) agentDir = path.join(home, ".pi", "agent");
  return collectSessions({ agent: key, dir: path.join(agentDir, "sessions"), sink });
}
