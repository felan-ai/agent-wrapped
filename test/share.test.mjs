import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFile, spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { ROOT } from "../scripts/lib/catalog.mjs";
import { postText, intents, xLength, fitX } from "../scripts/lib/share-text.mjs";
import { loadShareData, renderSharePage, startShareServer } from "../scripts/lib/share-server.mjs";
import { main, parseArgs } from "../scripts/share.mjs";

const sample = JSON.parse(await fs.readFile(new URL("./fixtures/film.sample.json", import.meta.url), "utf8"));
const exec = promisify(execFile);
const expected = 'My coding agents made a trailer about my 2026: "Unattended".\n\n41.3B tokens. 287 active days. 3 AM peak hour.\n\nWhat would your agents say about you? https://github.com/felan-ai/agent-wrapped';

async function fixture(t, film = sample) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "aw-share-test-"));
  const outDir = path.join(dir, 'output "quoted" and \'single\'');
  await fs.mkdir(outDir);
  await fs.writeFile(path.join(outDir, "film.json"), JSON.stringify(film));
  await fs.writeFile(path.join(outDir, "agent-wrapped.mp4"), "0123456789");
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return outDir;
}

async function helper(t, options = {}, film = sample) {
  const outDir = await fixture(t, film);
  const calls = [];
  const run = async (command, args) => { calls.push([command, args]); };
  const server = await startShareServer({ outDir, run, ...options });
  t.after(() => server.close());
  const post = (route, extra = {}) => fetch(`${server.url}/api/${route}`, {
    method: "POST", headers: { "x-aw-token": server.token, Origin: server.url, ...extra },
  });
  return { ...server, outDir, calls, post };
}

function rawRequest(url, headers = {}, method = "GET") {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (part) => { text += part; });
      res.on("end", () => resolve({ status: res.statusCode, text, headers: res.headers }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("post text matches the film contract and normalizes title bars", () => {
  assert.equal(postText(sample), expected);
  assert.equal(postText({ ...sample, title: "One|Two" }), expected.replace("Unattended", "One Two"));
});

test("X text stays within 280 with long titles and counts each URL as 23", () => {
  const text = postText({ ...sample, title: "A very long title ".repeat(100) }, { url: "https://example.test/" + "a".repeat(500) });
  assert.ok(xLength(text) <= 280);
  assert.match(text, /41\.3B tokens\. 287 active days\. 3 AM peak hour\./);
  assert.match(text, /What would your agents say about you\?/);
  assert.equal(xLength("https://x.test " + "https://example.test/" + "a".repeat(500)), 47);
  assert.equal(xLength(fitX("a".repeat(300))), 280);
  assert.ok(xLength(new URL(intents("a".repeat(500))[0].href).searchParams.get("text")) <= 280);
});

test("each intent carries the whole text to the right composer", () => {
  const text = 'One & two? #three\n"four"';
  const list = intents(text);
  assert.deepEqual(list.map(({ id }) => id), ["x", "linkedin"]);
  const origins = ["https://x.com/intent/post", "https://www.linkedin.com/feed/"];
  for (const [index, item] of list.entries()) {
    const url = new URL(item.href);
    assert.equal(url.origin + url.pathname, origins[index]);
    assert.equal(url.searchParams.get("text"), text);
  }
  assert.equal(new URL(list[1].href).searchParams.get("shareActive"), "true");
});

test("GET page embeds safe JSON and a self-contained accessible UI", async (t) => {
  const server = await helper(t, {}, { ...sample, title: '</script><img src=x>|Film' });
  const response = await fetch(server.url);
  assert.equal(response.status, 200);
  assert.equal(new URL(server.url).hostname, "127.0.0.1");
  const html = await response.text();
  const json = html.match(/<script type="application\/json" id="aw-data">([^]*?)<\/script>/)[1];
  assert.ok(json.includes("\\u003c/script>\\u003cimg"));
  const data = JSON.parse(json);
  assert.equal(data.film.title, '</script><img src=x>|Film');
  assert.equal(data.helper, true);
  assert.equal(data.token, server.token);
  assert.equal(data.video, "video.mp4");
  assert.equal(data.poster, null);
  assert.doesNotMatch(html, /innerHTML|<script[^>]+src=|fonts\.googleapis/);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /min-height: 44px/);
  assert.match(html, /prefers-reduced-motion/);
  assert.match(response.headers.get("content-security-policy"), /connect-src 'self'/);
  const state = await (await fetch(server.url + "/api/state")).json();
  assert.deepEqual(state, { helper: true });
});

test("video supports complete, bounded, open and suffix byte ranges", async (t) => {
  const server = await helper(t);
  for (const [range, status, content, contentRange] of [
    [null, 200, "0123456789", null], ["bytes=2-5", 206, "2345", "bytes 2-5/10"],
    ["bytes=7-", 206, "789", "bytes 7-9/10"], ["bytes=-3", 206, "789", "bytes 7-9/10"],
    ["bytes=8-99", 206, "89", "bytes 8-9/10"],
  ]) {
    const response = await fetch(server.url + "/video.mp4", { headers: range ? { Range: range } : {} });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("accept-ranges"), "bytes");
    assert.equal(response.headers.get("content-range"), contentRange);
    assert.equal(await response.text(), content);
  }
  for (const range of ["bytes=10-", "bytes=4-2", "bytes=-0", "bytes=", "bytes=1-2,4-5", "bytes=99999999999999999999-"]) {
    const response = await fetch(server.url + "/video.mp4", { headers: { Range: range } });
    assert.equal(response.status, 416, range);
    assert.equal(response.headers.get("content-range"), "bytes */10");
    await response.text();
  }
});

