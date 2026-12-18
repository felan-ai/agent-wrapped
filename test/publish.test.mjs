import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../scripts/publish.mjs";
import { buildSite, publish, readFilm } from "../scripts/lib/publish.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SAMPLE = JSON.parse(fs.readFileSync(path.join(ROOT, "test", "fixtures", "film.sample.json"), "utf8"));
const BASE = "https://nightshift.github.io/agent-wrapped-2026/";
const REPO = "nightshift/agent-wrapped-2026";
const MAKE_LINE = "Read https://github.com/felan-ai/agent-wrapped and make my Agent Wrapped.";

function fixture(t, { poster = true } = {}) {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-wrapped-publish-"));
  t.after(() => fs.rmSync(outDir, { recursive: true, force: true }));
  const film = structuredClone(SAMPLE);
  fs.writeFileSync(path.join(outDir, "film.json"), JSON.stringify(film));
  fs.writeFileSync(path.join(outDir, "agent-wrapped.mp4"), "synthetic video");
  if (poster) fs.writeFileSync(path.join(outDir, "poster.jpg"), "synthetic poster");
  for (const name of ["stats.json", "private.json", "screenplay.json"]) {
    fs.writeFileSync(path.join(outDir, name), JSON.stringify({ secret: "Never publish this invented value" }));
  }
  return { outDir, film };
}

