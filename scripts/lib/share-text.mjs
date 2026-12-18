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
  const make = (name) => `My coding agents made a trailer about my ${film.year}: "${name}".\n\n${stats}\n\nWhat would your agents say about you? https://${film.repo}${url ? `\n${url}` : ""}`;
  const budget = Math.max(0, 280 - xLength(make("")));
  return fitX(make(xLength(title) > budget ? fitX(title, budget) : title));
}

export function intents(text, { url } = {}) {
  const encoded = encodeURIComponent(text);
  return [
    { id: "x", label: "X", needsUrl: false, href: `https://x.com/intent/post?text=${encodeURIComponent(fitX(text))}` },
    { id: "linkedin", label: "LinkedIn", needsUrl: false, href: `https://www.linkedin.com/feed/?shareActive=true&text=${encoded}` },
    { id: "reddit", label: "Reddit", needsUrl: !url, href: url ? `https://www.reddit.com/submit?url=${encodeURIComponent(url)}&title=${encoded}` : null },
    { id: "hn", label: "Hacker News", needsUrl: !url, href: url ? `https://news.ycombinator.com/submitlink?u=${encodeURIComponent(url)}&t=${encoded}` : null },
  ];
}

export function shareTextScript() {
  return [xLength, fitX, postText, intents].map((fn) => fn.toString()).join("\n");
}
