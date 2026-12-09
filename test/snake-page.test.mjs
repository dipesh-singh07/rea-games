// Run with: npm test
// Runs the Snake play page's script against a tiny stand-in for the browser, and checks what the message over the
// board, the screen reader live region and the HUD say as a game is started, paused, sped up and lost.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { bundleHtml } from "../scripts/bundle.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "games/snake/ports/web/index.html");
const pages = {
  "games/snake/ports/web/index.html": () => bundleHtml(fs.readFileSync(source, "utf8"), source),
  "docs/play/snake.html": () => fs.readFileSync(path.join(root, "docs/play/snake.html"), "utf8"),
};

// store: a stand-in for localStorage (null: no storage at all, as in a page that may not use it)
// writes.fail: how many setItem calls throw before they work
function openPage(html, store = null, writes = { fail: 0 }) {
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes("new Snake"));
  const elements = new Map();
  const el = (id) => {
    if (!elements.has(id)) {
      const listeners = {}, classes = new Set();
      elements.set(id, {
        id, textContent: "", style: {}, dataset: {}, value: "", listeners,
        classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), contains: (c) => classes.has(c) },
        addEventListener: (type, fn) => { listeners[type] = fn; },
        blur() {},
        // the drawing context remembers every colour the last frame filled or stroked with
        getContext: () => new Proxy({}, { get: (_, k) => (/Style$/.test(k) ? undefined : () => {}), set: (_, k, v) => { if (/Style$/.test(k)) fills.add(v); return true; } }),
      });
    }
    return elements.get(id);
  };
  const listeners = {}, fills = new Set();
  // the on-screen pad: one button per key, each remembering its listeners
  const pad = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].map((key) => {
    const on = {};
    return { dataset: { key }, on, addEventListener: (type, fn) => { on[type] = fn; } };
  });
  let frame = null, now = 0;
  const document = {
    getElementById: el,
    querySelectorAll: (q) => (q === "#pad button" ? pad : []),
    documentElement: { dataset: {} },
    hidden: false,
    addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); },
  };
  vm.runInNewContext(script, {
    // the first food lands at row 10, column 13, away from every path the tests take
    document, window: { devicePixelRatio: 1 }, Math: Object.assign(Object.create(Math), { random: () => 0.5 }),
    ...(store ? { localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { if (writes.fail-- > 0) throw new Error("quota"); store[k] = String(v); } } } : {}),
    performance: { now: () => now },
    requestAnimationFrame: (fn) => { frame = fn; },
  });
  const tick = (ms = 16) => { fills.clear(); now += ms; frame(now); };
  // one key event; returns whether the page blocked the browser's own handling of it
  const send = (type, key, tagName = "BODY") => {
    let prevented = false;
    const e = { key, repeat: false, ctrlKey: false, metaKey: false, altKey: false, target: { tagName }, preventDefault() { prevented = true; } };
    for (const fn of listeners[type]) fn(e);
    return prevented;
  };
  const hide = () => { document.hidden = true; for (const fn of listeners.visibilitychange) fn(); };
  const press = (key) => { send("keydown", key); send("keyup", key); tick(); };
  tick(); tick();
  const padTap = (key, detail) => { const b = pad.find((x) => x.dataset.key === key); if (detail) b.on.pointerdown({ preventDefault() {} }); b.on.click({ detail }); p.tick(); };
  const swipe = (dx, dy) => { el("c").listeners.pointerdown({ clientX: 100, clientY: 100 }); el("c").listeners.pointerup({ clientX: 100 + dx, clientY: 100 + dy }); tick(); };
  const p = { el, tick, press, send, hide, fills, padTap, swipe, msgOff: () => el("msg").classList.contains("off"), live: () => el("live").textContent, text: (id) => el(id).textContent };
  return p;
}

