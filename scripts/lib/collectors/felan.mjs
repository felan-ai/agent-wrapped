import os from "node:os";
import path from "node:path";
import { collectSessions } from "./pi-format.mjs";

export const key = "felan";

export async function collect({ home = os.homedir(), sink }) {
  return collectSessions({ agent: key, dir: path.join(home, ".felan", "sessions"), sink });
}