test("poster is optional and available when supplied", async (t) => {
  const server = await helper(t);
  assert.equal((await fetch(server.url + "/poster.jpg")).status, 404);
  await fs.writeFile(path.join(server.outDir, "poster.jpg"), "fake jpeg");
  const response = await fetch(server.url + "/poster.jpg");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/jpeg");
  assert.equal(await response.text(), "fake jpeg");
  const data = loadShareData(server.outDir);
  assert.equal(data.poster, "poster.jpg");
});

test("Host, token and Origin checks protect every POST before any command runs", async (t) => {
  const server = await helper(t);
  for (const route of ["copy-video", "reveal"]) {
    assert.equal((await fetch(`${server.url}/api/${route}`, { method: "POST" })).status, 403);
    assert.equal((await server.post(route, { "x-aw-token": "wrong" })).status, 403);
    assert.equal((await server.post(route, { Origin: "https://evil.test" })).status, 403);
    assert.equal((await server.post(route, { Origin: "null" })).status, 403);
  }
  for (const host of ["evil.test", `evil.test:${server.port}`, "127.0.0.1", `localhost:${server.port + 1}`]) {
    assert.equal((await rawRequest(server.url, { Host: host })).status, 403);
  }
  assert.equal((await rawRequest(server.url + "/api/state", { Host: `localhost:${server.port}` })).status, 200);
  assert.deepEqual(server.calls, []);
  const noOrigin = await fetch(server.url + "/api/reveal", { method: "POST", headers: { "x-aw-token": server.token } });
  assert.equal(noOrigin.status, 200);
});

for (const platform of ["darwin", "win32", "linux"]) {
  test(`clipboard and reveal use injected commands on ${platform}`, async (t) => {
    const server = await helper(t, { platform });
    assert.deepEqual(await (await server.post("copy-video")).json(), { ok: true });
    assert.deepEqual(await (await server.post("reveal")).json(), { ok: true });
    const video = path.join(server.outDir, "agent-wrapped.mp4");
    if (platform === "darwin") {
      const escaped = video.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      assert.deepEqual(server.calls, [["osascript", ["-e", `set the clipboard to (POSIX file "${escaped}")`]], ["open", ["-R", video]]]);
    } else if (platform === "win32") {
      assert.deepEqual(server.calls, [["powershell", ["-NoProfile", "-Command", "Set-Clipboard", "-LiteralPath", `'${video.replace(/'/g, "''")}'`]], ["explorer.exe", [`/select,${video}`]]]);
    } else {
      assert.deepEqual(server.calls, [["wl-copy", ["--type", "text/uri-list", pathToFileURL(video).href + "\r\n"]], ["xdg-open", [server.outDir]]]);
    }
  });
}

