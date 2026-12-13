// Myazin Alerts against stand-ins for Herdr. Nothing here posts a real notification, plays a
// sound or reads a real screen. Run: node --test tests/
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.join(__dirname, "..");

function harness({ platform = "macos", settings = null, screens = {}, overlay = null, toastProps = {} } = {}) {
  const live = { agents: [], terminals: [], focused: null, active: true, terminalReads: 0 };
  const ran = [], notes = [], sounds = [], badges = [], closed = [], warned = [], timers = [];
  const cx = { notify() {}, spawn(fn) { fn(cx); }, timer: { every: (ms, fn) => timers.push(fn) } };
  const el = new Proxy(function () {}, { get: () => el, apply: () => el });
  const context = {
    View: class {},
    div: () => el, v_flex: () => el, h_flex: () => el,
    shared: (key) => key === "myazin.hide-names" && live.hidden,
    agents: () => live.agents,
    terminals: () => { live.terminalReads++; return live.terminals; },
    focused: () => live.focused,
    window: () => ({ platform, active: live.active }),
    appHome: () => "/app",
    checking: () => false,
    props: () => (overlay ? { overlay, ...toastProps } : {}),
    theme: () => ({}),
    run: () => null,
    closeOverlay: (id) => closed.push(id),
    notify: (n) => (notes.push(n), "n1"),
    playSound: (s) => sounds.push(s),
    setBadge: (text) => badges.push(text),
    hc: async (args) => (screens[args[1]] == null ? { code: 1, stdout: "" } : { code: 0, stdout: screens[args[1]] }),
    readTextFile: async () => (settings ? JSON.stringify({ settings }) : null),
    exec: async (bin, args) => (ran.push([bin, ...args]), { code: 0, stdout: "", stderr: "" }),
    console: { ...console, warn: (m) => warned.push(m) },
  };
  vm.createContext(context);
  const source = ["privacy.js", "settings.js", "words.js", "main.js"]
    .map((f) => fs.readFileSync(path.join(root, f), "utf8"))
    .join("\n")
    .replace(/^import\s+[\s\S]*?;$/gm, "")
    .replace(/^export default (\w+);?$/m, "globalThis.Mod = $1;")
    .replace(/^export /gm, "");
  vm.runInContext(source + "\nglobalThis.words = { alert, where, title };", context);
  const agent = (address, status, over = {}) => ({
    address, status, tab: `tab-${address}`, space_name: ".dotfiles", tab_name: "Herdr App",
    program: { name: "Claude Code" }, ...over,
  });
  const start = () => {
    const mod = new context.Mod();
    mod.init({}, cx);
    return mod;
  };
  const tick = async () => { timers.forEach((fn) => fn()); await new Promise((r) => setImmediate(r)); };
  // System notifications posted on macOS: [title, where, message, target].
  const posted = () => ran.filter((r) => r[2]?.includes("open -g")).map((r) => r.slice(5, 9));
  return { live, ran, notes, sounds, badges, closed, warned, agent, start, tick, posted, context };
}

test("finished while away: sound, alert in the window and a system notification", async () => {
  const h = harness({ screens: { t1: "❯ do it\n⏺ Готово: мод собран.\n✻ Worked for 3s\n❯ " } });
  h.live.agents = [h.agent("t1", "working")];
  h.start();
  h.live.active = false;
  h.live.agents = [h.agent("t1", "done")];
  await h.tick();
  assert.equal(h.sounds.join(), "done");
  assert.equal(h.notes.length, 1);
  assert.equal(h.notes[0].title, "Claude Code finished");
  assert.equal(h.notes[0].body, ".dotfiles · Herdr App\nГотово: мод собран.");
  assert.equal(h.notes[0].icon, "mods/myazin-alerts/icons/alert.svg#✅#6000");
  assert.equal(JSON.stringify(h.notes[0].action), '{"name":"agent.focus","args":{"terminal":"t1"}}');
  assert.deepEqual(h.posted(), [["Claude Code finished", ".dotfiles · Herdr App", "Готово: мод собран.", '{"terminal":"t1"}']]);
});