function ok(value = "") {
  return { code: 0, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" };
}

function failed(status, message) {
  return { code: 1, stdout: JSON.stringify({ message, status: String(status) }), stderr: `gh: ${message} (HTTP ${status})` };
}

function fakeRun({ exists = false, topics = ["agent-wrapped"], pages = ok({}), states = [{ status: "built", html_url: BASE }], push = ok(), found } = {}) {
  const queue = [
    ["gh", ["--version"], ok("gh version synthetic")],
    ["gh", ["auth", "status"], ok()],
    ["gh", ["api", "user"], ok({ login: "nightshift", id: 12345 })],
    ["gh", ["api", `repos/${REPO}`], found || (exists ? ok({}) : failed(404, "Not Found"))],
  ];
  if (exists) {
    queue.push(["gh", ["api", `repos/${REPO}/topics`], ok({ names: topics })]);
  } else {
    queue.push(
      ["gh", ["repo", "create", REPO, "--public", "--description", "Agent Wrapped 2026. Make yours at https://github.com/felan-ai/agent-wrapped."], ok()],
      ["gh", ["api", "-X", "PUT", `repos/${REPO}/topics`, "-f", "names[]=agent-wrapped"], ok()],
    );
  }
  queue.push(
    ["git", ["init", "-b", "main"], ok()],
    ["git", ["add", "-A"], ok()],
    ["git", ["-c", "user.name=nightshift", "-c", "user.email=12345+nightshift@users.noreply.github.com", "commit", "-m", "Publish Agent Wrapped 2026"], ok()],
    ["git", ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential", "push", "--force", `https://github.com/${REPO}.git`, "main"], push],
    ["gh", ["api", "-X", "POST", `repos/${REPO}/pages`, "-f", "source[branch]=main", "-f", "source[path]=/"], pages],
    ...states.map((state) => ["gh", ["api", `repos/${REPO}/pages`], ok(state)]),
  );
  const calls = [];
  const run = async (command, args, options) => {
    calls.push({ command, args, options });
    const expected = queue.shift();
    assert.ok(expected, "No unexpected command may run");
    assert.deepEqual([command, args], expected.slice(0, 2));
    if (command === "git" && args[0] === "init") {
      fs.mkdirSync(path.join(options.cwd, ".git"));
      fs.writeFileSync(path.join(options.cwd, ".git", "synthetic"), "fake git metadata");
    }
    return expected[2];
  };
  return { run, calls, remaining: () => queue.length };
}

function mutations(calls) {
  return calls.filter(({ command, args }) => command === "git" || args.includes("-X") || args[0] === "repo");
}

test("buildSite copies only the public files and rebuilds the folder fresh", (t) => {
  const { outDir, film } = fixture(t);
  const siteDir = buildSite({ outDir, film, baseUrl: BASE });
  assert.equal(siteDir, path.join(outDir, "site"));
  assert.deepEqual(fs.readdirSync(siteDir).sort(), [".nojekyll", "README.md", "agent-wrapped.mp4", "index.html", "poster.jpg"]);
  assert.equal(fs.readFileSync(path.join(siteDir, "agent-wrapped.mp4"), "utf8"), "synthetic video");
  assert.equal(fs.readFileSync(path.join(siteDir, "poster.jpg"), "utf8"), "synthetic poster");
  const readme = fs.readFileSync(path.join(siteDir, "README.md"), "utf8");
  assert.match(readme, /<h1>Unattended<\/h1>/);
  assert.ok(readme.includes(`<a href="${BASE}"><img src="${BASE}poster.jpg"`));
  assert.ok(readme.includes(MAKE_LINE));
  fs.writeFileSync(path.join(siteDir, "private.json"), "stale secret");
  fs.mkdirSync(path.join(siteDir, ".git"));
  fs.unlinkSync(path.join(outDir, "poster.jpg"));
  buildSite({ outDir, film, baseUrl: BASE });
  assert.deepEqual(fs.readdirSync(siteDir).sort(), [".nojekyll", "README.md", "agent-wrapped.mp4", "index.html"]);
  assert.ok(fs.existsSync(path.join(outDir, "private.json")));
});

test("the public page has all preview tags and absolute URLs", (t) => {
  const { outDir, film } = fixture(t);
  const siteDir = buildSite({ outDir, film, baseUrl: BASE });
  const html = fs.readFileSync(path.join(siteDir, "index.html"), "utf8");
  const expected = {
    "og:type": "video.other",
    "og:title": "Unattended | Agent Wrapped 2026",
    "og:description": "A year with coding agents. 41.3B tokens, 287 active days, 3 AM peak hour, 3 agents.",
    "og:url": BASE,
    "og:image": BASE + "poster.jpg",
    "og:video": BASE + "agent-wrapped.mp4",
    "og:video:type": "video/mp4",
    "og:video:width": "1080",
    "og:video:height": "1350",
    "twitter:card": "summary_large_image",
    "twitter:title": "Unattended | Agent Wrapped 2026",
    "twitter:description": "A year with coding agents. 41.3B tokens, 287 active days, 3 AM peak hour, 3 agents.",
    "twitter:image": BASE + "poster.jpg",
  };
  for (const [name, content] of Object.entries(expected)) {
    const attribute = name.startsWith("og:") ? "property" : "name";
    assert.ok(html.includes(`<meta ${attribute}="${name}" content="${content}">`), name);
  }
  assert.ok(html.includes(`<link rel="canonical" href="${BASE}">`));
  assert.ok(html.includes('<meta name="description" content="A year with coding agents.'));
  assert.ok(html.includes('<video controls loop muted playsinline preload="metadata"'));
  assert.ok(html.includes('aspect-ratio: 4 / 5'));
  // The player loads its files relative to the page, so the page also works from disk and on a custom domain.
  assert.ok(html.includes('poster="poster.jpg"'));
  assert.ok(html.includes('<source src="agent-wrapped.mp4" type="video/mp4">'));
  assert.ok(html.includes('aria-label="Unattended, Agent Wrapped trailer"'));
  assert.ok(html.includes('<h1>Unattended</h1>'));
  assert.ok(html.includes('<h2 id="make-heading">Make yours</h2>'));
  assert.ok(html.includes("@nightshift"));
  assert.ok(html.includes("Jan 2 to Dec 18"));
  assert.ok(html.includes(MAKE_LINE));
  assert.equal((html.match(/<dt>/g) || []).length, 4);
  assert.ok(!html.includes("{{"));
  assert.ok(!html.includes("<script"));
  assert.ok(!html.includes("Never publish"));
  for (const [, value] of html.matchAll(/(?:src|href|poster)="([^"]+)"/g)) {
    assert.ok(/^https:\/\//.test(value) || ["agent-wrapped.mp4", "poster.jpg"].includes(value), value);
  }
});

test("every inserted value is escaped and title pipes become spaces", (t) => {
  const { outDir, film } = fixture(t);
  film.title = 'Night|<shift> & "sleep"';
  film.kitLabel = '<img src=x onerror="bad()">';
  film.handle = '<script>alert("bad")</script>';
  film.covers = 'A & B';
  film.card[0] = { big: '<1 & "2">', label: '<tokens>' };
  const siteDir = buildSite({ outDir, film, baseUrl: BASE });
  const html = fs.readFileSync(path.join(siteDir, "index.html"), "utf8");
  const title = "Night &lt;shift&gt; &amp; &quot;sleep&quot;";
  assert.ok(html.includes(`<h1>${title}</h1>`));
  assert.equal((html.match(/Night &lt;shift&gt; &amp; &quot;sleep&quot;/g) || []).length, 7);
  // The genre is the tool's own vocabulary and never reaches the public page.
  assert.ok(!html.includes("onerror"));
  assert.ok(html.includes('&lt;script&gt;alert(&quot;bad&quot;)&lt;/script&gt;'));
  assert.ok(html.includes("A &amp; B"));
  assert.ok(html.includes("&lt;1 &amp; &quot;2&quot;&gt;"));
  assert.ok(!html.includes("<shift>"));
  assert.ok(!html.includes("<script>"));
  assert.ok(fs.readFileSync(path.join(siteDir, "README.md"), "utf8").includes(`<h1>${title}</h1>`));
});

test("without a poster all image tags and the poster attribute are absent", (t) => {
  const { outDir, film } = fixture(t, { poster: false });
  delete film.handle;
  delete film.covers;
  const siteDir = buildSite({ outDir, film, baseUrl: BASE });
  const html = fs.readFileSync(path.join(siteDir, "index.html"), "utf8");
  assert.doesNotMatch(html, /og:image|twitter:image|poster=|<img|poster\.jpg/);
  assert.doesNotMatch(html, /class="who"|class="covers"/);
  assert.ok(html.includes('name="twitter:card" content="summary_large_image"'));
  assert.ok(!fs.existsSync(path.join(siteDir, "poster.jpg")));
  const readme = fs.readFileSync(path.join(siteDir, "README.md"), "utf8");
  assert.doesNotMatch(readme, /<img|poster\.jpg/);
  assert.ok(readme.includes(`<a href="${BASE}">Watch the trailer</a>`));
});

test("buildSite rejects invalid input before replacing an existing site", (t) => {
  const { outDir, film } = fixture(t);
  const siteDir = buildSite({ outDir, film, baseUrl: BASE });
  fs.writeFileSync(path.join(siteDir, "keep"), "keep until validation succeeds");
  for (const bad of [null, [], { ...film, year: "2026" }, { ...film, year: 26 }, { ...film, year: 2026.1 }, { ...film, title: "" }, { ...film, kitLabel: null }, { ...film, handle: {} }, { ...film, covers: [] }, { ...film, card: [] }, { ...film, card: [null, ...film.card.slice(1)] }]) {
    assert.throws(() => buildSite({ outDir, film: bad, baseUrl: BASE }));
    assert.ok(fs.existsSync(path.join(siteDir, "keep")));
  }
  for (const baseUrl of [undefined, "/relative", "javascript:alert(1)", "https://user:password@example.com/", BASE + "?secret=x", BASE + "#fragment"]) {
    assert.throws(() => buildSite({ outDir, film, baseUrl }));
  }
});

test("media symlinks cannot copy another local file into the site", (t) => {
  const { outDir, film } = fixture(t);
  for (const name of ["poster.jpg", "agent-wrapped.mp4"]) {
    fs.unlinkSync(path.join(outDir, name));
    fs.symlinkSync(path.join(outDir, "private.json"), path.join(outDir, name));
    assert.throws(() => buildSite({ outDir, film, baseUrl: BASE }), /regular file/);
    fs.unlinkSync(path.join(outDir, name));
    fs.writeFileSync(path.join(outDir, name), "synthetic media");
  }
  assert.ok(!fs.existsSync(path.join(outDir, "site")));
});

test("publish creates the marked public repository and saves its URL", async (t) => {
  const { outDir } = fixture(t);
  const fake = fakeRun();
  const logs = [];
  const result = await publish({ outDir, run: fake.run, log: (text) => logs.push(text), sleep: () => assert.fail("No sleep for a built page") });
  assert.equal(result.url, BASE);
  assert.equal(result.repo, REPO);
  assert.equal(result.created, true);
  assert.deepEqual(result.steps, logs);
  assert.equal(fake.remaining(), 0);
  const share = JSON.parse(fs.readFileSync(path.join(outDir, "share.json"), "utf8"));
  assert.equal(share.url, BASE);
  assert.equal(share.repo, REPO);
  assert.ok(Number.isFinite(Date.parse(share.published_at)));
  assert.ok(!fs.existsSync(path.join(outDir, "site", ".git")));
  const gitCalls = fake.calls.filter((call) => call.command === "git");
  assert.equal(gitCalls.length, 4);
  assert.ok(gitCalls.every((call) => call.options.cwd === path.join(outDir, "site")));
});

test("publish updates only a repository with the tool's topic", async (t) => {
  const { outDir } = fixture(t);
  const fake = fakeRun({ exists: true, topics: ["other-topic", "agent-wrapped"] });
  const result = await publish({ outDir, run: fake.run });
  assert.equal(result.created, false);
  assert.equal(fake.remaining(), 0);
  assert.ok(!fake.calls.some((call) => call.args[0] === "repo"));
  assert.ok(!fake.calls.some((call) => call.args.includes("PUT")));
});

test("publish refuses an unmarked repository without any mutation", async (t) => {
  const { outDir } = fixture(t);
  const fake = fakeRun({ exists: true, topics: ["something-else"] });
  await assert.rejects(publish({ outDir, run: fake.run }), /was not made by this tool and nothing was changed/);
  assert.deepEqual(mutations(fake.calls), []);
  assert.ok(!fs.existsSync(path.join(outDir, "site")));
  assert.ok(!fs.existsSync(path.join(outDir, "share.json")));
});

test("a repository lookup failure other than 404 cannot create a repository", async (t) => {
  const { outDir } = fixture(t);
  const fake = fakeRun({ found: failed(403, "Forbidden") });
  await assert.rejects(publish({ outDir, run: fake.run }), /Nothing was changed/);
  assert.deepEqual(mutations(fake.calls), []);
});

test("the fresh commit uses the account's noreply email for both identities", async (t) => {
  const { outDir } = fixture(t);
  const fake = fakeRun();
  await publish({ outDir, run: fake.run });
  const commit = fake.calls.find((call) => call.command === "git" && call.args.includes("commit"));
  assert.ok(commit.args.includes("user.name=nightshift"));
  assert.ok(commit.args.includes("user.email=12345+nightshift@users.noreply.github.com"));
  assert.equal(commit.options.env.GIT_AUTHOR_EMAIL, "12345+nightshift@users.noreply.github.com");
  assert.equal(commit.options.env.GIT_COMMITTER_EMAIL, "12345+nightshift@users.noreply.github.com");
});

for (const status of [409, 422]) {
  test(`Pages ${status} with an already-exists message allows an update`, async (t) => {
    const { outDir } = fixture(t);
    const fake = fakeRun({ exists: true, pages: failed(status, "GitHub Pages already exists") });
    const result = await publish({ outDir, run: fake.run });
    assert.equal(result.url, BASE);
    assert.equal(fake.remaining(), 0);
  });
}

test("Pages rejects an unrelated 422 instead of treating it as success", async (t) => {
  const { outDir } = fixture(t);
  const fake = fakeRun({ pages: failed(422, "Invalid source branch") });
  await assert.rejects(publish({ outDir, run: fake.run }), /Could not enable GitHub Pages/);
  assert.ok(!fs.existsSync(path.join(outDir, "share.json")));
});

test("publish polls every 5 seconds and returns the Pages html_url", async (t) => {
  const { outDir } = fixture(t);
  const url = "https://example.com/my-wrapped/";
  const fake = fakeRun({ states: [{ status: "building" }, { status: "building", html_url: url }, { status: "built", html_url: url }] });
  const sleeps = [];
  const result = await publish({ outDir, run: fake.run, sleep: async (ms) => sleeps.push(ms) });
  assert.deepEqual(sleeps, [5000, 5000]);
  assert.equal(result.url, url);
  assert.equal(fake.remaining(), 0);
});

test("polling stops after 3 minutes and still writes the fallback URL", async (t) => {
  const { outDir } = fixture(t);
  const fake = fakeRun({ states: Array.from({ length: 37 }, () => ({ status: "building" })) });
  const sleeps = [];
  const result = await publish({ outDir, run: fake.run, sleep: async (ms) => sleeps.push(ms) });
  assert.equal(sleeps.length, 36);
  assert.equal(sleeps.reduce((a, b) => a + b, 0), 180000);
  assert.ok(sleeps.every((ms) => ms === 5000));
  assert.equal(result.url, BASE);
  assert.ok(result.steps.some((step) => step.includes("may need a few more minutes")));
  assert.equal(fake.remaining(), 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(outDir, "share.json"), "utf8")).url, BASE);
});

