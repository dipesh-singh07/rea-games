// Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scaffold } from "../lib/scaffold.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

test("STATUS names the Bevy version the ports are locked to", () => {
  const locked = new Set();
  for (const g of fs.readdirSync(path.join(root, "games"))) {
    const lock = path.join(root, "games", g, "ports/bevy/Cargo.lock");
    if (!fs.existsSync(lock)) continue;
    locked.add(fs.readFileSync(lock, "utf8").match(/name = "bevy"\nversion = "([^"]+)"/)[1]);
  }
  assert.equal(locked.size, 1, [...locked].join(", "));
  const [version] = locked;
  const status = read("docs/STATUS.md");
  assert.ok(status.includes(`Bevy ${version}`) || status.includes(`(${version}`), `STATUS never names Bevy ${version}`);
  for (const line of status.split("\n")) {
    if (/\b0\.19\b/.test(line)) assert.ok(line.includes(version), `STATUS gives Bevy 0.19 as current: ${line.slice(0, 120)}`);
  }
});

test("STATUS counts the paddle hits with spin the way GAME.md does", () => {
  const spec = read("games/paddles/GAME.md").match(/\| paddle hits \/ with spin \/ wall bounces \| ([\d,]+) \/ ([\d,]+)/);
  const status = read("docs/STATUS.md").replace(/\s+/g, " ").match(/([\d,]+) paddle hits \(([\d,]+) with spin\)/);
  assert.ok(spec && status);
  assert.deepEqual(status.slice(1), spec.slice(1));
});

// The names in a written list such as "(Bricks, Paddles, Snake and the 2048 Unity port)", whole, so "Mines" is not
// found inside "Cruel Mines".
const listed = (text) => new Set(text.split(/, | and (?:the )?/).map((s) => s.trim()));

test("STATUS lists every Windows-measured section in its opening", () => {
  const status = read("docs/STATUS.md");
  const opening = listed(status.split("\n## ")[0].replace(/\s+/g, " ").match(/measured on Windows say so \(([^)]*)\)/)[1]);
  const sections = status.split(/\n(?=## )/).slice(1).filter((s) => /(Measured|measured|Checked) on Windows/.test(s));
  // the name is the heading without its part in brackets: "## Rocks (space rocks)" gives "Rocks"
  const names = sections.map((s) => s.match(/^## (.*)/)[1].replace(/\s*\(.*\)\s*$/, ""));
  assert.ok(names.length >= 6, names.join(", "));
  for (const name of names) assert.ok(opening.has(name), `${name} is not in the opening list`);
});

// The README play table has one row per game, found by its play link; its first cell (without brackets) is the name.
function playRows() {
  const readme = read("README.md");
  const rows = {};
  for (const g of fs.readdirSync(path.join(root, "games"))) {
    const row = readme.split("\n").find((l) => l.startsWith("| ") && l.includes(`/play/${g}.html`));
    if (row) rows[g] = { row, name: row.split("|")[1].trim().replace(/\s*\(.*\)$/, "") };
  }
  return { readme, rows };
}
const gameJson = (g) => JSON.parse(read(`games/${g}/game.json`));
const withWeb = fs.readdirSync(path.join(root, "games")).filter((g) => fs.existsSync(path.join(root, "games", g, "game.json")) && gameJson(g).ports.web);

test("the README Engines table's Web row names every game with a web port", () => {
  const { readme, rows } = playRows();
  const row = readme.split("\n").find((l) => l.startsWith("| Web "));
  assert.ok(row, "no Web row in the Engines table");
  const web = listed(row.match(/every game \(([^)]*)\)/)[1]);
  assert.ok(withWeb.length >= 10, withWeb.join(", "));
  for (const g of withWeb) {
    assert.ok(rows[g], `${g} has no row in the README play table`);
    assert.ok(web.has(rows[g].name), `${rows[g].name} is not in the Web row`);
  }
});

test("the README play table names every port a game has", () => {
  const { rows } = playRows();
  const word = { web: "web", godot: "Godot", bevy: "Bevy", unity: "Unity" };
  for (const g of withWeb) {
    const verified = rows[g].row.split("|")[4];
    for (const port of Object.keys(gameJson(g).ports)) {
      assert.ok(word[port], `no README word for the ${port} port of ${g}`);
      assert.ok(verified.includes(word[port]), `${rows[g].name}'s play table row does not name its ${word[port]} port`);
    }
  }
});

test("NOTICE says where an original keeps its licence when it is not the folder root", () => {
  const notice = read("NOTICE");
  for (const g of fs.readdirSync(path.join(root, "originals"))) {
    if (fs.existsSync(path.join(root, "originals", g, "LICENSE"))) continue;
    const found = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(path.join(root, d), { withFileTypes: true })) {
        const p = `${d}/${e.name}`;
        if (e.isDirectory()) walk(p);
        else if (/^licen[cs]e(\.\w+)?$/i.test(e.name)) found.push(p);
      }
    };
    walk(`originals/${g}`);
    assert.ok(found.length > 0, g);
    for (const f of found) assert.ok(notice.replace(/\s+/g, " ").includes(f.replace(`originals/${g}/`, "")), `${f} is not named in NOTICE`);
  }
});