test("Linux falls back to xclip only when wl-copy is missing and removes its temporary URI file", async (t) => {
  const calls = [];
  let temporary;
  const server = await helper(t, {
    platform: "linux",
    run: async (command, args) => {
      calls.push([command, args]);
      if (command === "wl-copy") throw Object.assign(new Error("missing"), { code: "ENOENT" });
      assert.equal(command, "xclip");
      assert.deepEqual(args.slice(0, 5), ["-selection", "clipboard", "-t", "text/uri-list", "-i"]);
      temporary = args[5];
      assert.equal(await fs.readFile(temporary, "utf8"), pathToFileURL(path.join(server.outDir, "agent-wrapped.mp4")).href + "\r\n");
    },
  });
  assert.deepEqual(await (await server.post("copy-video")).json(), { ok: true });
  assert.deepEqual(calls.map(([command]) => command), ["wl-copy", "xclip"]);
  await assert.rejects(fs.access(temporary), { code: "ENOENT" });
});

test("clipboard and reveal failures return useful errors without a shell", async (t) => {
  const calls = [];
  const server = await helper(t, {
    platform: "linux", run: async (command) => { calls.push(command); throw new Error("Clipboard denied. Drag the video instead."); },
  });
  assert.deepEqual(await (await server.post("copy-video")).json(), { ok: false, reason: "Clipboard denied. Drag the video instead." });
  assert.deepEqual(calls, ["wl-copy"]);
  assert.equal((await (await server.post("reveal")).json()).ok, false);
});

test("invalid input files fail with a command to fix them", async (t) => {
  const outDir = await fixture(t);
  await fs.writeFile(path.join(outDir, "film.json"), "not json");
  assert.throws(() => loadShareData(outDir), /Could not read film.json.*node scripts\/render.mjs/);
  await fs.writeFile(path.join(outDir, "film.json"), JSON.stringify({ ...sample, card: null }));
  assert.throws(() => loadShareData(outDir), /Invalid film.json/);
});

test("close is idempotent and stops accepting connections", async (t) => {
  const server = await helper(t);
  await server.close();
  await server.close();
  await assert.rejects(rawRequest(server.url), { code: "ECONNREFUSED" });
});

test("the idle timeout stops the helper", async (t) => {
  const server = await helper(t, { idleMs: 40 });
  await new Promise((resolve) => setTimeout(resolve, 100));
  await assert.rejects(rawRequest(server.url), { code: "ECONNREFUSED" });
});

test("CLI validates flags, writes a static page, and respects --no-open", async (t) => {
  const outDir = await fixture(t);
  assert.throws(() => parseArgs(["--out"]), /output folder/);
  assert.throws(() => parseArgs(["--unknown"]), /Usage/);
  assert.throws(() => parseArgs(["--static", "--foreground"]), /either/);
  const calls = [];
  const result = await main(["--out", outDir, "--static", "--no-open"], { run: async (...args) => { calls.push(args); }, log: () => {} });
  assert.equal(result.url, pathToFileURL(path.join(outDir, "share.html")).href);
  assert.deepEqual(calls, []);
  const html = await fs.readFile(path.join(outDir, "share.html"), "utf8");
  const data = JSON.parse(html.match(/id="aw-data">([^]*?)<\/script>/)[1]);
  assert.equal(data.helper, false);
  assert.equal(data.video, "agent-wrapped.mp4");
  assert.equal(data.token, null);
  assert.doesNotMatch(html, /aw-functions|<!-- aw-data -->/);
  const cli = await exec(process.execPath, [path.join(ROOT, "scripts", "share.mjs"), "--out", outDir, "--static", "--no-open"]);
  assert.match(cli.stdout, /share\.html/);
});

