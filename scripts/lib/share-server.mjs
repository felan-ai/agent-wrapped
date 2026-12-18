import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { ROOT } from "./catalog.mjs";
import { readJson } from "./util.mjs";
import { shareTextScript } from "./share-text.mjs";

const exec = promisify(execFile);
export const runCommand = (command, args) => exec(command, args, { timeout: 30000, maxBuffer: 1024 * 1024 });

function publicUrl(value) {
  if (typeof value !== "string") throw new Error("The public link is missing. Run node scripts/publish.mjs again.");
  let url;
  try { url = new URL(value); } catch {}
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("The public link must be an HTTP or HTTPS URL. Run node scripts/publish.mjs again.");
  }
  return value;
}

function readContract(file, message) {
  try { return readJson(file); }
  catch { throw new Error(message); }
}

export function readShare(outDir) {
  const file = path.join(outDir, "share.json");
  if (!fs.existsSync(file)) return null;
  const share = readContract(file, "Could not read share.json. Run node scripts/publish.mjs again.");
  if (!share || typeof share !== "object") throw new Error("Invalid share.json. Run node scripts/publish.mjs again.");
  return { url: publicUrl(share.url), repo: share.repo, published_at: share.published_at };
}

export function loadShareData(outDir) {
  outDir = path.resolve(outDir);
  const filmFile = path.join(outDir, "film.json");
  const videoFile = path.join(outDir, "agent-wrapped.mp4");
  for (const file of [filmFile, videoFile]) {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      const error = new Error("The film or video is missing. Run node scripts/render.mjs first.");
      error.exitCode = 2;
      throw error;
    }
  }
  const film = readContract(filmFile, "Could not read film.json. Run node scripts/render.mjs again.");
  if (!film || film.schema !== 1 || !Number.isInteger(film.year) || film.year < 1970 || film.year > 9999 ||
      ![film.title, film.kitLabel, film.why, film.repo].every((value) => typeof value === "string" && value.trim()) ||
      !/^[a-z0-9.-]+\/[a-z0-9._/-]+$/i.test(film.repo) || !Array.isArray(film.card) || film.card.length < 3 ||
      !film.card.slice(0, 3).every((card) => card && [card.big, card.label].every((value) => typeof value === "string"))) {
    throw new Error("Invalid film.json. Run node scripts/render.mjs again.");
  }
  return {
    film, video: "agent-wrapped.mp4", poster: fs.existsSync(path.join(outDir, "poster.jpg")) ? "poster.jpg" : null,
    share: readShare(outDir), token: null, helper: false,
  };
}

export function renderSharePage(data) {
  const template = fs.readFileSync(path.join(ROOT, "share", "page.html"), "utf8");
  return template.replace("/* aw-functions */", () => shareTextScript())
    .replace("<!-- aw-data -->", () => JSON.stringify(data).replace(/</g, "\\u003c"));
}

async function copyVideo(video, run, platform) {
  if (platform === "darwin") {
    const quoted = video.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r");
    await run("osascript", ["-e", `set the clipboard to (POSIX file "${quoted}")`]);
  } else if (platform === "win32") {
    await run("powershell", ["-NoProfile", "-Command", "Set-Clipboard", "-LiteralPath", `'${video.replace(/'/g, "''")}'`]);
  } else if (platform === "linux") {
    const uri = pathToFileURL(video).href + "\r\n";
    try {
      await run("wl-copy", ["--type", "text/uri-list", uri]);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      const temp = await fsp.mkdtemp(path.join(os.tmpdir(), "aw-clipboard-"));
      try {
        const file = path.join(temp, "uri-list");
        await fsp.writeFile(file, uri, { mode: 0o600 });
        await run("xclip", ["-selection", "clipboard", "-t", "text/uri-list", "-i", file]);
      } finally {
        await fsp.rm(temp, { recursive: true, force: true });
      }
    }
  } else {
    throw new Error("File clipboard is unavailable on this system. Drag the video in from its folder.");
  }
}

async function revealVideo(video, run, platform) {
  if (platform === "darwin") await run("open", ["-R", video]);
  else if (platform === "win32") await run("explorer.exe", [`/select,${video}`]);
  else if (platform === "linux") await run("xdg-open", [path.dirname(video)]);
  else throw new Error("Open the output folder to find agent-wrapped.mp4.");
}

