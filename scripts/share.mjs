import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DEFAULT_OUT } from "./lib/catalog.mjs";
import { loadShareData, renderSharePage, startShareServer, runCommand } from "./lib/share-server.mjs";

export function parseArgs(args) {
  const options = { outDir: DEFAULT_OUT, noOpen: false, static: false, foreground: false };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--out") {
      if (!args[i + 1] || args[i + 1].startsWith("--")) throw new Error("Pass an output folder after --out.");
      options.outDir = path.resolve(args[++i]);
    } else if (args[i] === "--no-open") options.noOpen = true;
    else if (args[i] === "--static") options.static = true;
    else if (args[i] === "--foreground") options.foreground = true;
    else throw new Error("Usage: node scripts/share.mjs [--out dir] [--no-open] [--static] [--foreground]");
  }
  if (options.static && options.foreground) throw new Error("Choose either --static or --foreground, not both.");
  return options;
}

async function openPage(url, run, platform) {
  if (platform === "darwin") await run("open", [url]);
  else if (platform === "win32") await run("cmd", ["/c", "start", "", url]);
  else await run("xdg-open", [url]);
}

export async function main(args = process.argv.slice(2), { run = runCommand, platform = process.platform, log = console.log, spawnProcess = spawn } = {}) {
  const options = parseArgs(args);
  const data = loadShareData(options.outDir);
  const staticFile = path.join(options.outDir, "share.html");
  await fsp.writeFile(staticFile, renderSharePage(data));
  let target = pathToFileURL(staticFile).href;
  if (!options.static) {
    if (options.foreground) {
      let publish;
      try {
        ({ publish } = await import("./lib/publish.mjs"));
      } catch (error) {
        publish = async () => { throw new Error(`scripts/lib/publish.mjs could not be loaded. Ask your agent to finish installing the publish command. ${error.code || ""}`.trim()); };
      }
      const helper = await startShareServer({ outDir: options.outDir, publish, run, platform });
      try {
        if (process.env.AW_SHARE_READY) {
          await fsp.writeFile(process.env.AW_SHARE_READY, JSON.stringify({ url: helper.url }), { mode: 0o600 });
        }
      } catch (error) { await helper.close(); throw error; }
      log(helper.url);
      log(path.join(options.outDir, "agent-wrapped.mp4"));
      log("The helper stops by itself after an hour without a request.");
      if (!options.noOpen) {
        try { await openPage(helper.url, run, platform); }
        catch { log(`Could not open the browser. Open ${helper.url} yourself.`); }
      }
      process.once("SIGTERM", () => { void helper.close(); });
      process.once("SIGINT", () => { void helper.close(); });
      return helper;
    }
    const readyDir = await fsp.mkdtemp(path.join(os.tmpdir(), "aw-share-"));
    const readyFile = path.join(readyDir, randomBytes(12).toString("hex") + ".json");
    const logFile = fs.openSync(path.join(options.outDir, "share.log"), "a", 0o600);
    let child;
    try {
      child = spawnProcess(process.execPath, [fileURLToPath(import.meta.url), "--out", options.outDir, "--foreground", "--no-open"], {
        detached: true, stdio: ["ignore", logFile, logFile], env: { ...process.env, AW_SHARE_READY: readyFile },
      });
      let failed = false;
      child.on("error", () => { failed = true; });
      child.on("exit", () => { failed = true; });
      child.unref();
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && !failed) {
        try {
          const ready = JSON.parse(await fsp.readFile(readyFile, "utf8"));
          const candidate = new URL(ready.url);
          if (candidate.protocol !== "http:" || candidate.hostname !== "127.0.0.1" || !candidate.port) throw new Error("Invalid helper address.");
          const response = await fetch(`${candidate.origin}/api/state`, { signal: AbortSignal.timeout(Math.max(1, Math.min(300, deadline - Date.now()))) });
          if (response.ok && (await response.json()).helper === true) {
            target = candidate.origin;
            break;
          }
        } catch {}
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      if (target.startsWith("file:")) {
        child.kill("SIGTERM");
        log("The local helper did not answer. Using share.html from disk instead.");
      } else {
        log("The helper stops by itself after an hour without a request.");
      }
    } finally {
      fs.closeSync(logFile);
      await fsp.rm(readyDir, { recursive: true, force: true });
    }
  }
  log(`Share page: ${target}`);
  log(`Video: ${path.join(options.outDir, "agent-wrapped.mp4")}`);
  if (!options.noOpen) {
    try { await openPage(target, run, platform); }
    catch { log(`Could not open the browser. Open ${target} yourself.`); }
  }
  return { url: target };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(error.message + "\n");
    process.exitCode = error.exitCode || 1;
  });
}
