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

export function postText(film) {
  const title = film.title.replace(/\|/g, " ").replace(/\s+/g, " ").trim();
  const stats = film.card.slice(0, 3).map(({ big, label }) => `${big} ${label}.`).join(" ");
  const make = (name) => `My coding agents made a trailer about my ${film.year}: "${name}".\n\n${stats}\n\nWhat would your agents say about you? https://${film.repo}`;
  const budget = Math.max(0, 280 - xLength(make("")));
  return fitX(make(xLength(title) > budget ? fitX(title, budget) : title));
}

export function intents(text) {
  return [
    { id: "x", label: "X", href: `https://x.com/intent/post?text=${encodeURIComponent(fitX(text))}` },
    { id: "linkedin", label: "LinkedIn", href: `https://www.linkedin.com/feed/?shareActive=true&text=${encodeURIComponent(text)}` },
  ];
}

export function shareTextScript() {
  return [xLength, fitX, postText, intents].map((fn) => fn.toString()).join("\n");
}