export async function startShareServer({ outDir, port = 0, publish, run = runCommand, platform = process.platform, idleMs = 3600000 }) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Choose a port between 0 and 65535.");
  if (!Number.isFinite(idleMs) || idleMs <= 0) throw new Error("Choose a positive helper idle timeout.");
  outDir = path.resolve(outDir);
  const data = loadShareData(outDir);
  const video = path.join(outDir, "agent-wrapped.mp4");
  const token = randomBytes(32).toString("hex");
  let publishing = false;
  let timer;
  let url;
  let boundPort;
  let closed;
  const json = (res, code, body) => {
    res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  };
  const server = http.createServer(async (req, res) => {
    clearTimeout(timer);
    timer = setTimeout(() => { void close(); }, idleMs);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; media-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    if (![ `127.0.0.1:${boundPort}`, `localhost:${boundPort}` ].includes(req.headers.host)) {
      json(res, 403, { ok: false, error: "The helper only accepts its local address." });
      return;
    }
    if (req.method === "POST") {
      const provided = Buffer.from(req.headers["x-aw-token"] || "");
      const expected = Buffer.from(token);
      if (provided.length !== expected.length || !timingSafeEqual(provided, expected) ||
          (req.headers.origin !== undefined && req.headers.origin !== url)) {
        json(res, 403, { ok: false, error: "Reload the local share page and try again." });
        return;
      }
    }
    try {
      if (req.method === "GET" && req.url === "/") {
        data.share = readShare(outDir) || data.share;
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(renderSharePage({ ...data, video: "video.mp4", token, helper: true }));
      } else if (req.method === "GET" && req.url === "/api/state") {
        data.share = readShare(outDir) || data.share;
        json(res, 200, { share: data.share, helper: true });
      } else if (req.method === "GET" && ["/video.mp4", "/poster.jpg"].includes(req.url)) {
        const file = req.url === "/video.mp4" ? video : path.join(outDir, "poster.jpg");
        let stat;
        try { stat = await fsp.stat(file); } catch (error) {
          if (error.code !== "ENOENT") throw error;
          json(res, 404, { error: "The poster is not available." });
          return;
        }
        if (!stat.isFile()) { json(res, 404, { error: "File not found." }); return; }
        const type = req.url === "/video.mp4" ? "video/mp4" : "image/jpeg";
        let start = 0;
        let end = stat.size - 1;
        const range = req.headers.range;
        if (range) {
          const match = /^bytes=(\d*)-(\d*)$/.exec(range);
          if (match && (match[1] || match[2])) {
            start = match[1] ? Number(match[1]) : Math.max(0, stat.size - Number(match[2]));
            end = match[1] && match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
          }
          if (!match || (!match[1] && !match[2]) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= stat.size) {
            res.writeHead(416, { "Content-Range": `bytes */${stat.size}`, "Accept-Ranges": "bytes" });
            res.end();
            return;
          }
        }
        const headers = { "Content-Type": type, "Accept-Ranges": "bytes", "Content-Length": Math.max(0, end - start + 1) };
        if (range) headers["Content-Range"] = `bytes ${start}-${end}/${stat.size}`;
        res.writeHead(range ? 206 : 200, headers);
        if (!stat.size) { res.end(); return; }
        const stream = fs.createReadStream(file, { start, end });
        stream.on("error", () => res.destroy());
        res.on("close", () => stream.destroy());
        stream.pipe(res);
      } else if (req.method === "POST" && req.url === "/api/copy-video") {
        try { await copyVideo(video, run, platform); json(res, 200, { ok: true }); }
        catch (error) { json(res, 200, { ok: false, reason: error.message }); }
      } else if (req.method === "POST" && req.url === "/api/reveal") {
        try { await revealVideo(video, run, platform); json(res, 200, { ok: true }); }
        catch (error) { json(res, 200, { ok: false, reason: error.message }); }
      } else if (req.method === "POST" && req.url === "/api/publish") {
        if (publishing) { json(res, 409, { ok: false, error: "A public link is already being created. Wait for it to finish." }); return; }
        publishing = true;
        try {
          if (typeof publish !== "function") throw new Error("scripts/lib/publish.mjs is missing. Ask your agent to finish installing the publish command.");
          const result = await publish({ outDir });
          publicUrl(result?.url);
          data.share = { url: result.url, repo: result.repo };
          json(res, 200, { ok: true, url: result.url });
        } catch (error) {
          json(res, 200, { ok: false, error: error.message });
        } finally { publishing = false; }
      } else {
        json(res, 404, { ok: false, error: "This helper route does not exist." });
      }
    } catch (error) {
      if (!res.headersSent) json(res, 500, { ok: false, error: error.message });
      else res.destroy();
    }
  });
  function close() {
    if (!closed) {
      clearTimeout(timer);
      closed = new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
    }
    return closed;
  }
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  boundPort = server.address().port;
  url = `http://127.0.0.1:${boundPort}`;
  timer = setTimeout(() => { void close(); }, idleMs);
  return { url, port: boundPort, token, close };
}