test("git metadata is removed even when the push fails", async (t) => {
  const { outDir } = fixture(t);
  const fake = fakeRun({ push: { code: 1, stdout: "", stderr: "synthetic error" } });
  await assert.rejects(publish({ outDir, run: fake.run }), /Could not push the public site/);
  assert.ok(!fs.existsSync(path.join(outDir, "site", ".git")));
  assert.ok(!fs.existsSync(path.join(outDir, "share.json")));
});

test("a missing gh gives installation and sign-in instructions without raw auth output", async (t) => {
  const { outDir } = fixture(t);
  const calls = [];
  await assert.rejects(publish({ outDir, run: async (command, args) => {
    calls.push([command, args]);
    return { code: 1, stdout: "synthetic private auth detail", stderr: "synthetic token" };
  } }), (error) => {
    assert.match(error.message, /https:\/\/cli.github.com/);
    assert.match(error.message, /gh auth login/);
    assert.doesNotMatch(error.message, /private auth|token/);
    return true;
  });
  assert.deepEqual(calls, [["gh", ["--version"]]]);
});

test("a failed sign-in stops before account lookup", async (t) => {
  const { outDir } = fixture(t);
  const calls = [];
  await assert.rejects(publish({ outDir, run: async (command, args) => {
    calls.push([command, args]);
    return args[0] === "--version" ? ok() : { code: 1, stdout: "", stderr: "Not signed in" };
  } }), /gh auth login/);
  assert.deepEqual(calls, [["gh", ["--version"]], ["gh", ["auth", "status"]]]);
});

