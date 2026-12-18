import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { KIT_IDS, ROOT } from "../scripts/lib/catalog.mjs";
import { readJson } from "../scripts/lib/util.mjs";

const film = (name) => path.join(ROOT, "film", name);

function load(name) {
  const window = {};
  vm.runInNewContext(fs.readFileSync(film(name), "utf8"), { window });
  return window;
}

test("the film has a kit for every genre in the catalog, and no others", () => {
  assert.deepEqual(Object.keys(load("trailer.js").AWT.KITS).sort(), [...KIT_IDS].sort());
});

test("every sound a kit uses exists in film/audio", () => {
  const { KITS, SFX } = load("trailer.js").AWT;
  for (const [id, kit] of Object.entries(KITS)) {
    assert.ok(fs.existsSync(film(`audio/bed-${id}.mp3`)), `bed for ${id}`);
    for (const name of Object.values(kit.sfx).filter(Boolean)) {
      assert.ok(SFX[name], `${id} uses an unknown sound: ${name}`);
      assert.ok(fs.existsSync(film(`audio/sfx-${name}.mp3`)), `file for ${name}`);
    }
  }
});

test("the shot grid adds up to the composition's length", () => {
  const { GRID } = load("trailer.js").AWT;
  const html = fs.readFileSync(film("index.html"), "utf8");
  assert.equal(Number(html.match(/data-duration="([\d.]+)"/)[1]), GRID.total);
  const starts = [GRID.hook, GRID.cast, GRID.montage, GRID.hush, GRID.title, GRID.quotes, GRID.end, GRID.total];
  assert.deepEqual(starts, [...starts].sort((a, b) => a - b));
});

test("the sample shown without a film object matches the film contract", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(load("sample.js").AW_SAMPLE)), readJson(path.join(ROOT, "test/fixtures/film.sample.json")));
});

test("every display face the kits name is declared inline for the font resolver", () => {
  const css = fs.readFileSync(film("trailer.css"), "utf8");
  const html = fs.readFileSync(film("index.html"), "utf8");
  const families = new Set([...css.matchAll(/--(?:disp|text): "([^"]+)"/g)].map((m) => m[1]));
  assert.ok(families.size >= KIT_IDS.length);
  for (const family of families) assert.ok(html.includes(`font-family: "${family}"`), `${family} is missing from index.html`);
});
