import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { DEFAULT_OUT } from "./lib/catalog.mjs";
import { publish, readFilm } from "./lib/publish.mjs";

export async function main(args = process.argv.slice(2), { publish: publishSite = publish, stdout = process.stdout, stderr = process.stderr } = {}) {
  try {
    const { values } = parseArgs({
      args,
      options: { out: { type: "string" }, "dry-run": { type: "boolean" }, yes: { type: "boolean" } },
      allowPositionals: false,
    });
    if (values.out !== undefined && !values.out.trim()) throw new Error("--out needs a folder. Run node scripts/publish.mjs --out dir.");
    const outDir = path.resolve(values.out || DEFAULT_OUT);
    const film = readFilm({ outDir });
    if (!values.yes && !values["dry-run"]) {
      stdout.write([
        `This will publish to the public repository <login>/agent-wrapped-${film.year}.`,
        "It creates the repository or replaces its main branch if this tool made it.",
        "Public files: index.html, agent-wrapped.mp4, poster.jpg when present, .nojekyll and README.md.",
        `Title: ${film.title.replace(/\|/g, " ")}`,
        `Genre: ${film.kitLabel}`,
        ...(film.handle ? [`Handle: ${film.handle}`] : []),
        ...(film.covers ? [`Date range: ${film.covers}`] : []),
        ...film.card.map((item) => `${item.big} ${item.label}`),
        "Nothing was published. Run again with --yes once the person has agreed.",
        "",
      ].join("\n"));
      return 3;
    }
    const result = await publishSite({ outDir, dryRun: Boolean(values["dry-run"]), log: (text) => stdout.write(text + "\n") });
    if (!values["dry-run"]) stdout.write(result.url + "\n");
    return 0;
  } catch (error) {
    stderr.write(error.message + "\n");
    return error.exitCode === 2 ? 2 : 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