test("invalid account data cannot reach any mutating command", async (t) => {
  const { outDir } = fixture(t);
  for (const user of [{ login: "--bad", id: 1 }, { login: "nightshift", id: "12345" }, { login: "nightshift", id: -1 }]) {
    const calls = [];
    await assert.rejects(publish({ outDir, run: async (command, args) => {
      calls.push({ command, args });
      return args[0] === "api" ? ok(user) : ok();
    } }), /invalid account login or id/);
    assert.deepEqual(mutations(calls), []);
  }
});

test("film text never becomes a command argument and invalid years run no commands", async (t) => {
  const { outDir, film } = fixture(t);
  film.title = "Invented title to keep out of command arguments";
  film.handle = "@invented-handle";
  film.kitLabel = "Invented genre";
  film.card[0].big = "Invented number";
  fs.writeFileSync(path.join(outDir, "film.json"), JSON.stringify(film));
  const fake = fakeRun();
  await publish({ outDir, run: fake.run });
  const args = fake.calls.flatMap((call) => call.args).join("\n");
  for (const value of [film.title, film.handle, film.kitLabel, film.card[0].big]) assert.ok(!args.includes(value));
  film.year = "2026; echo synthetic";
  fs.writeFileSync(path.join(outDir, "film.json"), JSON.stringify(film));
  await assert.rejects(publish({ outDir, run: () => assert.fail("Invalid film must run no commands") }), /4 digit number/);
});

