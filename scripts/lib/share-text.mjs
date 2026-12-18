export function xLength(text) {
  return Array.from(String(text).replace(/https?:\/\/[^\s]+/g, "x".repeat(23))).length;
}

export function fitX(text, limit = 280) {
  const parts = String(text).match(/https?:\/\/[^\s]+|[^]/gu) || [];
  if (xLength(text) <= limit) return String(text);
  let result = "";
  let size = 0;
  for (const part of parts) {
    const length = /^https?:\/\//.test(part) ? 23 : 1;
    if (size + length > limit - 1) break;
    result += part;
    size += length;
  }
  return result.trimEnd() + "…";
}

export function postText(film, { url } = {}) {
  const title = film.title.replace(/\|/g, " ").replace(/\s+/g, " ").trim();
  const stats = film.card.slice(0, 3).map(({ big, label }) => `${big} ${label}.`).join(" ");
  const make = (name) => `My ${film.year} with coding agents, as a ${film.kitLabel.toLowerCase()} trailer: "${name}".\n\n${stats}\n\nWhat genre was your year? https://${film.repo}${url ? `\n${url}` : ""}`;
  const budget = Math.max(0, 280 - xLength(make("")));
  return fitX(make(xLength(title) > budget ? fitX(title, budget) : title));
}

export function validateMastodonHost(host) {
  if (typeof host !== "string" || host.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(host)) {
    throw new Error("Enter a bare Mastodon server name, such as mastodon.social, without https:// or a path.");
  }
  return host.toLowerCase();
}

export function intents(text, { url, mastodonHost } = {}) {
  const encoded = encodeURIComponent(text);
  const host = mastodonHost ? validateMastodonHost(mastodonHost) : null;
  return [
    { id: "x", label: "X", href: `https://x.com/intent/post?text=${encodeURIComponent(fitX(text))}` },
    { id: "linkedin", label: "LinkedIn", href: `https://www.linkedin.com/feed/?shareActive=true&text=${encoded}` },
    { id: "bluesky", label: "Bluesky", href: `https://bsky.app/intent/compose?text=${encoded}` },
    { id: "threads", label: "Threads", href: `https://www.threads.com/intent/post?text=${encoded}` },
    { id: "mastodon", label: "Mastodon", needsHost: !host, href: host ? `https://${host}/share?text=${encoded}` : null },
    { id: "reddit", label: "Reddit", needsUrl: !url, href: url ? `https://www.reddit.com/submit?url=${encodeURIComponent(url)}&title=${encoded}` : null },
    { id: "hn", label: "Hacker News", needsUrl: !url, href: url ? `https://news.ycombinator.com/submitlink?u=${encodeURIComponent(url)}&t=${encoded}` : null },
  ].map((intent) => ({ needsUrl: false, needsHost: false, ...intent }));
}

export function shareTextScript() {
  return [xLength, fitX, postText, validateMastodonHost, intents].map((fn) => fn.toString()).join("\n");
}