for (const [name, load] of Object.entries(pages)) {
  test(`${name}: the welcome message, Play, the first arrow and a pause`, () => {
    const p = openPage(load());
    assert.equal(p.msgOff(), false);
    assert.equal(p.text("msgtitle"), "Snake");
    assert.equal(p.text("go"), "Play");
    p.el("go").listeners.click({ currentTarget: p.el("go") });
    p.tick();
    assert.equal(p.msgOff(), true);
    assert.equal(p.live(), "Press an arrow key to start.");
    p.press("ArrowDown");
    p.press(" ");
    assert.equal(p.msgOff(), false);
    assert.equal(p.text("msgtitle"), "Paused");
    p.press(" ");
    assert.equal(p.msgOff(), true);
  });

  test(`${name}: Space on the welcome message starts, a wall ends the game, and the best is announced`, () => {
    const p = openPage(load());
    p.press(" ");
    p.press("ArrowUp"); // from row 2 the wall is two moves away
    for (let i = 0; i < 20; i++) p.tick(16);
    assert.equal(p.text("msgtitle"), "New best: 1");
    assert.equal(p.text("go"), "OK");
    assert.match(p.live(), /New best: 1/);
    p.press("Escape");
    assert.equal(p.text("msgtitle"), "Game over");
    assert.equal(p.text("go"), "Play again");
    p.press("Enter");
    assert.equal(p.msgOff(), true);
  });

  test(`${name}: the speed list offers every mode and changes the mode shown in the HUD`, () => {
    const html = load();
    const list = html.match(/<select id="speed">([\s\S]*?)<\/select>/)[1];
    assert.deepEqual([...list.matchAll(/<option[^>]*>([^<]+)</g)].map((m) => m[1]), ["Easy", "Medium", "Hard", "Impossible", "Rush"]);
    const p = openPage(html);
    const speed = p.el("speed");
    speed.value = "Rush";
    speed.listeners.change();
    p.tick();
    assert.equal(p.text("mode"), "Rush");
  });

  test(`${name}: after "play again" the new snake is not drawn dead`, () => {
    const p = openPage(load());
    p.press(" ");
    p.press("ArrowUp");
    for (let i = 0; i < 20; i++) p.tick(16);
    assert.ok(p.fills.has("#ff5a5a"), "the crashed head is marked red");
    p.press("Escape");
    p.press("Enter");
    p.tick();
    assert.equal(p.live(), "Press an arrow key to start.");
    assert.ok(!p.fills.has("#ff5a5a"), "the new snake is drawn alive");
    assert.ok(p.fills.has("#4fd1e8"));
  });

  test(`${name}: the best length is kept between visits`, () => {
    const store = {};
    const p = openPage(load(), store);
    p.press(" ");
    p.press("ArrowUp");
    for (let i = 0; i < 20; i++) p.tick(16);
    assert.equal(store["rea-snake-best"], "1");
    store["rea-snake-best"] = "7";
    const q = openPage(load(), store);
    assert.equal(q.text("best"), "7");
    q.press(" ");
    q.press("ArrowUp");
    for (let i = 0; i < 20; i++) q.tick(16);
    assert.equal(q.text("msgtitle"), "Game over", "a length of 1 does not beat 7, so no new-best message");
  });

  test(`${name}: ignores a stored best that is not a length`, () => {
    for (const [stored, shown] of [["7", "7"], ["abc", "0"], ["-5", "0"], ["Infinity", "0"], ["1e999", "0"], ["3.7", "3"], ["", "0"]]) {
      const p = openPage(load(), { "rea-snake-best": stored });
      assert.equal(p.text("best"), shown, JSON.stringify(stored));
    }
  });

  test(`${name}: a best that could not be written is written again`, () => {
    const store = {};
    const p = openPage(load(), store, { fail: 1 });
    p.press(" ");
    p.press("ArrowUp");
    for (let i = 0; i < 20; i++) p.tick(16);
    assert.equal(p.text("best"), "1");
    assert.equal(store["rea-snake-best"], "1");
  });

  test(`${name}: hiding the page pauses a game, and the arrow keys are left to a focused speed list`, () => {
    const p = openPage(load());
    p.press(" ");
    p.press("ArrowDown");
    p.hide();
    p.tick();
    assert.equal(p.text("msgtitle"), "Paused");
    assert.equal(p.send("keydown", "ArrowDown", "SELECT"), false);
    assert.equal(p.send("keydown", "ArrowDown", "BODY"), true);
  });

  test(`${name}: hiding the page after "play again" pauses the new game, so the first arrow starts it paused`, () => {
    const p = openPage(load());
    p.press(" ");
    p.press("ArrowUp");
    for (let i = 0; i < 20; i++) p.tick(16);
    p.press("Escape");
    p.press("Enter");
    p.hide();
    p.tick();
    p.press("ArrowDown");
    for (let i = 0; i < 25; i++) p.tick(16);
    assert.equal(p.text("msgtitle"), "Paused");
  });

  test(`${name}: a game paused after "play again" shows the pause message before the first arrow`, () => {
    const p = openPage(load());
    p.press(" ");
    p.press("ArrowUp");
    for (let i = 0; i < 20; i++) p.tick(16);
    p.press("Escape");
    p.press("Enter");
    p.hide();
    p.tick();
    assert.equal(p.text("msgtitle"), "Paused");
  });

  test(`${name}: a pad button acts once for a finger and once for a keyboard or screen reader click`, () => {
    const p = openPage(load());
    p.press(" ");
    p.press("ArrowDown");
    p.padTap("Space", 1); // a finger: pointerdown pauses, the click that follows does nothing more
    assert.equal(p.text("msgtitle"), "Paused");
    p.padTap("Space", 0); // Enter on the focused button, or a screen reader: a click with no pointer
    assert.equal(p.msgOff(), true);
  });

  test(`${name}: swiping on the board steers along the longer axis and ignores short drags`, () => {
    const p = openPage(load());
    p.press(" ");
    p.swipe(20, 0); // under 24 px: ignored, stays in READY
    assert.equal(p.live(), "Press an arrow key to start.");

    p.swipe(0, -40); // vertical swipe up from row 2 hits the top wall in two moves
    for (let i = 0; i < 20; i++) p.tick(16);
    assert.equal(p.text("msgtitle"), "New best: 1");

    p.press("Escape");
    p.press("Enter");
    // horizontal swipe right steers past the top wall, then a downward swipe steers into the bottom wall
    p.swipe(40, 10);
    for (let i = 0; i < 5; i++) p.tick(16);
    assert.equal(p.msgOff(), true);
    p.swipe(5, 40);
    for (let i = 0; i < 250; i++) p.tick(16);
    assert.equal(p.text("msgtitle"), "Game over");
  });
}