test("dryRun builds the placeholder site, runs no command and writes no share record", async (t) => {
  const { outDir } = fixture(t);
  const result = await publish({ outDir, dryRun: true, run: () => assert.fail("Dry run must not execute a command") });
  assert.equal(result.repo, "your-login/agent-wrapped-2026");
  assert.equal(result.url, "https://your-login.github.io/agent-wrapped-2026/");
  assert.equal(result.created, false);
  assert.ok(result.steps.some((step) => step.includes(path.join(outDir, "site"))));
  assert.ok(fs.readFileSync(path.join(outDir, "site", "index.html"), "utf8").includes(result.url));
  assert.ok(!fs.existsSync(path.join(outDir, "share.json")));
});

function cli(outDir, args = []) {
  return spawnSync(process.execPath, [path.join(ROOT, "scripts", "publish.mjs"), "--out", outDir, ...args], {
    cwd: outDir,
    encoding: "utf8",
    env: { ...process.env, PATH: outDir },
  });
}

test("the CLI exits 2 for a missing film with the check command", (t) => {
  const { outDir } = fixture(t);
  fs.unlinkSync(path.join(outDir, "film.json"));
  const result = cli(outDir, ["--yes"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Missing film.json/);
  assert.match(result.stderr, /node scripts\/check.mjs/);
});

test("the CLI exits 2 for a missing video with the render command", (t) => {
  const { outDir } = fixture(t);
  fs.unlinkSync(path.join(outDir, "agent-wrapped.mp4"));
  const result = cli(outDir);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Missing agent-wrapped.mp4/);
  assert.match(result.stderr, /node scripts\/render.mjs/);
});

