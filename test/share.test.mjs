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
import { postText, intents, xLength, fitX, validateMastodonHost } from "../scripts/lib/share-text.mjs";
import { loadShareData, renderSharePage, startShareServer } from "../scripts/lib/share-server.mjs";
import { main, parseArgs } from "../scripts/share.mjs";

const sample = JSON.parse(await fs.readFile(new URL("./fixtures/film.sample.json", import.meta.url), "utf8"));
const exec = promisify(execFile);
const expected = 'My 2026 with coding agents, as a thriller trailer: "Unattended".\n\n41.3B tokens. 287 active days. 3 AM peak hour.\n\nWhat genre was your year? https://github.com/felan-ai/agent-wrapped';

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
  assert.equal(postText(sample, { url: "https://example.test/film" }), expected + "\nhttps://example.test/film");
});

test("X text stays within 280 with long titles and counts each URL as 23", () => {
  const text = postText({ ...sample, title: "A very long title ".repeat(100) }, { url: "https://example.test/" + "a".repeat(500) });
  assert.ok(xLength(text) <= 280);
  assert.match(text, /41\.3B tokens\. 287 active days\. 3 AM peak hour\./);
  assert.match(text, /What genre was your year\?/);
  assert.equal(xLength("https://x.test " + "https://example.test/" + "a".repeat(500)), 47);
  assert.equal(xLength(fitX("a".repeat(300))), 280);
  assert.ok(xLength(new URL(intents("a".repeat(500))[0].href).searchParams.get("text")) <= 280);
});

test("every intent encodes the text and all platform URLs have the expected shape", () => {
  const text = 'One & two? #three\n"four"';
  const publicLink = "https://example.test/wrapped?a=1&b=2";
  const list = intents(text, { url: publicLink, mastodonHost: "Mastodon.Social" });
  assert.deepEqual(list.map(({ id }) => id), ["x", "linkedin", "bluesky", "threads", "mastodon", "reddit", "hn"]);
  const origins = ["https://x.com/intent/post", "https://www.linkedin.com/feed/", "https://bsky.app/intent/compose", "https://www.threads.net/intent/post", "https://mastodon.social/share", "https://www.reddit.com/submit", "https://news.ycombinator.com/submitlink"];
  for (const [index, item] of list.entries()) {
    const url = new URL(item.href);
    assert.equal(url.origin + url.pathname, origins[index]);
    assert.equal(url.searchParams.get(item.id === "reddit" ? "title" : item.id === "hn" ? "t" : "text"), text);
    assert.equal(item.needsHost, false);
    assert.equal(item.needsUrl, false);
  }
  assert.equal(new URL(list[1].href).searchParams.get("shareActive"), "true");
  assert.equal(new URL(list[5].href).searchParams.get("url"), publicLink);
  assert.equal(new URL(list[6].href).searchParams.get("u"), publicLink);
  assert.ok(list[0].href.includes(encodeURIComponent(text)));
});