test("no system notification while Herdr is in front, unless whenActive", async () => {
  for (const [whenActive, count] of [[false, 0], [true, 1]]) {
    const h = harness({ settings: { outside: { whenActive } } });
    h.live.agents = [h.agent("t1", "idle")];
    h.start();
    await h.tick();
    h.live.agents = [h.agent("t1", "blocked")];
    await h.tick();
    assert.equal(h.posted().length, count);
    assert.equal(h.notes.length, 1);
  }
});

test("done that you were looking at says nothing", async () => {
  const h = harness();
  h.live.agents = [h.agent("t1", "working")];
  h.start();
  h.live.focused = { tab: "tab-t1" };
  h.live.agents = [h.agent("t1", "done")];
  await h.tick();
  assert.equal(h.notes.length + h.sounds.length, 0);
});

test("sub-agents and agents present at start stay quiet", async () => {
  const h = harness();
  h.live.agents = [h.agent("t1", "blocked")];
  h.start();
  h.live.terminals = [{ address: "t2", parent: "t1" }];
  h.live.agents = [h.agent("t1", "blocked"), h.agent("t2", "blocked")];
  await h.tick();
  assert.equal(h.notes.length, 0);
  assert.equal(h.badges.at(-1), "1");
});

test("each channel and sound turns off on its own", async () => {
  const h = harness({ settings: { inside: { blocked: false }, sound: { blocked: "" }, outside: { whenActive: true } } });
  h.live.agents = [h.agent("t1", "working")];
  h.start();
  await h.tick();
  h.live.agents = [h.agent("t1", "blocked")];
  await h.tick();
  assert.equal(h.notes.length, 0);
  assert.equal(h.sounds.length, 0);
  assert.equal(h.posted().length, 1);
});

test("a named sound plays through afplay, as in Canoe", async () => {
  const h = harness({ settings: { sound: { blocked: "Glass" } } });
  h.live.agents = [h.agent("t1", "working")];
  h.start();
  await h.tick();
  h.live.agents = [h.agent("t1", "blocked")];
  await h.tick();
  assert.equal(h.sounds.length, 0);
  const played = h.ran.find((r) => r[2]?.includes("afplay"));
  assert.equal(played.at(-1), "Glass");
});

test("settings of the wrong type are reported, not used", async () => {
  const h = harness({ settings: { sound: { done: false }, nope: 1 } });
  h.start();
  await new Promise((r) => setImmediate(r));
  assert.ok(h.warned.some((w) => w.includes("sound.done should be a string")));
  assert.ok(h.warned.some((w) => w.includes("nope is not a setting")));
});

test("toast role hides Herdr's own agent alerts and keeps the rest", () => {
  const herdr = harness({ overlay: "o1", toastProps: { title: "Claude Code finished", action: { name: "agent.focus", args: { terminal: "t1" } } } });
  herdr.start();
  assert.deepEqual(herdr.closed, ["o1"]);
  const ours = harness({ overlay: "o2", toastProps: { title: "x", icon: "mods/myazin-alerts/icons/alert.svg#✅#6000", action: { name: "agent.focus", args: {} } } });
  ours.start();
  assert.deepEqual(ours.closed, []);
  const error = harness({ overlay: "o3", toastProps: { title: "Better Tabs", level: "error" } });
  error.start();
  assert.deepEqual(error.closed, []);
});

test("where leaves out a tab named like its space or by number", () => {
  const { words } = harness().context;
  assert.equal(words.where({ space_name: "app", tab_name: "app" }), "app");
  assert.equal(words.where({ space_name: "app", tab_name: "2" }), "app");
  assert.equal(words.where({ space_name: "app", tab_name: "Fix" }), "app · Fix");
});

test("a finished reply stops above Claude Code's input box and status bar", () => {
  const { words } = harness().context;
  const screen = fs.readFileSync(path.join(__dirname, "fixtures/claude-done.txt"), "utf8");
  assert.equal(words.alert({ space_name: "a", tab_name: "b" }, "done", screen).message, "Готово, мод собран.");
});

