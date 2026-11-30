const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const runtime = path.join(__dirname, "..");

// Inspect fluent GPUI descriptions without opening a window. Timers do not run
// automatically; flush() waits for spawned reads, making races deterministic.
function harness(stored = {}, options = {}) {
  const live = { spaces: [], panes: [], machines: [], checking: options.checking ?? false };
  const pending = [],
    scrolled = [],
    calls = [],
    commands = [],
    overlays = [],
    timers = [],
    later = [],
    values = {};
  let hcCalls = 0;
  const colors = {
    foreground: "white",
    dim: "gray",
    ansi1: "red",
    ansi2: "green",
    ansi3: "yellow",
    ansi5: "purple",
  };
  function element() {
    const node = { nodes: [], handlers: {}, attributes: {} };
    let proxy;
    proxy = new Proxy(node, {
      get(target, key) {
        if (key in target) return target[key];
        if (key === "child" || key === "trigger" || key === "content")
          return (child) => {
            target.nodes.push(child);
            return proxy;
          };
        if (key === "children")
          return (children) => {
            target.nodes.push(...children);
            return proxy;
          };
        if (key === "when")
          return (condition, build) => {
            if (condition) build(proxy);
            return proxy;
          };
        return (...args) => {
          if (key === "id") target.id = args[0];
          if (key.startsWith("on_")) target.handlers[key.slice(3)] = args.at(-1);
          if (key === "on_mouse_down" || key === "on_mouse_up") {
            target.handlers[`${key.slice(3)}_${args[0]}`] = args.at(-1);
          }
          target.attributes[key] = args;
          return proxy;
        };
      },
    });
    return proxy;
  }
  const cx = {
    notify() {},
    stop_propagation() {},
    focus_handle: () => ({ focus() {} }),
    timer: {
      every(ms, fn) {
        timers.push({ ms, fn });
      },
      // One-shot timers wait in `later` until a test fires them.
      after(ms, fn) {
        later.push({ ms, fn });
      },
    },
    spawn(fn) {
      pending.push(fn(cx));
    },
  };
  const context = {
    View: class {},
    div: element,
    svg: (p) => {
      const e = element();
      e.svgPath = p;
      return e;
    },
    h_flex: element,
    v_flex: element,
    spaces: () => live.spaces,
    panes: () => live.panes,
    machines: () => live.machines,
    theme: () => colors,
    settings: () => ({ zoom: 1 }),
    layout: () => ({ id: "sidebar", size: { px: 268 } }),
    window: () => ({ active: live.active ?? true }),
    props: () => ({}),
    Popover: { new: (id) => element().id(id) },
    ScrollHandle: { new: () => ({ scroll_to_item: (index) => scrolled.push(index) }) },    // The filter's text box: a value the tests can set, and events they can fire.
    InputState: {
      new: () => {
        const handlers = {};
        let value = "";
        return {
          on: (name, fn) => (handlers[name] = fn),
          value: () => value,
          set_value: (v) => (value = v),
          focus() {},
          fire: (name, ...args) => handlers[name]?.(...args),
        };
      },
    },
    Input: { new: () => element() },
    agents: () => live.agents ?? [],
    nextCommand: () => Promise.reject(new Error("no key commands in tests")),
    shared: (key) => values[key],
    setShared: (key, value) => {
      values[key] = value;
    },
    run: (name, args) => commands.push({ name, args }),
    home: () => "/Users/me",
    notify: (n) => commands.push({ name: "notify", args: n }),
    openOverlay: (args) => overlays.push(args),
    localStorage: {
      getItem: (key) => stored[key] ?? null,
      setItem(key, value) {
        stored[key] = String(value);
      },
    },
    hc: async (...args) => {
      hcCalls++;
      return options.hc ? options.hc(...args) : { code: 0, stdout: '{"machines":[]}' };
    },
    checking: () => live.checking,
    watchFolder: async () => {
      throw Error("No watcher in tests");
    },
    exec: async (cmd, args, options) => {
      calls.push({ cmd, args, options });
      return { code: 0, stdout: "" };
    },
  };
  vm.createContext(context);
  for (const file of [
    "settings.js",
    "field.js",
    "motion.js",
    "defaults.js",
    "git/checkouts.js",
    "views/find-node.js",
    "views/ui.js",
    "views/folders.js",
    "views/spaces-order.js",
    "views/spaces-git.js",
    "views/spaces.js",
  ]) {
    const source = fs
      .readFileSync(path.join(runtime, file), "utf8")
      .replace(/^import\s+[\s\S]*?;\n/gm, "")
      .replace("export class Spaces", "globalThis.Spaces = class Spaces")
      .replaceAll("export ", "");
    vm.runInContext(source, context);
  }
  const mod = new context.Spaces();
  mod.init({}, cx);
  return {
    live,
    scrolled,
    stored,
    calls,
    commands,
    overlays,
    timers,
    later,
    values,
    colors,
    context,
    cx,
    mod,
    get hcCalls() {
      return hcCalls;
    },
    flush: async () => {
      while (pending.length) await Promise.all(pending.splice(0));
    },
  };
}
function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.nodes ?? []) {
    const hit = find(child, id);
    if (hit) return hit;
  }
}
function text(node) {
  if (typeof node === "string") return node;
  return (node?.nodes ?? []).map(text).join(" ");
}
const result = (stdout) => ({ code: 0, stdout });

test("worktree spaces nest under the matching main checkout, with machines isolated", () => {
  const h = harness();
  h.live.spaces = [
    { id: "child", name: "feature", folder: "/tree", tabs: [] },
    { id: "main", name: "repo", folder: "/repo", tabs: [] },
    { id: "remote", name: "remote", folder: "/tree", machine: "server", tabs: [] },
  ];
  for (const s of h.live.spaces) h.mod.shown.add(s.id);
  h.mod.git['[null,"/repo"]'] = { repo: '[null,"/repo/.git"]', linked: false, branch: "main" };
  h.mod.git['[null,"/tree"]'] = { repo: '[null,"/repo/.git"]', linked: true, branch: "feature" };
  h.mod.git['["server","/tree"]'] = {
    repo: '["server","/repo/.git"]',
    linked: true,
    branch: "remote",
  };
  const rows = h.mod.ordered();
  assert.deepEqual(
    Array.from(rows, (row) => row.w.id),
    ["main", "child", "remote"],
  );
  assert.ok(rows[1].tree);
  assert.equal(rows[2].tree, null);
});