test("missing links and Mastodon servers have explicit requirements", () => {
  const list = intents("post");
  for (const id of ["reddit", "hn"]) {
    assert.equal(list.find((item) => item.id === id).href, null);
    assert.equal(list.find((item) => item.id === id).needsUrl, true);
  }
  assert.equal(list.find((item) => item.id === "mastodon").href, null);
  assert.equal(list.find((item) => item.id === "mastodon").needsHost, true);
  for (const host of ["https://mastodon.social", "evil.test/path", "a.test:8080", "name@evil.test", "a.test?x=1", "a..test", "-bad.test", "localhost", "a.test\n"]) {
    assert.throws(() => intents("post", { mastodonHost: host }), /bare Mastodon server name/);
  }
  assert.equal(validateMastodonHost("social.example.test"), "social.example.test");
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
  assert.deepEqual(state, { share: null, helper: true });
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
  for (const route of ["copy-video", "reveal", "publish"]) {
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

test("publish passes only the output folder, returns its URL, and updates state", async (t) => {
  const calls = [];
  const server = await helper(t, { publish: async (options) => { calls.push(options); return { url: "https://example.test/wrapped/", repo: "person/agent-wrapped-2026" }; } });
  const response = await fetch(server.url + "/api/publish", {
    method: "POST", headers: { "x-aw-token": server.token }, body: JSON.stringify({ outDir: "/untrusted", command: "bad" }),
  });
  assert.deepEqual(await response.json(), { ok: true, url: "https://example.test/wrapped/" });
  assert.deepEqual(calls, [{ outDir: server.outDir }]);
  assert.equal((await (await fetch(server.url + "/api/state")).json()).share.url, "https://example.test/wrapped/");
});

test("a second publish is refused while the first is running", async (t) => {
  let release;
  let started;
  const entered = new Promise((resolve) => { started = resolve; });
  const pending = new Promise((resolve) => { release = resolve; });
  let count = 0;
  const server = await helper(t, { publish: async () => { count++; started(); await pending; return { url: "https://example.test/" }; } });
  const first = server.post("publish");
  await entered;
  const second = await server.post("publish");
  assert.equal(second.status, 409);
  assert.equal((await second.json()).ok, false);
  release();
  assert.equal((await (await first).json()).ok, true);
  assert.equal(count, 1);
});

test("missing or failed publish stays local and exposes the error", async (t) => {
  const server = await helper(t);
  assert.match((await (await server.post("publish")).json()).error, /scripts\/lib\/publish\.mjs is missing/);
  const failed = await helper(t, { publish: async () => { throw new Error("GitHub is unavailable. Try again later."); } });
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await (await failed.post("publish")).json(), { ok: false, error: "GitHub is unavailable. Try again later." });
  }
});

test("share state reads share.json and rejects unsafe public URLs", async (t) => {
  const server = await helper(t);
  const share = { url: "https://example.test/", repo: "person/agent-wrapped-2026", published_at: "2026-01-01" };
  await fs.writeFile(path.join(server.outDir, "share.json"), JSON.stringify(share));
  assert.deepEqual((await (await fetch(server.url + "/api/state")).json()).share, share);
  await fs.writeFile(path.join(server.outDir, "share.json"), JSON.stringify({ url: "javascript:alert(1)" }));
  assert.throws(() => loadShareData(server.outDir), /HTTP or HTTPS/);
});

test("invalid input files fail with a command to fix them", async (t) => {
  const outDir = await fixture(t);
  await fs.writeFile(path.join(outDir, "film.json"), "not json");
  assert.throws(() => loadShareData(outDir), /Could not read film.json.*node scripts\/render.mjs/);
  await fs.writeFile(path.join(outDir, "film.json"), JSON.stringify({ ...sample, card: null }));
  assert.throws(() => loadShareData(outDir), /Invalid film.json/);
  await fs.writeFile(path.join(outDir, "film.json"), JSON.stringify(sample));
  await fs.writeFile(path.join(outDir, "share.json"), "not json");
  assert.throws(() => loadShareData(outDir), /Could not read share.json.*node scripts\/publish.mjs/);
  await fs.writeFile(path.join(outDir, "share.json"), JSON.stringify({ url: "not a URL" }));
  assert.throws(() => loadShareData(outDir), /HTTP or HTTPS/);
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

function pageHarness({ helper = true, share = null, copyOk = true, textCopyOk = true, reducedMotion = false, blockedTab = false, savedHost, publishError } = {}) {
  const data = { film: sample, video: helper ? "video.mp4" : "agent-wrapped.mp4", poster: null, share, token: "fake-token", helper };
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
  const storage = new Map(savedHost ? [["aw-mastodon-host", savedHost]] : []);
  const context = {
    document: { getElementById: (id) => elements.get(id), createElement: () => new Element() },
    matchMedia: () => ({ matches: reducedMotion, addEventListener() {} }),
    localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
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
      const result = url === "/api/copy-video" ? { ok: copyOk } : url === "/api/publish" ? publishError ? { ok: false, error: publishError } : { ok: true, url: "https://example.test/public/" } : { ok: true };
      return { ok: true, json: async () => result };
    },
    URL, console,
  };
  vm.runInNewContext(html.match(/<script>\n([^]*?)<\/script>/)[1], context);
  const button = (label) => elements.get("platforms").children.find((item) => item.textContent === label);
  return { get: (id) => elements.get(id), button, requests, opened, copied, storage };
}

test("page prefill, edits, clipboard, social order and reduced motion work without a real browser", async () => {
  const page = pageHarness({ reducedMotion: true });
  assert.equal(page.get("post").value, expected);
  assert.equal(page.get("video").autoplay, false);
  assert.equal(page.get("video").paused, true);
  assert.deepEqual(page.get("platforms").children.map((button) => button.textContent).slice(0, 2), ["X", "LinkedIn"]);
  assert.equal(page.button("Reddit").disabled, true);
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
  assert.match(page.get("publish-explanation").textContent, /node scripts\/publish\.mjs/);
});

test("Mastodon asks once, validates the host, and remembers it", async () => {
  const page = pageHarness();
  await page.button("Mastodon").fire("click");
  assert.equal(page.get("host-form").hidden, false);
  page.get("host").value = "https://bad.test/path";
  await page.get("host-form").fire("submit");
  assert.match(page.get("status").textContent, /bare Mastodon server name/);
  assert.equal(page.requests.length, 0);
  page.get("host").value = "mastodon.social";
  await page.get("host-form").fire("submit");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(page.storage.get("aw-mastodon-host"), "mastodon.social");
  assert.equal(new URL(page.opened[1]).hostname, "mastodon.social");
  const remembered = pageHarness({ savedHost: "mastodon.social" });
  await remembered.button("Mastodon").fire("click");
  assert.equal(remembered.get("host-form").hidden, true);
  assert.equal(new URL(remembered.opened[1]).hostname, "mastodon.social");
});

test("public link needs a second confirming click and enables link-only platforms", async () => {
  const page = pageHarness();
  assert.match(page.get("publish-explanation").textContent, /public repo named agent-wrapped-2026/);
  await page.get("publish").fire("click");
  assert.deepEqual(page.requests, []);
  assert.equal(page.get("confirm").hidden, false);
  await page.get("publish-cancel").fire("click");
  assert.equal(page.get("confirm").hidden, true);
  await page.get("publish").fire("click");
  await page.get("publish-confirm").fire("click");
  assert.deepEqual(page.requests, ["/api/publish"]);
  assert.equal(page.get("public-link").href, "https://example.test/public/");
  assert.equal(page.button("Reddit").disabled, false);
  assert.equal(page.button("Hacker News").disabled, false);
  assert.equal(page.get("post").value, postText(sample, { url: "https://example.test/public/" }));
  const failed = pageHarness({ publishError: "Publishing failed. Retry." });
  await failed.get("publish").fire("click");
  await failed.get("publish-confirm").fire("click");
  assert.equal(failed.get("publish-status").textContent, "Publishing failed. Retry.");
  assert.equal(failed.get("publish-confirm").disabled, false);
});

test("an existing public link can be copied without publication and has a manual clipboard fallback", async () => {
  const share = { url: "https://example.test/public/" };
  const page = pageHarness({ share });
  assert.equal(page.get("published").hidden, false);
  assert.equal(page.get("unpublished").hidden, true);
  await page.get("copy-link").fire("click");
  assert.deepEqual(page.copied, [share.url]);
  assert.deepEqual(page.requests, []);
  const failed = pageHarness({ share, textCopyOk: false });
  await failed.get("copy-link").fire("click");
  assert.match(failed.get("status").textContent, /Select the public link/);
  assert.equal(failed.get("public-link").focused, true);
  await failed.get("copy-text").fire("click");
  assert.equal(failed.get("post").selected, true);
});

test("publication preserves an edited post and reveal uses only the helper", async () => {
  const page = pageHarness();
  page.get("post").value = "My edited post.";
  await page.get("reveal").fire("click");
  await page.get("publish").fire("click");
  await page.get("publish-confirm").fire("click");
  assert.equal(page.get("post").value, "My edited post.\nhttps://example.test/public/");
  assert.deepEqual(page.requests, ["/api/reveal", "/api/publish"]);
});
