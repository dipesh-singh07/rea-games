// Turns each game's playable port into ONE html file (docs/play/<game>.html) that works from file:// and GitHub Pages.
// Module imports are inlined, `export` is dropped. Only relative "./x.mjs" imports are supported, and only
// `export const|let|var|function|class` and local `export { … }` lists: any other export stops the bundle.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { listGames, loadGame } from "../lib/verify.mjs";
import { blank, exportedNames, stripExports } from "./exported-names.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const modules = new Map();
const loading = [];
// Leading spaces or tabs are allowed: a page often indents the code inside its <script>.
const IMPORT = /^([ \t]*)import\s*\{([^}]*)\}\s*from\s*["'](\.\/[^"']+)["'];?([ \t]*(?:\/\/[^\n]*?|\/\*[^\n]*?\*\/))?\s*$/gm;
// Any import left after inlining would make the plain <script> fail to parse in the browser.
const LEFTOVER_IMPORT = /^[ \t]*import(?=[\s{*"'])[^\n]*/m;
// An export left after inlining has no binding to hand back (`export default`, `export *`, `export { … } from`).
// An export after a `;` or `}` on the same line (`const A = 1; export { A };`, `function f() {}export const Z = 1;`)
// is never stripped either; the part before that delimiter must hold no `//`, so the word in a line comment does not count.
const LEFTOVER_EXPORT = /^[ \t]*export\b[^\n]*|^(?:(?!\/\/)[^\n])*?[;}][ \t]*export\b[^\n]*/m;
function lineAt(text, at) {
  const start = text.lastIndexOf("\n", at) + 1;
  const end = text.indexOf("\n", at);
  return text.slice(start, end === -1 ? undefined : end);
}

function leftoverExport(body) {
  const at = blank(body).match(LEFTOVER_EXPORT)?.index;
  if (at === undefined) return undefined;
  return lineAt(body, at);
}
// Each module runs in its own function scope and hands back its named exports, so two files may
// both declare the same top-level name (the page and its logic module often both define W and H).
function inline(dir, file, out) {
  const full = path.join(dir, file);
  const cycle = loading.indexOf(full);
  if (cycle >= 0) {
    throw new Error(`circular import, the bundled page would read a module before it runs: ${[...loading.slice(cycle), full].map((f) => path.relative(root, f)).join(" -> ")}`);
  }
  if (modules.has(full)) return modules.get(full);
  const id = `__mod${modules.size}`;
  modules.set(full, id);
  const src = fs.readFileSync(full, "utf8");
  let names;
  try {
    names = exportedNames(src);
  } catch (e) {
    if (typeof e?.offset === "number") {
      throw new Error(`${path.relative(root, full)}: export not supported by the bundler: ${lineAt(src, e.offset).trim()}`, { cause: e });
    }
    throw e;
  }
  loading.push(full);
  const body = stripExports(imports(src, path.dirname(full), out));
  loading.pop();
  const left = leftoverExport(body);
  if (left) throw new Error(`${path.relative(root, full)}: export not supported by the bundler: ${left.trim()}`);
  out.push(`const ${id} = (() => {\n${body}\nreturn { ${names.join(", ")} };\n})();\n`);
  return id;
}
function imports(src, dir, out) {
  return src.replace(IMPORT, (_, indent, list, rel, trailing) => {
    const id = inline(dir, rel, out);
    const binds = list.split(",").map((x) => x.trim()).filter(Boolean).map((x) => x.replace(/\s+as\s+/, ": "));
    return `${indent}const { ${binds.join(", ")} } = ${id};${trailing ?? ""}`;
  });
}
// One page's html with its module script turned into a plain <script> holding every inlined module.
export function bundleHtml(html, htmlPath) {
  try {
    // Published pages share the docs logo; standalone web ports carry their own copy.
    html = html.replace('<link rel="icon" href="./favicon.png">', '<link rel="icon" href="../assets/logo.png">');
    return html.replace(/<script type="module">([\s\S]*?)<\/script>/, (_, body) => {
      const mods = [];
      const rest = imports(body, path.dirname(htmlPath), mods);
      return `<script>\n(() => {\n"use strict";\n${mods.join("")}${rest}\n})();\n</script>`;
    });
  } finally {
    modules.clear();
    loading.length = 0;
  }
}

export function leftoverImport(html) {
  return html.match(LEFTOVER_IMPORT)?.[0];
}

export function bundleAll(rootDir = root, { check = false } = {}) {
  if (!check) fs.mkdirSync(path.join(rootDir, "docs/play"), { recursive: true });
  let failed = false;
  const stale = [];
  const built = new Set();
  for (const g of listGames(rootDir)) {
    let dir, meta;
    try {
      ({ dir, meta } = loadGame(rootDir, g));
    } catch (e) {
      // One line naming the game.json, then the next game: its play page may exist, so it is not an orphan.
      // JSON.parse quotes the source around the error, line breaks included: keep it on one line.
      console.error(e.message.replace(/\r\n|\r|\n/g, "\\n"));
      built.add("docs/play/" + g + ".html");
      failed = true;
      continue;
    }
    const play = Object.values(meta.ports).find((p) => p.play)?.play;
    if (!play) continue;
    const htmlPath = path.join(dir, play);
    const page = "docs/play/" + g + ".html";
    built.add(page);
    let out;
    try {
      out = bundleHtml(fs.readFileSync(htmlPath, "utf8"), htmlPath);
    } catch (e) {
      console.error(`${page}: ${e.message}`);
      failed = true;
      continue;
    }
    const left = leftoverImport(out);
    if (left) {
      console.error(`${page}: import not inlined, the page will not load: ${left.trim()}`);
      failed = true;
      continue;
    }
    if (check) {
      const file = path.join(rootDir, page);
      if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== out) stale.push(page);
    } else {
      fs.writeFileSync(path.join(rootDir, page), out);
      console.log("wrote " + page, out.length, "bytes");
    }
  }
  const playDir = path.join(rootDir, "docs/play");
  const orphans = check && fs.existsSync(playDir)
    ? fs.readdirSync(playDir).filter((f) => f.endsWith(".html") && !built.has("docs/play/" + f)).map((f) => "docs/play/" + f)
    : [];
  return { failed, stale, orphans };
}

const USAGE = `usage: node scripts/bundle.mjs           rebuild docs/play/*.html from the web ports
       node scripts/bundle.mjs --check   say which play pages are stale or have no game, write nothing
`;

function main() {
  const args = process.argv.slice(2);
  const extra = args.filter((a) => !["--check", "--help", "-h"].includes(a));
  if (extra.length) {
    console.error(`bundle.mjs: unknown option "${extra[0]}"`);
    process.exit(2);
  }
  if (args.includes("--help") || args.includes("-h")) {
    console.log(USAGE);
    return;
  }
  const check = args.includes("--check");
  const { failed, stale, orphans } = bundleAll(root, { check });
  if (check) {
    for (const page of stale) console.log("stale " + page);
    if (stale.length) console.log("run: node scripts/bundle.mjs to rebuild");
    for (const page of orphans) console.log("orphan " + page);
    if (orphans.length) console.log("no game builds these pages: delete them");
    // After an error the page it names was not checked, so the line only speaks for the others.
    if (!stale.length && !orphans.length) console.log(failed ? "all other play pages up to date" : "all play pages up to date");
  }
  if (failed || stale.length || orphans.length) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