test("a row shows its branch, and ahead/behind only when selected", () => {
  const h = harness();
  const g = { branch: "topic", ahead: 2, behind: 1 };
  assert.equal(text(h.mod.branchName(g, "repo", h.colors)).trim(), "topic");
  // ↑ and ↓ are icons; the counts are the text.
  assert.match(text(h.mod.gitTail(g, true, h.colors)), /2\s+1/);
  assert.equal(text(h.mod.gitTail(g, false, h.colors)).trim(), "");
  assert.equal(text(h.mod.branchName({ branch: "topic" }, "topic", h.colors)).trim(), "");
  // main and master show by default (show_usual_branches) and go without saying when it's off.
  assert.equal(text(h.mod.branchName({ branch: "master" }, "repo", h.colors)).trim(), "master");
  h.mod.settings = { ...h.mod.settings, show_usual_branches: false };
  assert.equal(text(h.mod.branchName({ branch: "master" }, "repo", h.colors)).trim(), "");
  // ahead_behind: "all" shows the counts on every row, "off" on none.
  h.mod.settings = { ...h.mod.settings, ahead_behind: "all" };
  assert.match(text(h.mod.gitTail(g, false, h.colors)), /2\s+1/);
  h.mod.settings = { ...h.mod.settings, ahead_behind: "off" };
  assert.equal(text(h.mod.gitTail(g, true, h.colors)).trim(), "");
});

