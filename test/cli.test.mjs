import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = { ...process.env, NO_COLOR: "1" };
delete env.FORCE_COLOR;
const run = (...args) => spawnSync(process.execPath, [path.join(root, "bin", "rea-games.mjs"), ...args], { encoding: "utf8", env });

// The trace of CASE below, embedded in the test port: verify no longer sends
// the recorded trace to ports, so a test port that needs it must know it.
const CASE_TRACE = [{ s: 0 }, { s: 1 }];
const ECHO_PORT = `let s = "";
process.stdin.on("data", (d) => (s += d));
process.stdin.on("end", () => {
  const c = JSON.parse(s);
  process.stdout.write(JSON.stringify({ trace: ${JSON.stringify(CASE_TRACE)}, tapeUsed: c.tape.length }));
});
`;
const CASE = JSON.stringify({ inputs: [0], tape: [], trace: CASE_TRACE });
const STUB_RECORD = `export function record() { return { cases: 0 }; }\n`;
const gzipped = (text) => zlib.gzipSync(text);

// bin/ and lib/ in a temporary root, so no command here can touch the real games. Every game has an echo web port;
// `ports` replaces the ports of a game, `cases` is { file: contents } and `record` the source of its record.mjs.
function cliRoot(games = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rea-games-cli-")));
  for (const p of ["bin", "lib"]) fs.cpSync(path.join(root, p), path.join(dir, p), { recursive: true });
  fs.cpSync(path.join(root, "package.json"), path.join(dir, "package.json"));
  for (const [name, g] of Object.entries(games)) {
    const game = path.join(dir, "games", name);
    fs.mkdirSync(path.join(game, "cases"), { recursive: true });
    fs.mkdirSync(path.join(game, "ports", "web"), { recursive: true });
    fs.writeFileSync(path.join(game, "ports", "web", "run.mjs"), ECHO_PORT);
    const ports = g.ports ?? { web: { cmd: ["node", "ports/web/run.mjs"] } };
    const meta = { name, original: { repo: "test/test", license: "MIT" }, record: "record.mjs", ports };
    if (g.original === null) delete meta.original;
    if (g.record === null) delete meta.record;
    fs.writeFileSync(path.join(game, "game.json"), JSON.stringify(meta));
    fs.writeFileSync(path.join(game, "record.mjs"), g.record ?? STUB_RECORD);
    for (const [f, contents] of Object.entries(g.cases ?? {})) fs.writeFileSync(path.join(game, "cases", f), contents);
  }
  return {
    dir,
    games: path.join(dir, "games"),
    cases: (name) => path.join(dir, "games", name, "cases"),
    files: (name) => fs.readdirSync(path.join(dir, "games", name, "cases")).sort(),
    run: (...args) => spawnSync(process.execPath, [path.join(dir, "bin", "rea-games.mjs"), ...args], { encoding: "utf8", env }),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

// Runs fn with a temporary root and removes it afterwards.
const withRoot = (games, fn) => {
  const r = cliRoot(games);
  try {
    return fn(r);
  } finally {
    r.cleanup();
  }
};

const names = (games) => Object.keys(games).sort().join(", ");
const two = { aaa: { cases: { "one.json": CASE } }, bbb: { cases: { "one.json": CASE, "two.json": CASE, "three.json": CASE } } };

test("record with no game prints its usage and exits 2", () => {
  withRoot(two, (r) => {
    const x = r.run("record");
    assert.equal(x.status, 2);
    assert.equal(x.stderr.trim(), `usage: rea-games record <game>   (games: ${names(two)})`);
  });
});

test("an unknown game name gets a readable error, not ENOENT", () => {
  withRoot(two, (r) => {
    const x = r.run("verify", "nope");
    assert.equal(x.status, 1);
    assert.equal(x.stderr.trim(), `no game "nope" (games: ${names(two)}). Create one with: rea-games new nope`);
    assert.doesNotMatch(x.stderr, /ENOENT/);
  });
});

test("an unknown command is named on the first line of stderr and exits 2", () => {
  const r = run("frobnicate");
  assert.equal(r.status, 2);
  assert.equal(r.stderr.split("\n")[0], 'rea-games: unknown command "frobnicate"');
  assert.match(r.stderr, /rea-games verify <game\|all>/);
});

test("--version and -v print the version from package.json", () => {
  const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  for (const flag of ["--version", "-v"]) {
    const r = run(flag);
    assert.equal(r.status, 0, flag);
    assert.equal(r.stdout, `${version}\n`, flag);
  }
});

test("--help mentions --version", () => {
  const r = run("--help");
  assert.equal(r.status, 0);
  const lines = r.stdout.split("\n");
  const column = (start) => { const l = lines.find((x) => x.startsWith(start)); assert.ok(l, start); return start.length + l.slice(start.length).search(/\S/); };
  const col = column("  rea-games list");
  assert.equal(column("  rea-games --version, -v"), col);
  assert.equal(column("  rea-games --help, -h"), col);
  assert.match(r.stdout, /^  rea-games --version, -v +print the version from package\.json$/m);
  assert.match(r.stdout, /^  rea-games --help, -h +show this help, on its own or after any command$/m);
});

test("--help and -h after a command print the help and exit 0", () => {
  withRoot(two, (r) => {
    for (const args of [["-h"], ["verify", "--help"], ["verify", "--port", "web", "-h"], ["new", "--help"], ["record", "-h"]]) {
      const x = r.run(...args);
      assert.equal(x.status, 0, args.join(" "));
      assert.match(x.stdout, /^rea-games: reverse-engineer/, args.join(" "));
    }
  });
});

test("new with no name prints its usage and exits 2", () => {
  withRoot({}, (r) => {
    const x = r.run("new");
    assert.equal(x.status, 2);
    assert.equal(x.stderr.trim(), "usage: rea-games new <game>   (lowercase letters, digits and dashes)");
  });
});

test("new with an invalid name keeps the name-rule error and exits 1", () => {
  withRoot({}, (r) => {
    const x = r.run("new", "Bad_Name");
    assert.equal(x.status, 1);
    assert.match(x.stderr, /^game names are lowercase letters, digits and dashes$/m);
  });
});

test("new all is refused, because verify, pack and record read all as every game", () => {
  withRoot({}, (r) => {
    const x = r.run("new", "all");
    assert.equal(x.status, 1);
    assert.match(x.stderr, /^"all" is reserved: /m);
    assert.equal(fs.existsSync(path.join(r.games, "all")), false);
  });
});

// A game whose recorder is the given source, with two packed cases.
const demo = (record, cases = { "a.json.gz": gzipped('{"case":"a"}'), "b.json.gz": gzipped('{"case":"b"}') }) => ({ demo: { record, cases } });

test("a record that throws keeps the packed cases", () => {
  withRoot(demo(`export async function record() { throw new Error("recorder broke"); }\n`), (r) => {
    const before = r.files("demo").map((f) => [f, fs.readFileSync(path.join(r.cases("demo"), f))]);
    const x = r.run("record", "demo");
    assert.equal(x.status, 1);
    assert.match(x.stderr, /recorder broke/);
    assert.deepEqual(r.files("demo").map((f) => [f, fs.readFileSync(path.join(r.cases("demo"), f))]), before);
  });
});

test("a record that fails with a timer left running still exits 1 with its message", () => {
  withRoot(demo(`setInterval(() => {}, 1000);\nexport async function record() { throw new Error("recorder broke"); }\n`), (r) => {
    const x = spawnSync(process.execPath, [path.join(r.dir, "bin", "rea-games.mjs"), "record", "demo"], { encoding: "utf8", env, timeout: 15000 });
    assert.equal(x.error, undefined);
    assert.equal(x.status, 1);
    assert.match(x.stderr, /^recorder broke$/m);
  });
});

test("a record whose recorder cannot be imported keeps the packed cases", () => {
  withRoot(demo(`import "rea-games-no-such-module";\nexport function record() {}\n`), (r) => {
    const x = r.run("record", "demo");
    assert.equal(x.status, 1);
    assert.deepEqual(r.files("demo"), ["a.json.gz", "b.json.gz"]);
  });
});

test("a game.json with no record field fails with a message naming the file and field", () => {
  withRoot(demo(null, { "a.json.gz": gzipped('{"case":"a"}') }), (r) => {
    const before = r.files("demo");
    const x = r.run("record", "demo");
    assert.equal(x.status, 1);
    assert.match(x.stderr, /^games\/demo\/game\.json has no "record" \(the recorder file, such as "record\.mjs"\)$/m);
    assert.deepEqual(r.files("demo"), before);
  });
});

test("a recorder that exports no record function fails with a message naming the file", () => {
  withRoot(demo(`export async function main() {}\n`, { "a.json.gz": gzipped('{"case":"a"}') }), (r) => {
    const before = r.files("demo");
    const x = r.run("record", "demo");
    assert.equal(x.status, 1);
    assert.match(x.stderr, /^games\/demo\/record\.mjs does not export a record\(\) function$/m);
    assert.deepEqual(r.files("demo"), before);
  });
});

test("a record that succeeds replaces the packed cases with the new ones", () => {
  const source = `import fs from "node:fs";
export function record() {
  fs.writeFileSync(new URL("./cases/a.json", import.meta.url), "{}");
  return { cases: 1 };
}
`;
  withRoot(demo(source), (r) => {
    const x = r.run("record", "demo");
    assert.equal(x.status, 0, x.stderr);
    assert.match(x.stdout, /^recorded demo: \{ cases: 1 \}$/m);
    assert.deepEqual(r.files("demo"), ["a.json"]);
  });
});

test("a record that no longer writes a case removes its stale .json and says so", () => {
  const source = `import fs from "node:fs";
export function record() {
  fs.writeFileSync(new URL("./cases/keep.json", import.meta.url), "{}");
  return { cases: 1 };
}
`;
  const plain = { "keep.json": '{"old":1}', "renamed.json": '{"old":1}', "gone.json": '{"old":1}', "gone.json.gz": gzipped('{"old":1}') };
  const r = cliRoot(demo(source, plain));
  try {
    for (const f of Object.keys(plain)) fs.utimesSync(path.join(r.cases("demo"), f), 1e9, 1e9);
    const x = r.run("record", "demo");
    assert.equal(x.status, 0, x.stderr);
    assert.deepEqual(r.files("demo"), ["keep.json"]);
    assert.equal(fs.readFileSync(path.join(r.cases("demo"), "keep.json"), "utf8"), "{}");
    assert.match(x.stdout, /^removed cases the recorder no longer writes: gone\.json, renamed\.json$/m);
  } finally {
    r.cleanup();
  }
});

test("a record that rewrites a case with the same bytes keeps it", () => {
  const source = `import fs from "node:fs";
export function record() {
  fs.writeFileSync(new URL("./cases/same.json", import.meta.url), ${JSON.stringify(CASE)});
  return { cases: 1 };
}
`;
  const r = cliRoot(demo(source, { "same.json": CASE }));
  try {
    fs.utimesSync(path.join(r.cases("demo"), "same.json"), 1e9, 1e9);
    const x = r.run("record", "demo");
    assert.equal(x.status, 0, x.stderr);
    assert.deepEqual(r.files("demo"), ["same.json"]);
    assert.doesNotMatch(x.stdout, /removed cases/);
  } finally {
    r.cleanup();
  }
});

test("a record that dies after writing some cases leaves a folder that verify and list refuse", () => {
  const source = `import fs from "node:fs";
export function record() {
  fs.writeFileSync(new URL("./cases/a.json", import.meta.url), ${JSON.stringify(CASE)});
  throw new Error("browser died");
}
`;
  withRoot(demo(source, { "a.json.gz": gzipped(CASE), "b.json.gz": gzipped(CASE) }), (r) => {
    const x = r.run("record", "demo");
    assert.equal(x.status, 1);
    assert.match(x.stderr, /browser died/);
    assert.deepEqual(r.files("demo"), ["a.json", "a.json.gz", "b.json.gz"]);

    const v = r.run("verify", "demo");
    assert.equal(v.status, 1);
    assert.match(v.stdout, /FAIL games\/demo\/cases holds a\.json twice \(a\.json and a\.json\.gz\)/);
    assert.doesNotMatch(v.stdout, /cases identical/);

    const l = r.run("list");
    assert.equal(l.status, 1);
    assert.match(l.stderr, /games\/demo\/cases holds a\.json twice/);
  });
});

test("verify --port with no value, or followed by a flag, exits 2 with the game's ports", () => {
  const games = { demo: { ports: { web: { cmd: ["node", "ports/web/run.mjs"] }, other: { cmd: ["node", "ports/web/run.mjs"] } } } };
  withRoot(games, (r) => {
    const x = r.run("verify", "demo", "--port", "--something");
    assert.equal(x.status, 2);
    assert.equal(x.stderr.trim(), "--port needs a value (demo has: web, other)");
    const end = r.run("verify", "demo", "--port");
    assert.equal(end.status, 2);
    assert.equal(end.stderr.trim(), "--port needs a value (demo has: web, other)");
  });
});

test("verify and pack with a second game name exit 2 before anything runs", () => {
  withRoot(two, (r) => {
    const before = fs.readdirSync(r.cases("aaa"));
    const v = r.run("verify", "aaa", "bbb", "--port", "web");
    assert.equal(v.status, 2);
    assert.equal(v.stderr.trim(), "rea-games: verify takes one game (or all), got: aaa bbb");
    assert.equal(v.stdout, "");
    const p = r.run("pack", "aaa", "bbb");
    assert.equal(p.status, 2);
    assert.equal(p.stderr.trim(), "rea-games: pack takes one game (or all), got: aaa bbb");
    assert.equal(p.stdout, "");
    assert.deepEqual(fs.readdirSync(r.cases("aaa")), before);
  });
});

test("verify with two --port options exits 2 before anything runs (issue #285)", () => {
  withRoot(two, (r) => {
    for (const args of [["aaa", "--port", "a", "--port", "b"], ["aaa", "--port=a", "--port", "b"]]) {
      const x = r.run("verify", ...args);
      assert.equal(x.status, 2);
      assert.equal(x.stderr.trim(), "rea-games: verify takes one --port, got: a b");
      assert.equal(x.stdout, "");
    }
  });
});

test("verify reads --port=<name> like --port <name>", () => {
  withRoot(two, (r) => {
    const x = r.run("verify", "aaa", "--port=nope");
    assert.equal(x.status, 1);
    assert.match(x.stdout, /^aaa \/ nope$/m);
    assert.match(x.stdout, /FAIL aaa has no port "nope"/);
  });
});

test("list shows recorded case counts at the end of each line", () => {
  withRoot(two, (r) => {
    const x = r.run("list");
    assert.equal(x.status, 0, x.stderr);
    const counts = Object.fromEntries(x.stdout.split("\n").filter(Boolean).map((l) => [l.split(" ")[0], l.match(/cases: (\d+)$/)?.[1]]));
    assert.deepEqual(counts, { aaa: "1", bbb: "3" });
  });
});

test("list aligns the original column even when a game name is longer than 11 characters", () => {
  withRoot({ aaa: {}, "space-invaders": {} }, (r) => {
    const x = r.run("list");
    assert.equal(x.status, 0, x.stderr);
    const lines = x.stdout.split("\n").filter(Boolean);
    assert.equal(lines.length, 2);
    const columns = lines.map((l) => l.indexOf("original:"));
    assert.ok(columns[0] > 12, `expected column > 12, got ${columns[0]}`);
    assert.equal(columns[0], columns[1], `columns misaligned:\n${x.stdout}`);
  });
});

test("list counts a packed case once and a game without cases as zero", () => {
  withRoot({ aaa: { cases: { "x.json.gz": gzipped(CASE), "y.json": CASE } }, bbb: {} }, (r) => {
    fs.mkdirSync(path.join(r.cases("aaa"), ".record-abc"));
    fs.writeFileSync(path.join(r.cases("aaa"), ".record-abc", "z.json"), CASE);
    const x = r.run("list");
    assert.equal(x.status, 0, x.stderr);
    assert.match(x.stdout, /^aaa .*cases: 2$/m);
    assert.match(x.stdout, /^bbb .*cases: 0$/m);
  });
});

test("list names a game whose game.json has no original instead of crashing", () => {
  withRoot({ aaa: { original: null }, bbb: {} }, (r) => {
    const x = r.run("list");
    assert.equal(x.status, 0, x.stderr);
    assert.doesNotMatch(x.stderr, /TypeError|Cannot read/);
    assert.match(x.stdout, /^aaa +original: unknown +ports: web +cases: 0$/m);
    assert.match(x.stdout, /^bbb +original: test\/test \(MIT\)/m);
  });
});

test("unknown options after a command exit 2 with an error, and --version/-v print version", () => {
  withRoot(two, (r) => {
    const r1 = r.run("verify", "aaa", "--prot", "web");
    assert.equal(r1.status, 2);
    assert.equal(r1.stderr.trim(), 'rea-games: unknown option "--prot"');

    const r2 = r.run("record", "--dry-run");
    assert.equal(r2.status, 2);
    assert.equal(r2.stderr.trim(), 'rea-games: unknown option "--dry-run"');

    const r3 = r.run("verify", "--prot", "web");
    assert.equal(r3.status, 2);
    assert.equal(r3.stderr.trim(), 'rea-games: unknown option "--prot"');

    const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    for (const args of [["list", "--version"], ["verify", "-v"], ["record", "--version"], ["new", "-v"]]) {
      const x = r.run(...args);
      assert.equal(x.status, 0, args.join(" "));
      assert.equal(x.stdout, `${version}\n`, args.join(" "));
    }
  });
});

test("verify all --port skips games without that port, but fails when no game has it", () => {
  const games = { aaa: { cases: { "one.json": CASE } }, bbb: { cases: { "one.json": CASE }, ports: { web: { cmd: ["node", "ports/web/run.mjs"] }, extra: { cmd: ["node", "ports/web/run.mjs"] } } } };
  withRoot(games, (r) => {
    const none = r.run("verify", "all", "--port", "nope");
    assert.equal(none.status, 1);
    assert.match(none.stdout, /^  aaa \/ nope +=> skipped, no nope port$/m);
    assert.equal(none.stderr.trim(), 'no game has a "nope" port');
    const named = r.run("verify", "aaa", "--port", "extra");
    assert.equal(named.status, 1);
    assert.match(named.stdout, /FAIL aaa has no port "extra" \(has: web\)/);
    const some = r.run("verify", "all", "--port", "extra");
    assert.equal(some.status, 0, some.stdout);
  });
});

test("new and list exit 2 on extra arguments before running", () => {
  withRoot(two, (r) => {
    const beforeGames = fs.readdirSync(r.games).sort();
    const n = r.run("new", "bbb2", "ccc");
    assert.equal(n.status, 2);
    assert.equal(n.stderr.trim(), "rea-games: new takes one game, got: bbb2 ccc");
    assert.equal(n.stdout, "");
    assert.deepEqual(fs.readdirSync(r.games).sort(), beforeGames);

    const l = r.run("list", "extra");
    assert.equal(l.status, 2);
    assert.equal(l.stderr.trim(), "rea-games: list takes no arguments, got: extra");
    assert.equal(l.stdout, "");
  });
});

const MARKER = `import fs from "node:fs";
export function record() { fs.writeFileSync(new URL("./cases/recorded.json", import.meta.url), "{}"); return {}; }
`;

test("record with two game names exits 2 and says it takes one game, without recording", () => {
  withRoot({ aaa: { record: MARKER }, bbb: { record: MARKER } }, (r) => {
    const x = r.run("record", "aaa", "bbb");
    assert.equal(x.status, 2);
    assert.equal(x.stdout, "");
    assert.equal(x.stderr.trim(), "rea-games: record takes one game, got: aaa bbb");
    assert.deepEqual([r.files("aaa"), r.files("bbb")], [[], []]);
  });
});

test("record all prints the record usage and exits 2, without recording", () => {
  withRoot({ aaa: { record: MARKER }, bbb: { record: MARKER } }, (r) => {
    const x = r.run("record", "all");
    assert.equal(x.status, 2);
    assert.equal(x.stdout, "");
    assert.equal(x.stderr.trim(), "usage: rea-games record <game>   (games: aaa, bbb)");
    assert.deepEqual([r.files("aaa"), r.files("bbb")], [[], []]);
  });
});

test("list continues past a broken game.json and exits 1", () => {
  withRoot({ bbb: {}, ccc: {} }, (r) => {
    fs.mkdirSync(path.join(r.games, "aaa"), { recursive: true });
    fs.writeFileSync(path.join(r.games, "aaa", "game.json"), '{"name":');
    const x = r.run("list");
    assert.equal(x.status, 1);
    assert.match(x.stderr, /games\/aaa\/game\.json is not valid JSON:/);
    assert.match(x.stdout, /^bbb /m);
    assert.match(x.stdout, /^ccc /m);
  });
});

test("verify all with no game at all says so and exits 1", () => {
  withRoot({}, (r) => {
    fs.mkdirSync(r.games, { recursive: true });
    const x = r.run("verify", "all");
    assert.equal(x.status, 1);
    assert.match(x.stderr, /no games found in games\//);
  });
});

// More output than a pipe holds: 3000 cases that cannot be read, one FAIL line each, then the summary.
test("verify's last lines, the summary included, reach a reader that is slow to read", async () => {
  const cases = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`case-${String(i).padStart(4, "0")}.json`, "{"]));
  const r = cliRoot({ aaa: { cases }, bbb: { cases: { "one.json": CASE } } });
  try {
    const child = spawn(process.execPath, [path.join(r.dir, "bin", "rea-games.mjs"), "verify", "all"], { stdio: ["ignore", "pipe", "inherit"], env });
    const chunks = [];
    const closed = new Promise((resolve) => child.on("close", (code) => resolve(code)));
    const exited = new Promise((resolve) => child.on("exit", resolve));
    // Nothing is read until the child has exited (or, if it blocks on the full pipe instead, for a second).
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1000))]);
    child.stdout.on("data", (d) => chunks.push(d));
    const code = await closed;
    const out = Buffer.concat(chunks).toString("utf8");
    assert.equal(code, 1);
    assert.ok(out.length > 150000, `only ${out.length} bytes of output`);
    assert.match(out, /^  aaa \/ web +=> FAIL 0\/3000 cases identical/m);
    assert.match(out, /^  bbb \/ web +=> 1\/1 cases identical/m);
    assert.ok(out.includes("case-2999.json"), "the last FAIL line is missing");
  } finally {
    r.cleanup();
  }
});