test("the timing line is dropped whatever spinner frame it starts with", () => {
  const { words } = harness().context;
  const screen = fs.readFileSync(path.join(__dirname, "fixtures/claude-done-spinner.txt"), "utf8");
  assert.equal(words.alert({ space_name: "a" }, "done", screen).message, "Готово, мод собран.");
});

test("the effort badge under a reply is not part of it", () => {
  const { words } = harness().context;
  const screen = fs.readFileSync(path.join(__dirname, "fixtures/claude-done-effort.txt"), "utf8");
  assert.equal(words.alert({ space_name: "a" }, "done", screen).message, "Готово, мод собран.");
});

test("polls read terminals only for alerts or blocked badges, once per tick", async () => {
  for (const platform of ["linux", "macos"]) {
    const h = harness({ platform });
    h.live.agents = [h.agent("parent", "working"), h.agent("child", "working")];
    h.live.terminals = [{ address: "child", parent: "parent" }];
    h.start();
    await h.tick();
    await h.tick();
    assert.equal(h.live.terminalReads, 0);
    h.live.agents = h.live.agents.map((a) => ({ ...a, status: "blocked" }));
    await h.tick();
    assert.equal(h.live.terminalReads, 1);
    assert.deepEqual(h.sounds, ["blocked"]);
    h.live.terminals = [];
    await h.tick();
    assert.equal(h.live.terminalReads, platform === "macos" ? 2 : 1);
    assert.deepEqual(h.sounds, ["blocked"]);
    if (platform === "macos") assert.equal(h.badges.at(-1), "2");
    h.live.agents = [];
    await h.tick();
    if (platform === "macos") assert.equal(h.badges.at(-1), null);
    h.live.agents = [h.agent("parent", "blocked")];
    await h.tick();
    assert.deepEqual(h.sounds, ["blocked", "blocked"]);
  }
});

test("done alerts share a fresh terminal snapshot with the badge disabled", async () => {
  const h = harness({ settings: { badge: false } });
  h.live.agents = [h.agent("parent", "working"), h.agent("child", "working")];
  h.start();
  await h.tick();
  h.live.terminals = [{ address: "child", parent: "parent" }];
  h.live.agents = h.live.agents.map((a) => ({ ...a, status: "done" }));
  await h.tick();
  assert.equal(h.live.terminalReads, 1);
  assert.deepEqual(h.sounds, ["done"]);
  assert.equal(h.notes[0].action.args.terminal, "parent");
});

test("macOS sound paths are literal, including spaces and shell syntax", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "alerts-"));
  try {
    const name = "Lamb  Ding $(printf expanded) 'test'.mp3";
    const file = path.join(home, name);
    fs.writeFileSync(file, "");
    const script = vm.runInContext("SOUND_SCRIPT", harness().context);
    fs.writeFileSync(path.join(home, "afplay"), '#!/bin/sh\nprintf "%s" "$1"\n', { mode: 0o700 });
    for (const choice of [file, "~/" + name]) {
      const out = execFileSync("/bin/sh", ["-c", script, "sh", choice], {
        env: { HOME: home, PATH: home }, encoding: "utf8",
      });
      assert.equal(out, file);
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("private alerts omit names and agent output but keep the real focus target", async () => {
  const h = harness({ screens: { t1: "⏺ Secret note" } });
  h.live.hidden = true;
  h.live.active = false;
  h.live.agents = [h.agent("t1", "working")];
  h.start();
  h.live.agents = [h.agent("t1", "done")];
  await h.tick();
  const alias = h.context.displayNames().name(".dotfiles");
  assert.ok(h.notes[0].body.includes(alias));
  assert.equal(h.posted()[0][1], h.notes[0].body);
  assert.doesNotMatch(JSON.stringify([h.notes, h.posted()]), /dotfiles|Herdr App|Secret note/);
  assert.equal(h.notes[0].action.args.terminal, "t1");
  assert.equal(h.posted()[0][3], '{"terminal":"t1"}');
});