test("space rows put the branch beside the name and nothing about pull requests", () => {
  const h = harness();
  const space = { id: "main", name: "repo", folder: "/repo", tabs: [{ id: "tab", active: true }] };
  h.live.spaces = [space];
  h.live.panes = [{ tab: "tab", cwd: "/repo", branch: "main" }];
  h.live.panes[0].branch = "topic";
  const g = { branch: "topic", name: "repo" };
  h.mod.git['[null,"/repo"]'] = g;
  const row = h.mod.row({ w: space, i: 0, g, tree: null }, h.colors);
  assert.match(text(row), /repo.*topic/);
  assert.doesNotMatch(text(row), /#\d/);
  assert.equal(find(row, "space-pr-line-main"), undefined);
  row.handlers.mouse_down_left();
  row.handlers.mouse_up_left({}, h.cx);
  assert.equal(h.commands[0].name, "space.select");
  h.mod.menu(space);
  assert.equal(h.overlays[0].props.target.id, "main");
  assert.equal(h.overlays[0].mod, "myazin-menu", "the menu with the space's colors");
});

test("render is read-only and compact mode works without a named sidebar block", () => {
  const h = harness();
  h.live.spaces = [{ id: "s", name: "repo", folder: "/repo", tabs: [] }];
  h.mod.shown.add("s");
  h.mod.width = 44;
  const root = h.mod.render();
  assert.ok(find(root, "space-s"));
  assert.equal(text(root).includes("repo"), false);
  assert.deepEqual(h.values, {});
});

test("Git metadata reads preserve remote context and parse ahead/behind", async () => {
  const h = harness();
  h.context.exec = async (cmd, args, options) => {
    h.calls.push({ cmd, args, options });
    if (args.includes("--show-toplevel")) return result("/tree\n/repo/.git\nrefs/heads/feature\n");
    if (args.includes("rev-list")) return result("2\t1\n");
    return result("");
  };
  // Only checkouts still on show keep a read's answer.
  h.mod.used = new Set(['["remote","/tree"]']);
  await h.mod.check('["remote","/tree"]', h.cx);
  const g = h.mod.git['["remote","/tree"]'];
  assert.equal(g.branch, "feature");
  assert.equal(g.ahead, 2);
  assert.equal(g.behind, 1);
  assert.equal(g.linked, true);
  assert.ok(h.calls.every((call) => call.options.on === "remote" && call.options.cwd === "/tree"));
  assert.ok(
    h.calls.every((call) => call.options.timeout > 0),
    "every Git read has a timeout",
  );
  assert.ok(
    !h.calls.some((call) => call.args.includes("status")),
    "no worktree scan: the reads are ref-only",
  );
  assert.equal(h.calls.length, 2, "one read of a checkout is two Git processes");
});

test("a detached HEAD reads as detached, a folder outside Git as no repo", async () => {
  const h = harness();
  h.mod.used = new Set(['[null,"/a"]', '[null,"/b"]']);
  h.context.exec = async (_cmd, args, options) => {
    if (options.cwd === "/b") return { code: 128, stdout: "", stderr: "fatal: not a git repository" };
    if (args.includes("--show-toplevel")) return result("/a\n/a/.git\nHEAD\n");
    return { code: 128, stdout: "", stderr: "fatal: no upstream" };
  };
  await h.mod.check('[null,"/a"]', h.cx);
  await h.mod.check('[null,"/b"]', h.cx);
  assert.equal(h.mod.git['[null,"/a"]'].branch, "(detached)");
  assert.equal(h.mod.git['[null,"/a"]'].linked, false);
  assert.equal(h.mod.git['[null,"/b"]'], null);
});

test("a real repository with no commit yet still names its branch", async () => {
  const os = require("node:os");
  const cp = require("node:child_process");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-unborn-"));
  try {
    cp.execFileSync("git", ["init", "-q", "-b", "fresh"], { cwd: directory });
    const h = harness();
    h.context.exec = async (_cmd, args, options) => {
      try {
        return result(cp.execFileSync("git", args, { cwd: options.cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
      } catch (e) {
        return { code: e.status ?? 1, stdout: String(e.stdout ?? ""), stderr: String(e.stderr ?? e.message) };
      }
    };
    const key = JSON.stringify([null, directory]);
    h.mod.used = new Set([key]);
    await h.mod.check(key, h.cx);
    assert.equal(h.mod.git[key].branch, "fresh");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("real Git metadata groups a worktree beneath its main checkout", async () => {
  const os = require("node:os");
  const cp = require("node:child_process");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-spaces-"));
  const main = path.join(directory, "main");
  const tree = path.join(directory, "feature");
  fs.mkdirSync(main);
  const git = (args, cwd = main) =>
    cp.execFileSync(
      "git",
      ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  try {
    git(["init", "-q", "-b", "main"]);
    git([
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--allow-empty",
      "-qm",
      "baseline",
    ]);
    git(["worktree", "add", "-q", "-b", "feature", tree]);
    const h = harness();
    // exec reports a failing command, it does not throw: a branch with no
    // upstream has no ahead/behind to report.
    h.context.exec = async (_cmd, args, options) => {
      try {
        return result(git(args, options.cwd));
      } catch (e) {
        return { code: e.status ?? 1, stdout: "", stderr: String(e.stderr ?? e.message) };
      }
    };
    h.live.spaces = [
      { id: "tree", name: "feature", folder: tree, tabs: [] },
      { id: "main", name: "main", folder: main, tabs: [] },
    ];
    h.mod.used = new Set(h.live.spaces.map((space) => JSON.stringify([null, space.folder])));
    for (const space of h.live.spaces) {
      h.mod.shown.add(space.id);
      await h.mod.check(JSON.stringify([null, space.folder]), h.cx);
    }
    await h.flush();
    const rows = h.mod.ordered();
    assert.deepEqual(
      Array.from(rows, (row) => row.w.id),
      ["main", "tree"],
    );
    assert.equal(rows[0].g.branch, "main");
    assert.equal(rows[1].g.branch, "feature");
    assert.equal(rows[0].g.repo, rows[1].g.repo);
    assert.ok(rows[1].tree);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("package is standalone with local icons and no layout or helper dependency", () => {
  const source = [
    "main.js",
    "views/spaces-order.js",
    "views/spaces-git.js",
    "views/spaces.js",
    "views/agents.js",
    "views/footer.js",
    "views/panel-toggle.js",
    "views/ui.js",
  ]
    .map((file) => fs.readFileSync(path.join(runtime, file), "utf8"))
    .join("\n");
  assert.doesNotMatch(
    source,
    /mods\/(?:pull-requests|workspace-chrome|factory-spaces)|herdr-pr/,
  );
  // The one look outside its folder: whether Myazin's Settings is installed, to show its button.
  assert.deepEqual(source.match(/appHome\(\)[^`]*/g), ["appHome()}/mods/myazin-settings/mod.json"]);
  const imports = [...source.replace("appHome()}/mods/myazin-settings/mod.json", "").matchAll(/mods\/([^/]+)\//g)];
  assert.ok(imports.every((match) => match[1] === "myazin-sidebar"));
  assert.doesNotMatch(source, /\bgh\b|pull_request|prObserver/, "no pull request code is left");
  for (const icon of [
    "branch",
    "server",
    "monitor",
    "chevron-down",
    "chevron-right",
    "plus",
    "panel-right",
    "clock",
    "layers",
    "git-branch",
    "tag",
    "check",
    "spinner",
    "pin",
    "pin-off",
    "settings",
    "sliders",
    "arrow-up",
    "arrow-down",
    "search",
    "sidebar",
    "grip-vertical",
    "arrow-down-a-z",
  ]) {
    assert.ok(fs.existsSync(path.join(runtime, `icons/${icon}.svg`)), icon);
  }
  // Every icon the code names by a literal is in the package, brand.js included.
  const all = source + fs.readFileSync(path.join(runtime, "views/brand.js"), "utf8");
  for (const [, icon] of all.matchAll(/Icon\("([^"]+)"/g))
    assert.ok(fs.existsSync(path.join(runtime, `icons/${icon}.svg`)), `icons/${icon}.svg`);
  assert.equal(JSON.parse(fs.readFileSync(path.join(runtime, "mod.json"))).place, "none");
  assert.equal(fs.existsSync(path.join(__dirname, "../layouts")), false);
});

test("spaces publish each space's main space for the agents block", () => {
  const h = harness();
  const repo = JSON.stringify([null, "/code/shop/.git"]);
  const other = JSON.stringify([null, "/code/lonely/.git"]);
  h.live.spaces = [
    { id: "main", name: "shop", folder: "/code/shop", tabs: [] },
    { id: "wt", name: "PR-6", folder: "/wt/pr-6", tabs: [] },
    { id: "orphan", name: "PR-9", folder: "/wt/pr-9", tabs: [] },
    { id: "plain", name: "notes", folder: "/notes", tabs: [] },
  ];
  const key = (folder) => JSON.stringify([null, folder]);
  h.mod.git = Object.create(null);
  h.mod.git[key("/code/shop")] = { repo, linked: false };
  h.mod.git[key("/wt/pr-6")] = { repo, linked: true };
  h.mod.git[key("/wt/pr-9")] = { repo: other, linked: true };
  h.mod.publishParents(h.live.spaces, new Map(h.live.spaces.map((sp) => [sp.id, key(sp.folder)])));
  const parents = h.values["myazin-sidebar.space-parents"];
  assert.equal(parents.main.label, "shop");
  assert.equal(parents.wt.label, "shop", "a worktree goes under its main space");
  assert.equal(parents.wt.key, parents.main.key);
  assert.equal(
    parents.orphan.label,
    "lonely",
    "without an open main space, the repository's folder",
  );
  assert.equal(parents.plain, undefined, "not a repository");
});

// Keyboard space switching: the list scrolls the shown space's row into view, once per change.
function scrolling() {
  const h = harness();
  h.live.spaces = ["trails", "maps", "api", "notes"].map((id) => ({ id, name: id, folder: `/${id}`, tabs: [], active: id === "trails" }));
  for (const sp of h.live.spaces) h.mod.shown.add(sp.id);
  const show = (id) => h.live.spaces.forEach((sp) => (sp.active = sp.id === id));
  return { h, show };
}

test("the list scrolls to the shown space when it changes, and only then", () => {
  const { h, show } = scrolling();
  h.mod.body(h.colors, false);
  assert.deepEqual(h.scrolled, [0]);
  h.mod.body(h.colors, false);
  assert.deepEqual(h.scrolled, [0], "no new space, no scroll");
  show("api");
  h.mod.body(h.colors, false);
  assert.deepEqual(h.scrolled, [0, 2]);
  assert.equal(find(h.mod.body(h.colors, false), "spaces-list").attributes.track_scroll.length, 1);
});

test("it scrolls to the space's group, its row and the rows under it, counting the rows above", () => {
  const { h, show } = scrolling();
  // As in the lists view: pinned agents on top, and each space's tabs under it.
  h.mod.above = () => ["pinned agent"];
  h.mod.under = ({ w }) => [`${w.id} tab 1`, `${w.id} tab 2`];
  show("api");
  const list = find(h.mod.body(h.colors, false), "spaces-list");
  assert.deepEqual(h.scrolled, [3], "1 pinned + the trails and maps groups");
  const group = list.nodes[3];
  assert.equal(group.nodes[0].id, "space-api");
  assert.deepEqual(group.nodes.slice(1), ["api tab 1", "api tab 2"]);
  show("notes");
  h.mod.body(h.colors, true);
  assert.deepEqual(h.scrolled, [3, 4], "on the rail a space is its own row");
});

test("a shown space that isn't listed, as in a folded machine, doesn't scroll, and coming back does", () => {
  const { h, show } = scrolling();
  h.live.spaces.push({ id: "far", name: "far", folder: "/far", tabs: [], machine: "server", active: false });
  h.mod.shown.add("far");
  h.mod.folded.add("server");
  show("maps");
  h.mod.body(h.colors, false);
  show("far");
  h.mod.body(h.colors, false);
  assert.deepEqual(h.scrolled, [2], "after the local machine header");
  show("maps");
  h.mod.body(h.colors, false);
  assert.deepEqual(h.scrolled, [2, 2], "back to maps, which may have scrolled away meanwhile");
});

test("a change that follows a press in the list doesn't scroll; a later one does", () => {
  const { h, show } = scrolling();
  let now = 100000;
  vm.runInContext("Date", h.context).now = () => now;
  const list = find(h.mod.body(h.colors, false), "spaces-list");
  assert.deepEqual(h.scrolled, [0]);
  list.handlers.mouse_down_left();
  show("api");
  now += 200;
  h.mod.body(h.colors, false);
  assert.deepEqual(h.scrolled, [0], "the clicked row stays under the pointer");
  now += 5000;
  show("notes");
  h.mod.body(h.colors, false);
  assert.deepEqual(h.scrolled, [0, 3]);
});

// Space sorting. Times are when something in a tab last changed state, as Herdr gives them;
// they seed a tab the first time it's seen, and after that a change of status stamps it.
const tab = (id, changed_at = null, working_since = null, status = null) => ({ id, changed_at, working_since, status });
function sortable(stored) {
  const h = harness(stored);
  h.live.spaces = [
    { id: "trails", name: "trails", folder: "/trails", tabs: [tab("t1", 100)] },
    { id: "maps", name: "Maps", folder: "/maps", tabs: [tab("t2", null), tab("t3", 300)] },
    { id: "quiet", name: "quiet", folder: "/quiet", tabs: [tab("t4")] },
    { id: "api", name: "api", folder: "/api", tabs: [tab("t5", 200)] },
    { id: "idle", name: "Idle", folder: "/idle", tabs: [] },
  ];
  for (const sp of h.live.spaces) h.mod.shown.add(sp.id);
  // Each look is a second later, so changes stamped one after another don't tie.
  let clock = 1e12;
  vm.runInContext("Date", h.context).now = () => (clock += 1000);
  return h;
}
const ids = (h) => Array.from(h.mod.ordered(), (r) => r.w.id);

test("spaces keep Herdr's order until a sort is picked", () => {
  const h = sortable();
  assert.deepEqual(ids(h), ["trails", "maps", "quiet", "api", "idle"]);
  h.values["spaces.sort"] = "nonsense";
  assert.deepEqual(ids(h), ["trails", "maps", "quiet", "api", "idle"]);
});

test("Recent puts the space with the latest change first, and quiet ones after in Herdr's order", () => {
  const h = sortable();
  h.values["spaces.sort"] = "recent";
  assert.deepEqual(ids(h), ["maps", "api", "trails", "quiet", "idle"]);
  h.live.spaces[2].tabs[0].status = "working";
  assert.deepEqual(ids(h), ["quiet", "maps", "api", "trails", "idle"]);
});

test("Recent doesn't move a space when looking at it turns done into idle", () => {
  const h = sortable();
  h.values["spaces.sort"] = "recent";
  ids(h);
  h.live.spaces[0].tabs[0].status = "done";
  assert.deepEqual(ids(h), ["trails", "maps", "api", "quiet", "idle"], "finishing is a change");
  h.live.spaces[1].tabs[1].status = "working";
  assert.deepEqual(ids(h), ["maps", "trails", "api", "quiet", "idle"]);
  h.live.spaces[0].tabs[0].status = "idle";
  h.live.spaces[0].tabs[0].changed_at = 2e12;
  assert.deepEqual(ids(h), ["maps", "trails", "api", "quiet", "idle"], "seeing it isn't");
});

test("Recent keeps its order across a restart", () => {
  const stored = {};
  const h = sortable(stored);
  h.values["spaces.sort"] = "recent";
  ids(h);
  h.live.spaces[2].tabs[0].status = "working";
  assert.deepEqual(ids(h), ["quiet", "maps", "api", "trails", "idle"]);
  const again = sortable(stored);
  again.values["spaces.sort"] = "recent";
  // After a restart Herdr has no stamps of its own.
  for (const sp of again.live.spaces) for (const t of sp.tabs) t.changed_at = null;
  again.live.spaces[2].tabs[0].status = "working";
  assert.deepEqual(ids(again), ["quiet", "maps", "api", "trails", "idle"]);
});

test("a sorted list holds still while a row is pressed, and the pressed row doesn't fade", () => {
  const h = sortable();
  h.values["spaces.sort"] = "recent";
  const tree = h.mod.body(h.colors, false);
  find(tree, "space-api").handlers.mouse_down_left({}, h.cx);
  find(tree, "space-trails").handlers.mouse_move({}, h.cx);
  h.live.spaces[2].tabs[0].status = "working";
  assert.deepEqual(ids(h), ["maps", "api", "trails", "quiet", "idle"], "held while pressed");
  const pressed = find(h.mod.body(h.colors, false), "space-api");
  assert.ok(!JSON.stringify(pressed).includes('"opacity"'), "not faded like a drag");
  pressed.handlers.mouse_up_left({}, h.cx);
  assert.deepEqual(JSON.parse(JSON.stringify(h.commands)), [{ name: "space.select", args: { id: "api" } }]);
  assert.deepEqual(ids(h), ["quiet", "maps", "api", "trails", "idle"], "moves once released");
});

test("Name sorts A to Z, case aside", () => {
  const h = sortable();
  h.values["spaces.sort"] = "name";
  assert.deepEqual(ids(h), ["api", "idle", "maps", "quiet", "trails"]);
});

test("a worktree stays under its main space, which sorts by the latest change in either", () => {
  const h = harness();
  h.live.spaces = [
    { id: "main", name: "repo", folder: "/repo", tabs: [tab("a", 10)] },
    { id: "other", name: "other", folder: "/other", tabs: [tab("b", 50)] },
    { id: "child", name: "feature", folder: "/tree", tabs: [tab("c", 90)] },
  ];
  for (const sp of h.live.spaces) h.mod.shown.add(sp.id);
  h.mod.git['[null,"/repo"]'] = { repo: '[null,"/repo/.git"]', linked: false, branch: "main" };
  h.mod.git['[null,"/tree"]'] = { repo: '[null,"/repo/.git"]', linked: true, branch: "feature" };
  h.values["spaces.sort"] = "recent";
  const rows = h.mod.ordered();
  assert.deepEqual(Array.from(rows, (r) => r.w.id), ["main", "child", "other"]);
  assert.equal(rows[0].kids, 1);
  assert.ok(rows[1].tree);
  h.values["spaces.sort"] = "name";
  assert.deepEqual(ids(h), ["other", "main", "child"]);
});

test("the list's header has no sort or New folder: they're in its right-click menu", () => {
  const h = sortable();
  const header = h.mod.header(h.colors, false);
  assert.equal(find(header, "space-sort"), undefined);
  assert.equal(find(header, "space-new-folder"), undefined);
  assert.ok(find(header, "space-new"));
});

test("the lists view's sort menu sits beside New space, shows the choice, and remembers a pick", () => {
  const h = sortable();
  h.mod.header = () => h.mod.headerButtons();
  const header = h.mod.header(h.colors, false);
  const trigger = find(header, "space-sort");
  assert.ok(trigger, "the menu's button is in the header");
  assert.ok(find(header, "space-new"), "beside New space");
  h.mod.sortOpen = true;
  const open = h.mod.header(h.colors, false);
  assert.match(text(find(open, "space-sort-menu-body")), /Sort: Manual\s+Sort: Recent\s+Sort: Name/);
  const checked = (tree, id) => JSON.stringify(find(tree, id), (k, v) => (k === "svgPath" || typeof v !== "string" ? v : undefined)).includes("icons/check.svg");
  const icon = (tree) => JSON.stringify(find(tree, "space-sort")).match(/icons\/([a-z-]+)\.svg/)?.[1];
  assert.ok(checked(open, "space-sort-manual") && !checked(open, "space-sort-recent"), "Manual is ticked");
  assert.equal(icon(open), "grip-vertical");
  find(open, "space-sort-recent").handlers.click({}, h.cx);
  assert.equal(h.values["spaces.sort"], "recent");
  assert.equal(h.mod.sortOpen, false);
  h.mod.sortOpen = true;
  const after = h.mod.header(h.colors, false);
  assert.ok(checked(after, "space-sort-recent") && !checked(after, "space-sort-manual"), "Recent is ticked");
  assert.equal(icon(after), "clock");
  assert.deepEqual(ids(h), ["maps", "api", "trails", "quiet", "idle"]);
});

test("dragging moves a space only in Herdr's order; sorted, a press just selects", () => {
  const h = sortable();
  const drag = (from, to) => {
    const rows = h.mod.ordered();
    const tree = h.mod.body(h.colors, false);
    find(tree, `space-${rows[from].w.id}`).handlers.mouse_down_left({}, h.cx);
    find(tree, `space-${rows[to].w.id}`).handlers.mouse_move({}, h.cx);
    find(h.mod.body(h.colors, false), `space-${rows[to].w.id}`).handlers.mouse_up_left({}, h.cx);
  };
  drag(0, 3);
  assert.deepEqual(JSON.parse(JSON.stringify(h.commands.at(-1))), { name: "space.move", args: { id: "trails", index: 4 } });
  h.commands.length = 0;
  h.values["spaces.sort"] = "recent";
  drag(0, 2);
  assert.equal(h.commands.length, 0);
  const first = h.mod.ordered()[0].w.id;
  const tree = h.mod.body(h.colors, false);
  find(tree, `space-${first}`).handlers.mouse_down_left({}, h.cx);
  find(h.mod.body(h.colors, false), `space-${first}`).handlers.mouse_up_left({}, h.cx);
  assert.deepEqual(JSON.parse(JSON.stringify(h.commands)), [{ name: "space.select", args: { id: "maps" } }]);
});


test("this computer's + and New space there make the space here, not on the focused space's machine", () => {
  const h = harness();
  const cx = { stop_propagation() {} };
  h.mod.machineAddButton(null, h.colors).handlers.click({}, cx);
  h.mod.newSpaceRow(null, h.colors, false).handlers.click({}, cx);
  h.mod.machineAddButton("server", h.colors).handlers.click({}, cx);
  assert.deepEqual(
    h.commands.map((c) => JSON.stringify(c.args)),
    ['{"machine":""}', '{"machine":""}', '{"machine":"server"}'],
  );
});

test("a check loads the mod without helpers, timers or Git", () => {
  const check = harness({}, { checking: true });
  assert.equal(check.hcCalls, 0, "no machine list during a check");
  assert.equal(check.timers.length, 0, "no timers during a check");
  const live = harness();
  assert.equal(live.hcCalls, 1, "a live window asks for the machines");
  assert.equal(live.timers.length, 2, "and keeps two timers");
});

test("a repo that is gone stops its watch", () => {
  const h = harness();
  let cancelled = 0;
  h.context.watchFolder = () => {
    const pending = new Promise(() => {});
    pending.cancel = () => {
      cancelled++;
    };
    return pending;
  };
  const repo = JSON.stringify([null, "/repo/.git"]);
  h.mod.watch(repo, h.cx);
  assert.equal(h.mod.watching.size, 1);
  h.mod.git = { '[null,"/repo"]': { repo } };
  h.mod.prune(new Map([["s1", '[null,"/repo"]']]));
  assert.equal(cancelled, 0, "the repo is still in use");
  h.mod.prune(new Map());
  assert.equal(cancelled, 1, "the watch is stopped");
  assert.equal(h.mod.watching.size, 0);
});

test("a watch that keeps ending at once is armed again only after a pause", async () => {
  const h = harness();
  let armed = 0;
  h.context.watchFolder = () => {
    armed++;
    const pending = Promise.resolve([]); // taken back by Herdr straight away
    pending.cancel = () => {};
    return pending;
  };
  h.mod.watch(JSON.stringify([null, "/repo/.git"]), h.cx);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(armed, 1, "no new watch before the pause ends");
  const pause = h.later.at(-1);
  assert.ok(pause && pause.ms >= 1000, "a pause of a second or more");
  assert.ok(h.mod.watching.get(JSON.stringify([null, "/repo/.git"])).due > 0, "and the repo is read again");
  pause.fn();
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(armed, 2);
});

test("a machine that needs a login shows the command that fixes it", () => {
  const h = harness();
  h.mod.machines = [{ name: "server", state: "needs_login" }];
  const row = h.mod.loginRow("server", h.colors);
  assert.match(text(row), /hc machine login server/);
  assert.ok(find(row, "machine-login-copy-server"));
  h.mod.machines = [{ name: "server", state: "connected" }];
  assert.equal(h.mod.loginRow("server", h.colors), null, "a connected machine needs no login");
});

test("a machine that was rebuilt offers to connect to the new one", () => {
  const h = harness();
  h.mod.machines = [
    { name: "server", state: "unreachable", why: 'a different core answers there ("vps")' },
  ];
  assert.ok(h.mod.rebuilt(h.mod.machines[0]));
  assert.ok(find(h.mod.machineHeader("server", h.colors, false), "machine-connect-server"));
  h.mod.machines = [{ name: "server", state: "unreachable", why: "the host is asleep" }];
  assert.equal(h.mod.rebuilt(h.mod.machines[0]), false, "another reason is not a rebuild");
});

test("the header warns when the machine stops its agents at logout", () => {
  const h = harness();
  h.mod.machines = [{ name: "server", state: "connected", keeps_running_after_logout: false }];
  assert.ok(find(h.mod.machineHeader("server", h.colors, false), "machine-logout-server"));
  h.mod.machines = [{ name: "server", state: "connected", keeps_running_after_logout: true }];
  assert.equal(find(h.mod.machineHeader("server", h.colors, false), "machine-logout-server"), undefined);
});

test("a drag moves a space to Herdr's own place, not the row's", () => {
  const h = harness();
  h.live.spaces = [
    { id: "tree", name: "feature", folder: "/tree", tabs: [] },
    { id: "main", name: "repo", folder: "/repo", tabs: [] },
  ];
  for (const s of h.live.spaces) h.mod.shown.add(s.id);
  h.mod.git['[null,"/repo"]'] = { repo: '[null,"/repo/.git"]', linked: false, branch: "main" };
  h.mod.git['[null,"/tree"]'] = { repo: '[null,"/repo/.git"]', linked: true, branch: "feature" };
  // The worktree hangs under its main space in the list, but keeps its own
  // place in Herdr's order.
  assert.deepEqual(
    Array.from(h.mod.ordered(), (r) => r.w.id),
    ["main", "tree"],
  );
  h.commands.length = 0;
  find(h.mod.body(h.colors, false), "space-main").handlers.mouse_down_left({}, h.cx);
  find(h.mod.body(h.colors, false), "space-tree").handlers.mouse_move({}, h.cx);
  find(h.mod.body(h.colors, false), "space-tree").handlers.mouse_up_left({}, h.cx);
  assert.deepEqual(JSON.parse(JSON.stringify(h.commands.at(-1))), {
    name: "space.move",
    args: { id: "main", index: 1 },
  });
});

// The worktree spaces are moved under their main checkout in Herdr's own
// order, so the number keys pick the space the row shows.
function nested(h) {
  h.live.spaces = [
    { id: "tree", name: "feature", folder: "/tree", tabs: [] },
    { id: "main", name: "repo", folder: "/repo", tabs: [] },
  ];
  for (const s of h.live.spaces) h.mod.shown.add(s.id);
  h.mod.git['[null,"/repo"]'] = { repo: '[null,"/repo/.git"]', linked: false, branch: "main" };
  h.mod.git['[null,"/tree"]'] = { repo: '[null,"/repo/.git"]', linked: true, branch: "feature" };
  return h;
}

test("a worktree space is moved under its main checkout in Herdr's order", () => {
  const h = nested(harness());
  h.mod.reorder();
  assert.deepEqual(JSON.parse(JSON.stringify(h.commands)), [
    { name: "space.move", args: { id: "main", index: 1 } },
  ]);
});

test("drawing the list never moves Herdr's spaces", () => {
  const h = nested(harness());
  h.mod.ordered();
  h.mod.render();
  assert.deepEqual(h.commands, [], "only the tick reorders");
});

test("the tick reorders and publishes parents only when spaces or Git change", () => {
  const h = nested(harness());
  let published = 0;
  const set = h.context.setShared;
  h.context.setShared = (key, value) => {
    if (key === "myazin-sidebar.space-parents") published++;
    return set(key, value);
  };
  h.mod.prune = () => {};
  h.mod.used = new Set(['[null,"/repo"]', '[null,"/tree"]']);
  h.mod.checkNew(h.cx);
  assert.equal(published, 1);
  assert.equal(h.commands.filter((c) => c.name === "space.move").length, 1);
  h.live.spaces = [h.live.spaces[1], h.live.spaces[0]]; // Herdr took the move
  h.mod.ordering = null;
  h.commands.length = 0;
  h.mod.checkNew(h.cx);
  h.mod.checkNew(h.cx);
  assert.equal(published, 2, "the new order once, then nothing new");
  assert.deepEqual(h.commands.filter((c) => c.name === "space.move"), []);
});

test("the moves stop once Herdr's order is the nested one", () => {
  const h = nested(harness());
  h.mod.reorder();
  // Herdr's order is now the nested one.
  h.live.spaces = [
    { id: "main", name: "repo", folder: "/repo", tabs: [] },
    { id: "tree", name: "feature", folder: "/tree", tabs: [] },
  ];
  h.commands.length = 0;
  h.mod.reorder();
  assert.deepEqual(h.commands, [], "nothing left to move");
});

test("a move that did not reach Herdr is tried again after a second", () => {
  const h = nested(harness());
  h.live.machines = [{ name: null, layout: "ready" }];
  let now = 1000;
  vm.runInContext("Date", h.context).now = () => now;
  h.mod.reorder();
  assert.equal(h.commands.length, 1);
  h.mod.reorder();
  assert.equal(h.commands.length, 1, "not on every tick");
  now += 2000;
  h.mod.reorder();
  assert.equal(h.commands.length, 2, "tried again once the machine answers");
});

test("spaces of another machine keep their own block", () => {
  const h = harness();
  h.live.spaces = [
    { id: "remote", name: "remote", folder: "/tree", machine: "server", tabs: [] },
    { id: "main", name: "repo", folder: "/repo", tabs: [] },
  ];
  for (const s of h.live.spaces) h.mod.shown.add(s.id);
  h.mod.git['[null,"/repo"]'] = { repo: '[null,"/repo/.git"]', linked: false, branch: "main" };
  h.mod.git['["server","/tree"]'] = { repo: '["server","/repo/.git"]', linked: true, branch: "feature" };
  h.mod.ordered();
  assert.deepEqual(h.commands, [], "a worktree of another machine is not moved here");
});

test("render reuses one snapshot of spaces, panes, machines and shared state across rows", () => {
  const h = harness();
  h.live.machines = [{ name: "server", state: "connected", layout: "ready" }];
  h.live.spaces = Array.from({ length: 12 }, (_, i) => ({
    id: `s${i}`,
    name: `space-${i}`,
    folder: `/repo-${i}`,
    active: i === 0,
    tabs: [{ id: `t${i}`, status: "idle" }],
  }));
  h.live.panes = Array.from({ length: 24 }, (_, i) => ({
    pane: `p${i}`,
    terminal: `term-${i}`,
    tab: `t${i % 12}`,
    cwd: `/repo-${i % 12}`,
    branch: `feat-${i % 12}`,
  }));
  for (const s of h.live.spaces) {
    h.mod.shown.add(s.id);
    h.mod.git[JSON.stringify([null, s.folder])] = { branch: `feat-${s.id.slice(1)}`, repo: "r", linked: false };
  }
  const counts = { spaces: 0, panes: 0, machines: 0, shared: 0 };
  for (const name of Object.keys(counts)) {
    const orig = h.context[name];
    h.context[name] = (...args) => {
      counts[name]++;
      return orig(...args);
    };
  }
  const tree = h.mod.render();
  assert.deepEqual(counts, { spaces: 1, panes: 1, machines: 1, shared: 4 });
  assert.equal(h.mod.renderFrame, null);
  assert.ok(text(tree).includes("feat-1"));
});

test("render replaces a stale renderFrame left by an interrupted pass", () => {
  const h = harness();
  h.live.spaces = [{ id: "fresh", name: "fresh-space", folder: "/fresh", active: true, tabs: [] }];
  h.mod.shown.add("fresh");
  h.mod.renderFrame = {
    sp: [{ id: "stale", name: "stale-space", folder: "/stale", active: true, tabs: [] }],
    ps: [],
    ms: [],
    sort: { id: "manual" },
    colors: {},
    folderBySpace: new Map([["stale", "/stale"]]),
    branchBySpace: new Map(),
    checkoutKeyBySpace: new Map([["stale", '[null,"/stale"]']]),
    statusBySpace: new Map(),
  };
  const tree = h.mod.render();
  assert.equal(h.mod.renderFrame, null);
  assert.ok(text(tree).includes("fresh-space"));
  assert.ok(!text(tree).includes("stale-space"));
});

test("show_repo puts the repository before the branch, by default only when it differs", () => {
  const h = harness();
  const g = { name: "brain-agent", branch: "feature/x" };
  assert.equal(h.mod.branchLabel(g, "brain-agent"), "feature/x", "same name: said once");
  assert.equal(h.mod.branchLabel(g, "PR-12"), "brain-agent · feature/x");
  assert.equal(h.mod.branchLabel({ name: "shop", branch: "main" }, "notes"), "shop · main");
  h.mod.settings = { ...h.mod.settings, show_repo: "always" };
  assert.equal(h.mod.branchLabel(g, "brain-agent"), "brain-agent · feature/x");
  h.mod.settings = { ...h.mod.settings, show_repo: "off" };
  assert.equal(h.mod.branchLabel(g, "PR-12"), "feature/x");
  assert.equal(h.mod.branchLabel(null, "x"), "", "not a repository");
});

test("row_agents shows a spinner while agents work and a count of those that need you", () => {
  const h = harness();
  h.live.agents = [
    { space: "s", status: "working" },
    { space: "s", status: "blocked" },
    { space: "s", status: "blocked" },
    { space: "s", status: "done" },
    { space: "other", status: "working" },
  ];
  const w = { id: "s", name: "s" };
  const tail = h.mod.agentTail(w, h.colors);
  assert.match(text(tail), /\b2\b/, "two need you");
  assert.equal(tail.nodes.filter((n) => String(n.svgPath ?? "").endsWith("spinner.svg")).length, 1, "one spinner");
  assert.equal(tail.nodes.length, 2, "no done dot by default");
  h.mod.settings = { ...h.mod.settings, row_agents: "all" };
  assert.equal(h.mod.agentTail(w, h.colors).nodes.length, 3, "all adds the done dot");
  h.mod.settings = { ...h.mod.settings, row_agents: "off" };
  assert.equal(h.mod.agentTail(w, h.colors).nodes.length, 0);
  assert.equal(h.mod.agentTail({ id: "quiet", name: "q" }, h.colors).nodes.length, 0, "a space without agents");
});

test("the filter keeps spaces whose name, branch or repository hold every word", () => {
  const h = harness();
  h.live.spaces = [
    { id: "a", name: "brain-agent", folder: "/a", tabs: [] },
    { id: "b", name: "catalog", folder: "/b", tabs: [] },
    { id: "c", name: "notes", folder: "/c", tabs: [] },
  ];
  for (const s of h.live.spaces) h.mod.shown.add(s.id);
  h.mod.git['[null,"/a"]'] = { name: "brain-agent", branch: "feature/asana", repo: "ra", linked: false };
  h.mod.git['[null,"/b"]'] = { name: "4p-catalog", branch: "main", repo: "rb", linked: false };
  const ids = () => Array.from(h.mod.ordered(), (r) => r.w.id);
  assert.deepEqual(ids(), ["a", "b", "c"]);
  h.mod.setFilterShown(true); // The field starts hidden; the header's button shows it.
  h.mod.filter.set_value("asana");
  assert.deepEqual(ids(), ["a"], "by branch");
  h.mod.filter.set_value("4p main");
  assert.deepEqual(ids(), ["b"], "by repository and branch, every word");
  h.mod.filter.set_value("NOTES");
  assert.deepEqual(ids(), ["c"], "case does not matter");
  h.mod.filter.fire("submit", null, h.cx);
  assert.deepEqual(JSON.parse(JSON.stringify(h.commands.at(-1))), { name: "space.select", args: { id: "c" } });
  h.mod.settings = { ...h.mod.settings, filter: "off" };
  assert.deepEqual(ids(), ["a", "b", "c"], "a hidden filter filters nothing");
});

test("next and previous walk the list as shown, wrapping round", () => {
  const h = harness();
  h.live.spaces = ["b", "a", "c"].map((id) => ({ id, name: id, folder: `/${id}`, tabs: [], active: id === "b" }));
  for (const s of h.live.spaces) h.mod.shown.add(s.id);
  h.values["spaces.sort"] = "name"; // shown a, b, c; Herdr's own order b, a, c
  const selected = () => h.commands.at(-1).args.id;
  h.mod.step(1);
  assert.equal(selected(), "c");
  h.mod.step(-1);
  assert.equal(selected(), "a");
  h.live.spaces.forEach((s) => (s.active = s.id === "c"));
  h.mod.step(1);
  assert.equal(selected(), "a", "wraps after the last");
});

test("an inactive window reads each new checkout once and polls nothing", async () => {
  const h = harness();
  h.live.active = false;
  let reads = 0;
  h.context.exec = async (_cmd, args) => {
    if (args.includes("--show-toplevel")) reads++;
    return args.includes("--show-toplevel") ? result("/a\n/a/.git\nrefs/heads/topic\n") : { code: 1, stdout: "", stderr: "" };
  };
  h.live.spaces = [{ id: "a", name: "a", folder: "/a", tabs: [] }];
  h.mod.checkNew(h.cx);
  await h.flush();
  assert.equal(reads, 1, "the new checkout is read in the background");
  assert.equal(h.mod.git['[null,"/a"]'].branch, "topic");
  for (let i = 0; i < 5; i++) h.mod.checkNew(h.cx);
  await h.flush();
  assert.equal(reads, 1, "and not again while the window is inactive");
});


// ── Folders, machine looks and the rail (ideas from falcon-sidebar) ─────────

const FOLDERS = "myazin-sidebar.folders";
function filed(h, list, of = {}) {
  h.values[FOLDERS] = { "": { list, of } };
}

test("a folder's rules collect spaces by where they work; a put space stays where it was put", () => {
  const h = sortable();
  h.live.spaces.find((s) => s.id === "api").folder = "/Users/me/code/client-api";
  filed(h, [{ id: "f1", name: "Clients", rules: "~/code/client-*" }, { id: "f2", name: "Maps", rules: "" }], { maps: "f2", trails: "" });
  const rows = h.mod.ordered();
  const at = h.mod.folderIndex(rows);
  assert.equal(at.get("api"), "f1");
  assert.equal(at.get("maps"), "f2");
  assert.equal(at.get("trails"), null);
  // The list and next/prev go folder by folder, then the spaces in none.
  assert.deepEqual([...h.mod.visibleIds()], ["api", "maps", "trails", "quiet", "idle"]);
});

test("a folded folder hides its spaces from the list and from next/prev, but not while filtering", () => {
  const h = sortable();
  filed(h, [{ id: "f1", name: "Work", folded: true }], { api: "f1" });
  assert.deepEqual([...h.mod.visibleIds()], ["trails", "maps", "quiet", "idle"]);
  const tree = h.mod.body(h.colors, false);
  assert.ok(find(tree, "folder-local-f1"));
  assert.equal(find(tree, "space-api"), undefined);
  h.mod.setFilterShown(true);
  h.mod.filter.set_value("api");
  assert.deepEqual([...h.mod.visibleIds()], ["api"]);
});

test("a space dropped on a folder goes in it; a click on the folder folds it", () => {
  const h = sortable();
  filed(h, [{ id: "f1", name: "Work" }]);
  let tree = h.mod.body(h.colors, false);
  find(tree, "space-quiet").handlers.mouse_down_left({}, h.cx);
  find(tree, "folder-local-f1").handlers.mouse_move({}, h.cx);
  find(h.mod.body(h.colors, false), "folder-local-f1").handlers.mouse_up_left({}, h.cx);
  assert.equal(h.values[FOLDERS][""].of.quiet, "f1");
  assert.equal(h.commands.filter((c) => c.name === "space.select").length, 0, "a drop doesn't select");
  find(h.mod.body(h.colors, false), "folder-local-f1").handlers.mouse_up_left({}, h.cx);
  assert.equal(h.values[FOLDERS][""].list[0].folded, true);
});

test("a space dropped on a row in no folder, or on Drop here, leaves its folder", () => {
  const h = sortable();
  filed(h, [{ id: "f1", name: "Work" }], { quiet: "f1", api: "f1" });
  let tree = h.mod.body(h.colors, false);
  find(tree, "space-quiet").handlers.mouse_down_left({}, h.cx);
  find(tree, "space-trails").handlers.mouse_move({}, h.cx);
  find(h.mod.body(h.colors, false), "space-trails").handlers.mouse_up_left({}, h.cx);
  assert.equal(h.values[FOLDERS][""].of.quiet, "");
  tree = h.mod.body(h.colors, false);
  find(tree, "space-api").handlers.mouse_down_left({}, h.cx);
  find(tree, "space-trails").handlers.mouse_move({}, h.cx);
  const out = find(h.mod.body(h.colors, false), "spaces-drop-out");
  assert.ok(out, "Drop here shows while a filed space is dragged");
  out.handlers.mouse_move({}, h.cx);
  out.handlers.mouse_up_left({}, h.cx);
  assert.equal(h.values[FOLDERS][""].of.api, "");
});

test("Herdr's order groups the spaces of each folder, so the number keys follow the list", () => {
  const h = sortable();
  filed(h, [{ id: "f1", name: "Work" }], { idle: "f1", quiet: "f1" });
  h.mod.settings = { ...h.mod.settings, nest_worktrees: false };
  h.mod.reorder();
  const moves = h.commands.filter((c) => c.name === "space.move").map((c) => [c.args.id, c.args.index]);
  assert.deepEqual(moves, [["quiet", 1], ["idle", 2]]);
});

test("a folder's + starts a space in its start folder, and the new space goes in the folder", () => {
  const h = sortable();
  filed(h, [{ id: "f1", name: "Work", start: "~/code/work" }]);
  h.mod.newSpace(null, "f1");
  assert.deepEqual(JSON.parse(JSON.stringify(h.commands.at(-1))), {
    name: "space.new",
    args: { machine: "", folder: "/Users/me/code/work" },
  });
  h.live.spaces.push({ id: "fresh", name: "work", folder: "/Users/me/code/work", tabs: [] });
  h.mod.adopt(h.live.spaces);
  assert.equal(h.values[FOLDERS][""].of.fresh, "f1");
});

test("a popup's ask is done by the list once", () => {
  const h = sortable();
  h.values["myazin-sidebar.ask"] = { action: "new-space", machine: "server", at: 5 };
  h.mod.answerAsk(h.cx);
  h.mod.answerAsk(h.cx);
  assert.equal(h.commands.filter((c) => c.name === "space.new").length, 1);
  assert.equal(h.values["myazin-sidebar.ask"], null);
});

test("a folded machine says how many spaces it has and how many agents work or need you", () => {
  const h = harness();
  h.live.machines = [{ name: "server", state: "connected", layout: "ready" }];
  h.live.spaces = [
    { id: "a", name: "a", folder: "/a", machine: "server", tabs: [] },
    { id: "b", name: "b", folder: "/b", machine: "server", tabs: [] },
  ];
  h.live.agents = [
    { space: "a", status: "working" },
    { space: "b", status: "blocked" },
  ];
  for (const s of h.live.spaces) h.mod.shown.add(s.id);
  h.mod.machines = [{ name: "server", state: "connected" }];
  h.mod.folded.add("server");
  const tree = h.mod.body(h.colors, false);
  assert.match(text(tree), /2 spaces · 1 working · 1 needs you/);
  // Another machine's name and line take its color.
  assert.match(JSON.stringify(find(tree, "machine-server")), /"text_color":\["#[0-9a-f]{6}"\]/);
});

test("the rail shows each space's avatar with a dot when an agent needs you, in a card per machine", () => {
  const h = harness();
  h.live.machines = [{ name: "server", state: "connected", layout: "ready" }];
  h.live.spaces = [
    { id: "a", name: "alpha", folder: "/a", tabs: [] },
    { id: "b", name: "beta", folder: "/b", machine: "server", tabs: [] },
  ];
  h.live.agents = [{ space: "a", status: "blocked" }];
  h.colors.blocked = "#ff0000";
  h.colors.chrome = "#000000";
  for (const s of h.live.spaces) h.mod.shown.add(s.id);
  h.mod.machines = [{ name: "server", state: "connected" }];
  const tree = h.mod.body(h.colors, true);
  assert.ok(find(tree, "machine-card-local"));
  assert.ok(find(tree, "machine-card-server"));
  const row = find(tree, "space-a");
  assert.deepEqual(row.attributes.tooltip, ["alpha"]);
  assert.match(text(row), /A/);
  assert.ok(row.nodes.some((n) => n?.attributes?.absolute && n.attributes.bg?.[0] === "#ff0000"), "a red dot");
  assert.ok(!find(tree, "space-b").nodes.some((n) => n?.attributes?.absolute), "no dot where nothing waits");
});
