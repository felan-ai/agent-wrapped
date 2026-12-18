import fs from "node:fs";

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
}

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// Ends a CLI run with a message on stderr. Codes: 1 bad input, 2 missing prerequisite, 3 needs the person's go-ahead.
export function fail(message, code = 1) {
  process.stderr.write(message.trimEnd() + "\n");
  process.exit(code);
}