// The sections every GAME.md must have, read from docs/game-md.md so the spec stays the one source: the "### "
// headings under "Required sections, in order". The first one is the title line, not a "## " section. A section
// whose text says it can be omitted (Randomness) may be missing.
function requiredSections() {
  const spec = read("docs/game-md.md");
  const block = spec.split(/^## Required sections, in order$/m)[1].split(/^## /m)[0];
  const [title, ...sections] = block.split(/^### /m).slice(1).map((s) => ({ heading: s.split("\n")[0].trim(), optional: /\bomit it\b/i.test(s) }));
  assert.equal(title.heading, "Title and Original line");
  return sections;
}

// Returns null when `text` is a valid GAME.md, else a message saying what is wrong first. `file` only names it.
function checkGameMd(file, text) {
  const lines = text.split(/\r\n|\n|\r/);
  if (!/^# .+: behavior spec$/.test(lines[0])) return `${file}: the first line is "${lines[0]}", not "# <name>: behavior spec"`;
  // "## " lines inside a code fence are not headings. A fence closes only on the same marker, at least as long as
  // the opening one, with nothing after it but spaces (CommonMark), so a line like "```still-code" stays inside.
  let fence = null;
  const headings = [];
  let original = false;
  for (const line of lines.slice(1)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && marker[2].trim() === "") fence = null;
      continue;
    }
    if (marker && !(marker[1][0] === "`" && marker[2].includes("`"))) {
      fence = marker[1];
      continue;
    }
    if (/^## /.test(line)) headings.push(line.slice(3).trim());
    else if (headings.length === 0 && /^Original:/.test(line)) original = true;
  }
  if (!original) return `${file}: no "Original:" line after the title`;
  let last = -1;
  let lastName = "the title";
  for (const { heading, optional } of requiredSections()) {
    const at = headings.indexOf(heading);
    if (at === -1) {
      if (optional) continue;
      return `${file}: missing the "## ${heading}" section (it goes after ${lastName})`;
    }
    if (at < last) return `${file}: "## ${heading}" is out of order, it comes before "## ${lastName}" but must come after`;
    last = at;
    lastName = heading;
  }
  return null;
}

test("every GAME.md keeps the required sections in order", () => {
  const files = fs.readdirSync(path.join(root, "games")).map((g) => `games/${g}/GAME.md`).filter((f) => fs.existsSync(path.join(root, f)));
  assert.ok(files.length >= 10, files.join(", "));
  for (const f of files) assert.equal(checkGameMd(f, read(f)), null);
});

test("a GAME.md written by rea-games new has the required sections in order", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rea-games-docs-"));
  try {
    scaffold(dir, "demo");
    assert.equal(checkGameMd("games/demo/GAME.md", fs.readFileSync(path.join(dir, "games/demo/GAME.md"), "utf8")), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the GAME.md check names the file and the first heading that is missing or out of order", () => {
  const good = read("games/2048/GAME.md");
  assert.equal(checkGameMd("games/2048/GAME.md", good), null);
  assert.match(checkGameMd("games/2048/GAME.md", good.replace("## Quirks", "## Oddities")), /^games\/2048\/GAME\.md: missing the "## Quirks" section/);
  assert.match(checkGameMd("games/2048/GAME.md", good.replace("## Coverage", "## @@").replace("## Not covered", "## Coverage").replace("## @@", "## Not covered")), /^games\/2048\/GAME\.md: "## Not covered" is out of order/);
  assert.match(checkGameMd("x/GAME.md", good.replace("Original:", "Source:")), /no "Original:" line/);
  // a file saved with Windows line endings is still valid
  assert.equal(checkGameMd("x/GAME.md", good.replace(/\n/g, "\r\n")), null);
  // a line such as "```still-code" does not close a fence, so headings after it are still inside the code block
  const headingsStart = good.indexOf("\n## ");
  const fenced = good.slice(0, headingsStart) + "\n```text\n```still-code" + good.slice(headingsStart) + "\n```\n";
  assert.match(checkGameMd("x/GAME.md", fenced), /missing the "## /);
  assert.match(checkGameMd("x/GAME.md", good.replace("# 2048: behavior spec", "# 2048")), /first line/);
  // Randomness may be missing, as docs/game-md.md says; other required sections may not
  assert.equal(checkGameMd("x/GAME.md", good.replace("## Randomness (the tape order)", "## Extra")), null);
  // an extra section may sit anywhere
  assert.equal(checkGameMd("x/GAME.md", good.replace("## Quirks", "## Extra\n\n## Quirks")), null);
});

test("docs/index.html has exactly one h1 before the first h2", () => {
  const html = read("docs/index.html");
  assert.match(html, /header h1 \{[^}]*\bmargin:0\s*;/);
  assert.match(html, /header h1 \{[^}]*font-size:inherit/);
  const h1s = html.match(/<h1\b[^>]*>[\s\S]*?<\/h1>/g) ?? [];
  assert.equal(h1s.length, 1, `expected one <h1>, found ${h1s.length}`);
  assert.ok(h1s[0].includes('alt="rea-games"'), "h1 should name the site via the logo alt text");
  const firstH1 = html.indexOf("<h1");
  const firstH2 = html.indexOf("<h2");
  assert.ok(firstH1 !== -1 && firstH2 !== -1 && firstH1 < firstH2, "h1 must appear before the first h2");
});
