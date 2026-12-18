import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { DEFAULT_OUT, REPO, ROOT } from "./catalog.mjs";
import { escapeHtml, readJson, writeJson } from "./util.mjs";

const REPO_URL = `https://${REPO}`;
const MAKE_LINE = `Read ${REPO_URL} and make my Agent Wrapped.`;
const GH_HELP = "Install the GitHub CLI from https://cli.github.com and run gh auth login, then try again.";

function validateFilm(film) {
  if (!film || typeof film !== "object" || Array.isArray(film)) {
    throw new Error("film.json must contain a film object. Run node scripts/check.mjs again.");
  }
  if (typeof film.year !== "number" || !Number.isInteger(film.year) || !/^\d{4}$/.test(String(film.year))) {
    throw new Error("film.year must be a 4 digit number. Run node scripts/check.mjs again.");
  }
  for (const key of ["title", "kitLabel"]) {
    if (typeof film[key] !== "string" || !film[key].trim()) {
      throw new Error(`film.${key} must be a non-empty string. Run node scripts/check.mjs again.`);
    }
  }
  for (const key of ["handle", "covers"]) {
    if (film[key] !== undefined && typeof film[key] !== "string") {
      throw new Error(`film.${key} must be a string when present. Run node scripts/check.mjs again.`);
    }
  }
  if (!Array.isArray(film.card) || film.card.length !== 4 || film.card.some((item) =>
    !item || typeof item.big !== "string" || !item.big.trim() || typeof item.label !== "string" || !item.label.trim())) {
    throw new Error("film.card must contain four stats with big and label strings. Run node scripts/check.mjs again.");
  }
  return film;
}

function inputFile(outDir, name, command, optional = false) {
  const file = path.join(outDir, name);
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    if (optional) return null;
    const missing = new Error(`Missing ${name}. Run node scripts/${command}.mjs --out ${JSON.stringify(outDir)} first.`);
    missing.exitCode = 2;
    throw missing;
  }
  if (!stat.isFile()) throw new Error(`${name} must be a regular file, not a link or folder. Run node scripts/${command}.mjs again.`);
  return file;
}

export function readFilm({ outDir = DEFAULT_OUT } = {}) {
  const file = inputFile(outDir, "film.json", "check");
  let film;
  try {
    film = readJson(file);
  } catch {
    throw new Error("film.json is not valid JSON. Run node scripts/check.mjs again.");
  }
  validateFilm(film);
  inputFile(outDir, "agent-wrapped.mp4", "render");
  inputFile(outDir, "poster.jpg", "render", true);
  return film;
}

function publicUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("The page URL must be an absolute HTTP or HTTPS URL. Check the GitHub Pages settings and try again.");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("The page URL must be an HTTP or HTTPS URL without credentials, a query or a fragment.");
  }
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url.href;
}