test("CLI missing prerequisites exit with 2 and a render command", async (t) => {
  const outDir = await fixture(t);
  for (const name of ["agent-wrapped.mp4", "film.json"]) {
    await fs.rm(path.join(outDir, name));
    await assert.rejects(exec(process.execPath, [path.join(ROOT, "scripts", "share.mjs"), "--out", outDir, "--no-open"]), (error) => {
      assert.equal(error.code, 2);
      assert.match(error.stderr, /node scripts\/render\.mjs/);
      return true;
    });
  }
});

test("CLI foreground starts and closes with fake run and no browser", async (t) => {
  const outDir = await fixture(t);
  const calls = [];
  const messages = [];
  const before = { SIGINT: process.listeners("SIGINT"), SIGTERM: process.listeners("SIGTERM") };
  const server = await main(["--out", outDir, "--foreground", "--no-open"], { run: async (...args) => { calls.push(args); }, log: (text) => messages.push(text) });
  t.after(async () => {
    await server.close();
    for (const signal of ["SIGINT", "SIGTERM"]) {
      for (const listener of process.listeners(signal)) if (!before[signal].includes(listener)) process.removeListener(signal, listener);
    }
  });
  assert.equal((await fetch(server.url)).status, 200);
  assert.deepEqual(calls, []);
  assert.ok(messages.some((text) => text.includes("hour")));
  await fs.access(path.join(outDir, "share.html"));
});

test("CLI default starts a detached helper, appends its log, and never opens a browser with --no-open", async (t) => {
  const outDir = await fixture(t);
  const logFile = path.join(outDir, "share.log");
  await fs.writeFile(logFile, "earlier log\n");
  const calls = [];
  let child;
  let exit;
  const result = await main(["--out", outDir, "--no-open"], {
    run: async (...args) => { calls.push(args); }, log: () => {},
    spawnProcess: (command, args, options) => {
      assert.equal(options.detached, true);
      assert.ok(args.includes("--foreground"));
      assert.ok(args.includes("--no-open"));
      child = spawn(command, args, options);
      exit = once(child, "exit");
      t.after(async () => { child.ref(); child.kill("SIGTERM"); await exit; });
      return child;
    },
  });
  child.ref();
  assert.match(result.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal((await fetch(result.url + "/api/state")).status, 200);
  assert.deepEqual(calls, []);
  const text = await fs.readFile(logFile, "utf8");
  assert.ok(text.startsWith("earlier log\n"));
  assert.match(text, /hour/);
  child.kill("SIGTERM");
  await exit;
  await assert.rejects(rawRequest(result.url), { code: "ECONNREFUSED" });
});

test("CLI default falls back to the static page when its child cannot start", async (t) => {
  const outDir = await fixture(t);
  const messages = [];
  const calls = [];
  let killed = false;
  const result = await main(["--out", outDir, "--no-open"], {
    run: async (...args) => { calls.push(args); }, log: (text) => messages.push(text),
    spawnProcess: () => {
      const child = new EventEmitter();
      child.unref = () => {};
      child.kill = () => { killed = true; };
      queueMicrotask(() => child.emit("error", new Error("Could not spawn helper.")));
      return child;
    },
  });
  assert.equal(result.url, pathToFileURL(path.join(outDir, "share.html")).href);
  assert.equal(killed, true);
  assert.deepEqual(calls, []);
  assert.ok(messages.some((text) => text.includes("Using share.html from disk")));
});

function pageHarness({ helper = true, copyOk = true, textCopyOk = true, blockedTab = false } = {}) {
  const data = { film: sample, video: helper ? "video.mp4" : "agent-wrapped.mp4", poster: null, token: "fake-token", helper };
  const html = renderSharePage(data);
  class Element {
    constructor() { this.hidden = false; this.disabled = false; this.textContent = ""; this.value = ""; this.children = []; this.events = new Map(); this.attributes = new Map(); }
    addEventListener(name, callback) { this.events.set(name, callback); }
    async fire(name, event = {}) { return this.events.get(name)?.({ preventDefault() {}, ...event }); }
    append(child) { this.children.push(child); }
    setAttribute(name, value) { this.attributes.set(name, value); }
    removeAttribute(name) { this.attributes.delete(name); }
    focus() { this.focused = true; }
    select() { this.selected = true; }
    pause() { this.paused = true; }
  }
  const elements = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => [match[1], new Element()]));
  for (const [id, element] of elements) {
    const tag = html.match(new RegExp(`<[^>]+id="${id}"[^>]*>`))[0];
    element.hidden = /\bhidden\b/.test(tag);
  }
  elements.get("aw-data").textContent = JSON.stringify(data);
  const requests = [];
  const opened = [];
  const copied = [];
  const context = {
    document: { getElementById: (id) => elements.get(id), createElement: () => new Element() },
    navigator: { platform: "MacIntel", clipboard: { writeText: async (text) => {
      if (!textCopyOk) throw new Error("Clipboard denied.");
      copied.push(text);
    } } },
    location: { href: helper ? "http://127.0.0.1:1234/" : "file:///synthetic/output/share.html" },
    window: { open: (url) => { opened.push(url); return blockedTab ? null : { opener: {}, location: { replace: (target) => opened.push(target) } }; } },
    fetch: async (url, options) => {
      assert.match(url, /^\/api\//);
      assert.equal(options.headers["x-aw-token"], "fake-token");
      requests.push(url);
      const result = url === "/api/copy-video" ? { ok: copyOk } : { ok: true };
      return { ok: true, json: async () => result };
    },
    URL, console,
  };
  vm.runInNewContext(html.match(/<script>\n([^]*?)<\/script>/)[1], context);
  const button = (label) => elements.get("platforms").children.find((item) => item.textContent === label);
  return { get: (id) => elements.get(id), button, requests, opened, copied };
}