test("the CLI requires consent, lists public content and exits 3 without building", (t) => {
  const { outDir } = fixture(t);
  const result = cli(outDir);
  assert.equal(result.status, 3);
  for (const text of ["<login>/agent-wrapped-2026", "agent-wrapped.mp4", "Unattended", "@nightshift", "41.3B tokens", "287 active days", "3 AM peak hour", "3 agents"]) {
    assert.ok(result.stdout.includes(text));
  }
  assert.ok(result.stdout.endsWith("Nothing was published. Run again with --yes once the person has agreed.\n"));
  assert.equal(result.stderr, "");
  assert.ok(!fs.existsSync(path.join(outDir, "site")));
  assert.ok(!fs.existsSync(path.join(outDir, "share.json")));
});

test("the CLI dry run exits 0 and prints steps and the build folder", (t) => {
  const { outDir } = fixture(t);
  const result = cli(outDir, ["--dry-run"]);
  assert.equal(result.status, 0);
  assert.ok(result.stdout.includes(path.join(outDir, "site")));
  assert.match(result.stdout, /Would push one fresh commit/);
  assert.equal(result.stderr, "");
});

test("the CLI reports invalid JSON and arguments with exit 1", (t) => {
  const { outDir } = fixture(t);
  fs.writeFileSync(path.join(outDir, "film.json"), "not JSON");
  let result = cli(outDir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /film.json is not valid JSON/);
  for (const args of [["--unknown"], ["--out"], ["--out", ""]]) {
    result = cli(outDir, args);
    assert.equal(result.status, 1);
    assert.ok(result.stderr.length > 0);
  }
});

test("the CLI --yes prints live steps and the URL through an injected publisher", async (t) => {
  const { outDir } = fixture(t);
  const output = [];
  const errors = [];
  const status = await main(["--out", outDir, "--yes"], {
    stdout: { write: (text) => output.push(text) },
    stderr: { write: (text) => errors.push(text) },
    publish: async ({ outDir: target, dryRun, log }) => {
      assert.equal(target, outDir);
      assert.equal(dryRun, false);
      log("Synthetic publication step.");
      assert.deepEqual(output, ["Synthetic publication step.\n"]);
      return { url: BASE, repo: REPO };
    },
  });
  assert.equal(status, 0);
  assert.deepEqual(output, ["Synthetic publication step.\n", BASE + "\n"]);
  assert.deepEqual(errors, []);
});

test("the CLI --yes returns exit 1 and error text on publication failure", async (t) => {
  const { outDir } = fixture(t);
  const output = [];
  const errors = [];
  const status = await main(["--out", outDir, "--yes"], {
    stdout: { write: (text) => output.push(text) },
    stderr: { write: (text) => errors.push(text) },
    publish: async () => { throw new Error("Synthetic publication failure. Try again."); },
  });
  assert.equal(status, 1);
  assert.deepEqual(errors, ["Synthetic publication failure. Try again.\n"]);
  assert.deepEqual(output, []);
});

test("readFilm rejects a linked film.json before reading it", (t) => {
  const { outDir } = fixture(t);
  fs.unlinkSync(path.join(outDir, "film.json"));
  fs.symlinkSync(path.join(outDir, "private.json"), path.join(outDir, "film.json"));
  assert.throws(() => readFilm({ outDir }), /regular file/);
});

test("publish validates the optional poster before running any command", async (t) => {
  const { outDir } = fixture(t);
  fs.unlinkSync(path.join(outDir, "poster.jpg"));
  fs.symlinkSync(path.join(outDir, "private.json"), path.join(outDir, "poster.jpg"));
  await assert.rejects(publish({ outDir, run: () => assert.fail("Invalid media must run no commands") }), /regular file/);
});