export function buildSite({ outDir = DEFAULT_OUT, film, baseUrl }) {
  validateFilm(film);
  const url = publicUrl(baseUrl);
  const video = inputFile(outDir, "agent-wrapped.mp4", "render");
  const poster = inputFile(outDir, "poster.jpg", "render", true);
  const title = film.title.replace(/\|/g, " ");
  const values = {
    title,
    pageTitle: `${title} | Agent Wrapped ${film.year}`,
    year: film.year,
    genre: "Reviewed by their own coding agents",
    handle: film.handle || "",
    covers: film.covers || "",
    description: `A year with coding agents. ${film.card.map((item) => `${item.big} ${item.label}`).join(", ")}.`,
    baseUrl: url,
    videoUrl: new URL("agent-wrapped.mp4", url).href,
    posterUrl: poster ? new URL("poster.jpg", url).href : "",
    posterAlt: `${title}, Agent Wrapped end card`,
    videoAlt: `${title}, Agent Wrapped trailer`,
    repoUrl: REPO_URL,
    makeLine: MAKE_LINE,
  };
  film.card.forEach((item, index) => {
    values[`card${index}Big`] = item.big;
    values[`card${index}Label`] = item.label;
  });
  let template = fs.readFileSync(path.join(ROOT, "share", "public.html"), "utf8");
  if (!poster) {
    template = template.replace(/^.*(?:og:image|twitter:image).*\n/gm, "").replace(' poster="poster.jpg"', "");
  }
  if (!values.handle) template = template.replace(/^.*<p class="who">.*\n/gm, "");
  if (!values.covers) template = template.replace(/^.*<p class="covers">.*\n/gm, "");
  const html = template.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    if (!(key in values)) throw new Error(`Unknown public page placeholder: ${key}`);
    return escapeHtml(values[key]);
  });
  const siteDir = path.resolve(outDir, "site");
  fs.rmSync(siteDir, { recursive: true, force: true });
  fs.mkdirSync(siteDir, { recursive: true });
  fs.writeFileSync(path.join(siteDir, "index.html"), html);
  fs.copyFileSync(video, path.join(siteDir, "agent-wrapped.mp4"));
  if (poster) fs.copyFileSync(poster, path.join(siteDir, "poster.jpg"));
  fs.writeFileSync(path.join(siteDir, ".nojekyll"), "");
  const preview = poster
    ? `<a href="${escapeHtml(url)}"><img src="${escapeHtml(values.posterUrl)}" alt="${escapeHtml(values.posterAlt)}"></a>`
    : `<a href="${escapeHtml(url)}">Watch the trailer</a>`;
  fs.writeFileSync(path.join(siteDir, "README.md"), `<h1>${escapeHtml(title)}</h1>\n\n${preview}\n\nPaste this into your coding agent:\n\n\`\`\`text\n${MAKE_LINE}\n\`\`\`\n`);
  return siteDir;
}

function execute(command, args, options = {}) {
  return new Promise((resolve) => {
    execFile(command, args, { ...options, shell: false }, (error, stdout, stderr) => {
      resolve({ code: error ? Number.isInteger(error.code) ? error.code : 1 : 0, stdout, stderr });
    });
  });
}