test("page prefill, edits, clipboard and social order work without a real browser", async () => {
  const page = pageHarness();
  assert.equal(page.get("post").value, expected);
  assert.deepEqual(page.get("platforms").children.map((button) => button.textContent), ["X", "LinkedIn"]);
  page.get("post").value = "Edited post & a question?";
  await page.get("post").fire("input");
  await page.get("copy-text").fire("click");
  assert.deepEqual(page.copied, ["Edited post & a question?"]);
  await page.button("X").fire("click");
  assert.deepEqual(page.requests, ["/api/copy-video"]);
  assert.equal(new URL(page.opened[1]).searchParams.get("text"), "Edited post & a question?");
  assert.match(page.get("status").textContent, /Paste to attach the video\. Press Cmd\+V/);
});

test("page copy failure, static mode and blocked popups keep a manual route", async () => {
  const failed = pageHarness({ copyOk: false });
  await failed.button("LinkedIn").fire("click");
  assert.match(failed.get("status").textContent, /Drag the video in from the folder/);
  const page = pageHarness({ helper: false, blockedTab: true });
  await page.button("X").fire("click");
  assert.deepEqual(page.requests, []);
  assert.equal(page.get("reveal").hidden, true);
  assert.match(page.get("status").textContent, /\/synthetic\/output\/agent-wrapped\.mp4/);
  assert.equal(page.get("composer").hidden, false);
});

test("a failed text copy selects the post, and reveal goes through the helper", async () => {
  const failed = pageHarness({ textCopyOk: false });
  await failed.get("copy-text").fire("click");
  assert.match(failed.get("status").textContent, /Select the text and copy it manually/);
  assert.equal(failed.get("post").selected, true);
  const page = pageHarness();
  await page.get("reveal").fire("click");
  assert.deepEqual(page.requests, ["/api/reveal"]);
});

test("the video waits for the person to press play, and plays with sound", async () => {
  const tag = (await fs.readFile(path.join(ROOT, "share", "page.html"), "utf8")).match(/<video[^>]*>/)[0];
  assert.doesNotMatch(tag, /autoplay|muted/);
  assert.match(tag, /controls/);
});