function jsonResponse(result, action) {
  try {
    const value = JSON.parse(result.stdout);
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {}
  throw new Error(`GitHub returned an invalid response while ${action}. Try again.`);
}

function hasStatus(result, status) {
  const text = `${result.stdout || ""}\n${result.stderr || ""}`;
  if (new RegExp(`HTTP\\s+${status}\\b`, "i").test(text)) return true;
  try {
    return String(JSON.parse(result.stdout).status) === String(status);
  } catch {
    return false;
  }
}

export async function publish({ outDir = DEFAULT_OUT, dryRun = false, run = execute, log = () => {}, sleep = setTimeout } = {}) {
  const film = readFilm({ outDir });
  const steps = [];
  const step = (text) => { steps.push(text); log(text); };
  if (dryRun) {
    const repo = `your-login/agent-wrapped-${film.year}`;
    const url = `https://your-login.github.io/agent-wrapped-${film.year}/`;
    const siteDir = buildSite({ outDir, film, baseUrl: url });
    step("Would check the GitHub CLI and sign-in, then read the GitHub account.");
    step(`Would create the public repository ${repo} with the agent-wrapped topic, or check that topic before replacing it.`);
    step(`Built the site at ${siteDir}.`);
    step("Would push one fresh commit to main, replacing the branch, with a GitHub noreply email.");
    step("Would enable GitHub Pages and wait up to 3 minutes for the page to build.");
    step("Would write the public URL and repository to share.json.");
    return { url, repo, created: false, steps };
  }
  const checked = async (command, args, action, options) => {
    const result = await run(command, args, options);
    if (result.code !== 0) throw new Error(`Could not ${action}. Check your GitHub access and try again.`);
    return result;
  };
  step("Check the GitHub CLI and sign-in.");
  try {
    for (const args of [["--version"], ["auth", "status"]]) {
      if ((await run("gh", args)).code !== 0) throw new Error(GH_HELP);
    }
  } catch {
    throw new Error(GH_HELP);
  }
  step("Read the GitHub account.");
  const user = jsonResponse(await checked("gh", ["api", "user"], "read the GitHub account"), "reading the account");
  if (typeof user.login !== "string" || !/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(user.login) || !Number.isSafeInteger(user.id) || user.id <= 0) {
    throw new Error("GitHub returned an invalid account login or id. Run gh auth login and try again.");
  }
  const repo = `${user.login}/agent-wrapped-${film.year}`;
  let url = `https://${user.login}.github.io/agent-wrapped-${film.year}/`;
  step(`Check ownership of ${repo}.`);
  const found = await run("gh", ["api", `repos/${repo}`]);
  let created = false;
  if (found.code !== 0) {
    if (!hasStatus(found, 404)) throw new Error("Could not check the repository. Check your GitHub access and try again. Nothing was changed.");
    step(`Create the public repository ${repo}.`);
    await checked("gh", ["repo", "create", repo, "--public", "--description", `Agent Wrapped ${film.year}. Make yours at ${REPO_URL}.`], "create the public repository");
    created = true;
    step("Mark the repository with the agent-wrapped topic.");
    await checked("gh", ["api", "-X", "PUT", `repos/${repo}/topics`, "-f", "names[]=agent-wrapped"], "set the repository topic");
  } else {
    const topics = jsonResponse(await checked("gh", ["api", `repos/${repo}/topics`], "read the repository topics"), "reading the repository topics");
    if (!Array.isArray(topics.names) || !topics.names.includes("agent-wrapped")) {
      throw new Error(`The repository ${repo} was not made by this tool and nothing was changed. Use a different year or rename the existing repository yourself.`);
    }
  }
  const siteDir = buildSite({ outDir, film, baseUrl: url });
  step(`Built the site at ${siteDir}.`);
  step(`Push a fresh commit to ${repo} on main, replacing the branch.`);
  const options = { cwd: siteDir };
  const email = `${user.id}+${user.login}@users.noreply.github.com`;
  try {
    await checked("git", ["init", "-b", "main"], "initialize the site repository", options);
    await checked("git", ["add", "-A"], "stage the public site", options);
    await checked("git", ["-c", `user.name=${user.login}`, "-c", `user.email=${email}`, "commit", "-m", `Publish Agent Wrapped ${film.year}`], "commit the public site", {
      ...options,
      env: { ...process.env, GIT_AUTHOR_NAME: user.login, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: user.login, GIT_COMMITTER_EMAIL: email },
    });
    await checked("git", ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential", "push", "--force", `https://github.com/${repo}.git`, "main"], "push the public site", options);
  } finally {
    fs.rmSync(path.join(siteDir, ".git"), { recursive: true, force: true });
  }
  step("Enable GitHub Pages.");
  const pages = await run("gh", ["api", "-X", "POST", `repos/${repo}/pages`, "-f", "source[branch]=main", "-f", "source[path]=/"]);
  if (pages.code !== 0 && !([409, 422].some((status) => hasStatus(pages, status)) && /already (?:exists|enabled)|already been (?:created|enabled)/i.test(`${pages.stdout}\n${pages.stderr}`))) {
    throw new Error("Could not enable GitHub Pages. Check the repository's Pages settings and try again.");
  }
  step("Wait for GitHub Pages to build.");
  let built = false;
  for (let attempt = 0; attempt <= 36; attempt++) {
    const page = jsonResponse(await checked("gh", ["api", `repos/${repo}/pages`], "read the GitHub Pages build status"), "reading the Pages build status");
    if (page.html_url) url = publicUrl(page.html_url);
    if (page.status === "built") { built = true; break; }
    if (attempt < 36) await sleep(5000);
  }
  if (!built) step("The page may need a few more minutes. Open the URL again shortly.");
  writeJson(path.join(outDir, "share.json"), { url, repo, published_at: new Date().toISOString() });
  step("Saved the public URL and repository to share.json.");
  return { url, repo, created, steps };
}
