// Myazin's Skills: the skills library and who gets which skill (ctrl-shift-a,
// "mod.open:myazin-skills").
//
// Every skill lives once, in ~/.agents/library/skills; agents get symlinks. ~/.agents/skills is the
// shared folder ("universal"): Codex and Pi read it by themselves, Claude Code needs links of
// its own. ~/.agents/library/skills.json says which links should be there, and the window shows
// where the disk differs. skills.mjs does all the reading and changing (it works without Herdr
// too), model.js turns its answer into rows, this file draws them.
//
// Idea: the owner's skill-audit, and the skillshare panel (runkids/skillshare). Own code.
import { View, div, image, svg } from "gpui-kit";
import { Input, InputState, ScrollHandle, TextView, h_flex, v_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, focused, home, knownAgents, props, readTextFile, run, settings as appSettings, spaces, theme } from "herdr";
import { loadSettings } from "./settings.js";
import { activeFill, fieldBorder, fieldLine } from "./field.js";
import { L, setLanguage } from "./i18n.js";
import { EVERYWHERE, FILTERS, VIEWS, cellOf, compareUrl, countsOf, githubUrl, hasUpdate, isOn, isTrouble, move, rowsOf, updateStates, updateTask } from "./model.js";

const MOD = "myazin-skills";
const ENGINE = `${appHome()}/mods/${MOD}/skills.mjs`;
const DEFAULTS = { language: "en", key: "ctrl-shift-a" };

// The house scales (modules/ai/config/.config/herdr-app/mods/AGENTS.md).
const TEXT = { badge: 10, caption: 11, small: 12, tab: 12.8, body: 13 };
const RADIUS = { small: 4, control: 6, row: 7 };
const ROW_H = 30;
const CELL_W = 34;
const MENU_W = 230;
const MAX_TEXT = 200000;
const FILES_SHOWN = 8;

const TARGETS = {
  universal: { name: "Shared", icon: `mods/${MOD}/icons/layers.svg` },
  claude: { name: "Claude Code", icon: "icons/claude.svg", picture: true },
  codex: { name: "Codex", icon: "icons/codex.svg", picture: true },
  pi: { name: "Pi", icon: "icons/pi.svg" },
};
const VIEW_NAMES = { library: "Library", outside: "Outside", plugins: "Plugins", doubles: "Doubles", trash: "Trash" };
const FILTER_NAMES = { all: "All", on: "On", off: "Off", updates: "Updates" };
const CELL_WORDS = {
  on: "on", off: "off", none: "not installed", missing: "the link is missing", extra: "the link is not wanted",
  real: "taken by a folder of its own", link: "taken by a link elsewhere", broken: "dead link",
};
const FOREIGN_WORDS = { real: "A folder of its own", link: "A link elsewhere", broken: "A dead link" };
const UPDATE_WORDS = { same: "up to date", changed: "changed upstream", moved: "gone upstream", gone: "gone upstream", unknown: "can't compare" };

const icon = (name, size = 14) => svg(`mods/${MOD}/icons/${name}.svg`).size(size).flex_none();
const targetOf = (id) => TARGETS[id] ?? { name: id, icon: `mods/${MOD}/icons/folder.svg` };
const targetIcon = (id, size, color) => (targetOf(id).picture ? image(targetOf(id).icon).size(size).flex_none() : svg(targetOf(id).icon).size(size).flex_none().text_color(color));
const absolute = (p) => (p.startsWith("~") ? `${home()}${p.slice(1)}` : p);
const stop = (_e, cx) => cx.stop_propagation();

function ago(at) {
  const min = Math.floor((Date.now() - at) / 60000);
  if (min < 1) return L("just now");
  if (min < 60) return L("{0} min ago", min);
  if (min < 48 * 60) return L("{0} h ago", Math.floor(min / 60));
  return L("{0} d ago", Math.floor(min / 1440));
}

// A file that isn't Markdown, fenced so Herdr colours it. The fence is longer than any inside.
function fenced(name, text) {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const mark = "`".repeat(longest + 1);
  return `${mark}${/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? ""}\n${text}\n${mark}`;
}

export default class MyazinSkills extends View {
  init(_props, cx) {
    this.overlay = props()?.overlay ?? null;
    this.data = null; // What skills.mjs scan answered.
    this.busy = null; // What it is doing now, in words.
    this.note = null; // { text, error } after a change.
    this.view = VIEWS.includes(localStorage.getItem("view")) ? localStorage.getItem("view") : "library";
    this.filter = "all";
    this.pick = null; // The chosen row's key.
    this.shown = null; // The chosen skill's files: { path, files, file, text, problem }.
    this.allFiles = false;
    this.menu = null; // { x, y, items }
    this.pressed = null; // The row a right press fell on, for the root's handler.
    this.confirm = null; // { title, detail, run }
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.makeInput("");
    if (checking()) return;
    cx.spawn(async (cx) => {
      const { settings, problems } = await loadSettings(MOD, DEFAULTS);
      for (const p of problems) console.warn(`${MOD} mod.json settings: ${p}`);
      setLanguage(settings.language);
      // The language is known only now, and a field keeps the placeholder it was made with.
      this.makeInput(L("Search by name and description"), this.input.value());
      await this.scan(cx);
    });
  }

  makeInput(placeholder, value = "") {
    this.input = InputState.new({ placeholder, value });
    this.input.on("change", (_e, cx) => { this.pick = null; this.keepPick(cx); cx.notify(); });
    // Cmd-Enter turns the chosen skill on or off; Enter alone does nothing, so a habit of
    // searching with it changes no links.
    this.input.on("submit", (e, cx) => { if (e?.secondary && !this.confirm) this.toggleChosen(cx); });
    this.input.focus();
  }

  // ── The engine ─────────────────────────────────────────────────────────────

  async engine(args, timeout = 30000) {
    const r = await exec("node", [ENGINE, ...args], { timeout });
    let out = null;
    try { out = JSON.parse(r.stdout); } catch { /* below */ }
    if (!out) throw new Error((r.stderr || `skills.mjs exited with ${r.code}`).trim().split("\n").slice(-2).join(" "));
    if (out.error) throw new Error(out.error);
    return out;
  }

  async scan(cx) {
    try {
      this.data = await this.engine(["scan"]);
    } catch (e) {
      this.note = { text: String(e?.message ?? e), error: true };
    }
    this.keepPick(cx);
    cx.notify();
  }

  // One change at a time: the words while it runs, then what's on disk again, and the outcome.
  act(cx, busy, work, done) {
    if (this.busy) return;
    this.busy = busy;
    this.note = null;
    this.confirm = null;
    cx.notify();
    cx.spawn(async (cx) => {
      let note = null;
      try {
        const out = await work();
        const text = typeof done === "function" ? done(out) : done;
        note = text ? { text } : null;
      } catch (e) {
        note = { text: String(e?.message ?? e), error: true };
      }
      await this.scan(cx);
      this.busy = null;
      this.note = note ?? this.note;
      cx.notify();
    });
  }

  setTarget(cx, name, target, on) {
    this.act(cx, L("Reading skills…"), () => this.engine(["set", "--skill", name, "--target", target, on ? "--on" : "--off"]), null);
  }

  // The whole skill: on puts it in the shared folder and Claude Code, off takes every link away.
  toggleSkill(cx, s) {
    const on = !isOn(s);
    const list = on
      ? this.data.targets.filter((t) => EVERYWHERE.includes(t.id) && t.installed).map((t) => t.id)
      : Object.entries(s.targets).filter(([, x]) => x.want || x.state === "on").map(([id]) => id);
    this.act(cx, L("Reading skills…"), async () => {
      for (const id of list) await this.engine(["set", "--skill", s.name, "--target", id, on ? "--on" : "--off"]);
    }, on ? L("Turned on {0}", s.name) : L("Turned off {0}", s.name));
  }

  toggleChosen(cx) {
    const row = this.chosen();
    if (row?.kind === "skill") this.toggleSkill(cx, row.skill);
  }

  sync(cx) {
    this.act(cx, L("Reading skills…"), () => this.engine(["sync"]), L("Links synced"));
  }

  checkUpdates(cx) {
    this.act(cx, L("Asking GitHub…"), () => this.engine(["updates"], 120000), () => {
      const n = Object.values(updateStates(this.data?.updates, this.data?.skills ?? [])).filter(hasUpdate).length;
      return n ? L("{0} updates found", n) : L("No updates");
    });
  }

  askTrash(cx, name, target = null) {
    this.confirm = {
      title: L("Move {0} to the trash?", name),
      detail: target ? L("You can bring it back.") : L("Its links go too. You can bring it back."),
      run: (cx) => this.act(cx, L("Reading skills…"), () => this.engine(["trash", "--skill", name, ...(target ? ["--target", target] : [])]), L("Moved {0} to the trash", name)),
    };
    cx.notify();
  }

  adopt(cx, f) {
    this.act(cx, L("Reading skills…"), () => this.engine(["adopt", "--skill", f.name, "--target", f.target]), L("Moved {0} to the library", f.name));
  }

  restore(cx, r) {
    this.act(cx, L("Reading skills…"), () => this.engine(["restore", "--id", r.id]), L("Restored {0}", r.skill));
  }

  // The sources of a skill that changed since they were recorded.
  changedSources(name) {
    return (this.data?.updates?.sources ?? []).filter((u) => u.skill === name && hasUpdate(u.state));
  }

  startUpdate(cx, s) {
    cx.spawn(async (cx) => {
      const known = await knownAgents().catch(() => []);
      const agent = known.find((a) => a.installed && a.key === "claude") ?? known.find((a) => a.installed);
      if (!agent) { this.note = { text: L("No agent is installed to start."), error: true }; cx.notify(); return; }
      const here = focused()?.space;
      const space = spaces().find((x) => x.id === here && !x.machine) ?? spaces().find((x) => !x.machine);
      run("tab.new", { ...(space ? { space: space.id } : {}), name: s.name, folder: `${home()}/.agents/library`, argv: agent.run, task: updateTask(s, this.changedSources(s.name)) });
      this.close();
    });
  }

  // ── Choosing and reading ───────────────────────────────────────────────────

  close() {
    if (this.overlay) closeOverlay(this.overlay);
  }

  rows() {
    return rowsOf(this.data, { view: this.view, filter: this.filter, query: this.input.value() });
  }

  chosen() {
    return this.rows().find((r) => r.key === this.pick) ?? null;
  }

  // Keeps the chosen row while it is listed, else takes the first; reads its files again.
  keepPick(cx) {
    const rows = this.rows();
    if (!rows.some((r) => r.key === this.pick)) this.pick = rows[move(rows, null, 0)]?.key ?? null;
    this.openChosen(cx);
  }

  setPick(cx, key) {
    if (this.pick === key) return;
    this.pick = key;
    this.confirm = null;
    this.openChosen(cx);
    cx.notify();
  }

  step(cx, by) {
    const rows = this.rows();
    const at = move(rows, rows.findIndex((r) => r.key === this.pick), by);
    if (at === null) return;
    this.setPick(cx, rows[at].key);
    this.scroll.scroll_to_item(at);
  }

  setView(cx, view) {
    this.view = view;
    localStorage.setItem("view", view);
    this.pick = null;
    this.confirm = null;
    this.keepPick(cx);
    this.scroll.scroll_to_item(0);
    cx.notify();
  }

  // Where the chosen row's SKILL.md is, or null when there is none to read.
  pathOf(row) {
    if (row?.kind === "skill") return row.skill.path;
    if (row?.kind === "foreign") return row.foreign.kind === "broken" ? null : row.foreign.path;
    if (row?.kind === "plugin") return row.path;
    if (row?.kind === "trash") return `~/.agents/library/.trash/${row.record.id}/${row.record.skill}`;
    return null;
  }

  openChosen(cx) {
    const path = this.pathOf(this.chosen());
    if (path === (this.shown?.path ?? null)) return;
    this.allFiles = false;
    this.shown = path ? { path, files: null, file: "SKILL.md", text: null } : null;
    if (!path) return;
    const mine = this.shown;
    this.readFile(cx, mine, "SKILL.md");
    cx.spawn(async (cx) => {
      const out = await this.engine(["files", "--path", path]).catch(() => null);
      mine.files = out?.files ?? [];
      if (this.shown === mine) cx.notify();
    });
  }

  readFile(cx, shown, name) {
    shown.file = name;
    shown.text = null;
    shown.problem = null;
    cx.spawn(async (cx) => {
      const text = await readTextFile(`${absolute(shown.path)}/${name}`).catch(() => null);
      if (this.shown !== shown || shown.file !== name) return;
      if (text === null || text.includes("\u0000")) shown.problem = L("This file could not be read.");
      else if (text.length > MAX_TEXT) shown.problem = L("Too large to show.");
      else shown.text = /\.md$/i.test(name) ? text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "") : fenced(name, text);
      cx.notify();
    });
  }

  copy(cx, text) {
    cx.write_to_clipboard(text);
    this.note = { text: L("Copied") };
    cx.notify();
  }

  // ── Menus ──────────────────────────────────────────────────────────────────

  // The actions of a row, for its menu and the details' buttons. Groups are lists.
  actionsOf(row) {
    if (!row) return [];
    const path = this.pathOf(row);
    const place = path ? [
      { id: "open", icon: "folder", label: L("Open the folder"), run: () => { exec("open", [absolute(path)]).catch(() => {}); } },
      { id: "copy", icon: "copy", label: L("Copy the path"), run: (cx) => this.copy(cx, absolute(path)) },
    ] : [];
    if (row.kind === "skill") {
      const s = row.skill;
      const url = [s.meta, ...(s.meta?.from ?? [])].map(githubUrl).find(Boolean);
      const changed = this.changedSources(s.name);
      return [
        [{ id: "toggle", icon: isOn(s) ? "close" : "check", label: isOn(s) ? L("Turn off") : L("Turn on"), run: (cx) => this.toggleSkill(cx, s) }],
        [...place, ...(url ? [{ id: "github", icon: "external-link", label: L("Open on GitHub"), run: () => { exec("open", [url]).catch(() => {}); } }] : [])],
        hasUpdate(row.update) && changed.length ? [{ id: "update", icon: "arrow-up", label: L("Update with an agent…"), run: (cx) => this.startUpdate(cx, s) }] : [],
        [{ id: "trash", icon: "trash-2", label: L("Move to trash…"), run: (cx) => this.askTrash(cx, s.name) }],
      ].filter((g) => g.length);
    }
    if (row.kind === "foreign") {
      const f = row.foreign;
      const mine = f.kind === "real" && !f.system;
      return [
        mine && !f.inLibrary ? [{ id: "adopt", icon: "plus", label: L("Move to the library"), run: (cx) => this.adopt(cx, f) }] : [],
        place,
        mine ? [{ id: "trash", icon: "trash-2", label: L("Move to trash…"), run: (cx) => this.askTrash(cx, f.name, f.target) }] : [],
      ].filter((g) => g.length);
    }
    if (row.kind === "trash") return [[{ id: "restore", icon: "archive-restore", label: L("Restore"), run: (cx) => this.restore(cx, row.record) }], place];
    return [place].filter((g) => g.length);
  }

  commonActions() {
    return [[
      { id: "scan", icon: "refresh", label: L("Read again"), run: (cx) => this.act(cx, L("Reading skills…"), async () => {}, null) },
      { id: "updates", icon: "arrow-up", label: L("Check for updates"), run: (cx) => this.checkUpdates(cx) },
      { id: "settings", icon: "settings", label: L("Settings"), run: () => this.openSettings() },
    ]];
  }

  openSettings() {
    this.close();
    run("mod.open", { name: "myazin-settings" });
  }

  openMenu(e, cx) {
    const row = this.pressed;
    this.pressed = null;
    if (!e.local_position) return;
    if (row) this.setPick(cx, row.key);
    const groups = row ? this.actionsOf(row) : this.commonActions();
    const zoom = appSettings().zoom || 1;
    const height = groups.flat().length * 24 + (groups.length - 1) * 9 + 10;
    const size = e.bounds ? { w: (e.bounds.width ?? e.bounds.size?.width ?? 0) / zoom, h: (e.bounds.height ?? e.bounds.size?.height ?? 0) / zoom } : { w: 0, h: 0 };
    const fit = (at, room, need) => (room ? Math.max(4, Math.min(at, room - need - 4)) : at);
    this.menu = { x: fit(e.local_position.x / zoom, size.w, MENU_W), y: fit(e.local_position.y / zoom, size.h, height), groups };
    cx.notify();
  }

  menuView(t) {
    const { x, y, groups } = this.menu;
    const items = groups.flatMap((g, i) => [
      ...(i ? [div().h(1).my(4).bg(t.border)] : []),
      ...g.map((a) => h_flex().id(`sk-menu-${a.id}`).h(24).px(8).gap(9).items_center().rounded(RADIUS.row).cursor_pointer().text_size(TEXT.tab)
        .hover((s) => s.bg(activeFill(t)))
        .on_click((_e, cx) => { this.menu = null; a.run(cx); cx.notify(); })
        .child(icon(a.icon, 14).text_color(t.muted)).child(div().flex_1().truncate().child(a.label))),
    ]);
    return v_flex().id("sk-menu").absolute().left(x).top(y).w(MENU_W).p(4).rounded(RADIUS.row).border_1().border_color(t.border).bg(t.popover).shadow_lg().text_color(t.foreground)
      .on_mouse_down("left", stop).on_mouse_down("right", stop)
      .on_mouse_down_out((_e, cx) => { this.menu = null; cx.notify(); })
      .children(items);
  }

  // ── Drawing ────────────────────────────────────────────────────────────────

  iconButton(t, id, name, tip, click, { spinning = false } = {}) {
    return div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(RADIUS.control).text_color(t.dim).cursor_pointer().tooltip(tip)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => click(cx))
      .child(spinning ? icon(name, 15).spin(900) : icon(name, 15));
  }

  button(t, id, name, label, click, { strong = false } = {}) {
    return h_flex().id(id).flex_none().h(22).px(8).gap(5).items_center().rounded(RADIUS.control).cursor_pointer().text_size(TEXT.caption)
      .border(fieldLine()).border_color(strong ? fieldBorder(t, true) : t.dim).text_color(strong ? t.foreground : t.muted)
      .when(strong, (el) => el.bg(activeFill(t)))
      .hover((s) => s.bg(strong ? activeFill(t) : t.hover).text_color(t.foreground))
      .on_click((_e, cx) => click(cx))
      .when(Boolean(name), (el) => el.child(icon(name, 12)))
      .child(div().child(label));
  }

  header(t) {
    const plan = this.data?.plan ?? [];
    const taken = plan.filter((p) => p.do === "conflict").length;
    const wrong = plan.length - taken;
    const state = this.busy ? [this.busy, t.dim]
      : this.note ? [this.note.text, this.note.error ? t.ansi1 : t.ansi2]
      : !this.data ? [L("Reading skills…"), t.dim]
      : wrong ? [L("{0} links to fix", wrong), t.ansi3]
      : taken ? [L("{0} places taken", taken), t.ansi3]
      : [L("Everything is in place"), t.dim];
    const checked = this.data?.updates?.at;
    return h_flex().h(46).flex_none().px(16).gap(10).items_center().border_b(fieldLine()).border_color(t.border)
      .child(div().flex_none().text_size(TEXT.body).font_semibold().child(L("Skills")))
      .child(div().id("sk-state").flex_1().min_w(0).truncate().text_size(TEXT.small).text_color(state[1]).tooltip(state[0]).child(state[0]))
      .when(wrong > 0, (el) => el.child(this.button(t, "sk-sync", "check", L("Sync"), (cx) => this.sync(cx), { strong: true }).tooltip(L("Make the links match skills.json"))))
      .child(this.button(t, "sk-updates", "arrow-up", L("Check for updates"), (cx) => this.checkUpdates(cx)).when(Boolean(checked), (el) => el.tooltip(L("Checked {0}", ago(checked)))))
      .child(this.iconButton(t, "sk-refresh", "refresh", L("Read again"), (cx) => this.act(cx, L("Reading skills…"), async () => {}, null), { spinning: Boolean(this.busy) }))
      .child(this.iconButton(t, "sk-settings", "settings", L("Settings"), () => this.openSettings()));
  }

  chip(t, id, on, label, count, click) {
    return h_flex().id(id).h(22).px(8).gap(4).flex_none().items_center().rounded(RADIUS.control).cursor_pointer().text_size(TEXT.caption)
      .text_color(on ? t.foreground : t.muted)
      .when(on, (el) => el.bg(activeFill(t)))
      .hover((s) => s.bg(on ? activeFill(t) : t.hover).text_color(t.foreground))
      .on_click((_e, cx) => click(cx))
      .child(div().child(label))
      .when(count !== null, (el) => el.child(div().text_color(t.dim).child(`· ${count}`)));
  }

  toolbar(t) {
    const counts = countsOf(this.data);
    return v_flex().flex_none().px(16).pt(10).pb(8).gap(8)
      .child(h_flex().h(30).px(10).gap(8).items_center().rounded(RADIUS.row).border(fieldLine()).border_color(fieldBorder(t, true))
        .child(icon("search", 14).text_color(t.dim))
        .child(Input.new(this.input).flex_1().h_full().text_size(TEXT.tab).text_color(t.foreground)))
      .child(h_flex().gap(2).items_center()
        .children(VIEWS.map((v) => this.chip(t, `sk-view-${v}`, this.view === v, L(VIEW_NAMES[v]), counts[v] ?? null, (cx) => this.setView(cx, v))))
        .child(div().flex_1())
        .when(this.view === "library", (el) => el.children(FILTERS.map((f) => this.chip(t, `sk-filter-${f}`, this.filter === f, L(FILTER_NAMES[f]), null, (cx) => { this.filter = f; this.keepPick(cx); cx.notify(); })))));
  }

  // One agent's place in a skill's row: a check, a pale check (seen through the shared
  // folder), a ring, or a warning. A click turns it.
  cell(t, s, target) {
    const x = s.targets[target.id];
    const cell = cellOf(x, target.installed);
    const name = L(targetOf(target.id).name);
    const word = cell === "via" ? L("sees it through {0}", L(targetOf(x.via).name)) : L(CELL_WORDS[cell]);
    const mark = cell === "on" ? icon("check", 14).text_color(t.ansi2)
      : cell === "via" ? icon("check", 14).text_color(t.dim).opacity(0.6)
      : cell === "none" ? div().w(8).h(1).bg(t.border)
      : isTrouble(cell) ? icon("triangle-alert", 13).text_color(t.ansi3)
      : div().size(7).rounded_full().border_1().border_color(t.dim);
    const can = !["none", "real", "link", "broken"].includes(cell);
    return div().id(`sk-cell-${s.name}-${target.id}`).w(CELL_W).h(22).flex_none().flex().items_center().justify_center().rounded(RADIUS.control)
      .tooltip(`${name}: ${word}`)
      .when(can, (el) => el.cursor_pointer().hover((st) => st.bg(t.hover)).on_click((_e, cx) => { cx.stop_propagation(); this.setTarget(cx, s.name, target.id, cell === "missing" ? true : !(x.want || x.state === "on")); }))
      .child(mark);
  }

  headTitle(title) {
    if (title.startsWith("target:")) return L(targetOf(title.slice(7)).name);
    return title === "On" ? L("On") : title === "Off" ? L("Off") : title;
  }

  row(t, r, i) {
    if (r.kind === "head") {
      return h_flex().h(30).mt(i ? 4 : 0).px(10).flex_none().gap(5).items_center().text_size(TEXT.small).text_color(t.muted)
        .child(div().flex_1().min_w(0).truncate().font_medium().child(`${this.headTitle(r.title)} · ${r.count}`))
        .when(this.view === "library", (el) => el.child(h_flex().flex_none().children(this.data.targets.map((x) => div().id(`sk-head-${i}-${x.id}`).w(CELL_W).flex_none().flex().justify_center().tooltip(`${L(targetOf(x.id).name)} · ${x.path}`).child(targetIcon(x.id, 13, t.muted))))));
    }
    const on = r.key === this.pick;
    const side = r.kind === "double" ? L("{0} places", r.places.length) : r.kind === "trash" ? ago(r.record.at) : r.kind === "foreign" && r.foreign.system ? L("Part of the agent") : null;
    return h_flex().id(`sk-row-${r.key}`).h(ROW_H).flex_none().pl(this.view === "doubles" || this.view === "trash" ? 10 : 24).pr(10).gap(9).items_center().rounded(RADIUS.row).cursor_pointer()
      .when(on, (el) => el.bg(activeFill(t)))
      .hover((s) => s.bg(on ? activeFill(t) : t.hover))
      .on_mouse_down("right", () => { this.pressed = r; })
      .on_click((_e, cx) => this.setPick(cx, r.key))
      .child(div().flex_none().max_w(200).truncate().text_size(TEXT.tab).text_color(r.kind === "skill" && !r.on ? t.muted : t.foreground).child(r.name))
      .when(hasUpdate(r.update), (el) => el.child(div().flex_none().text_size(TEXT.caption).text_color(fieldBorder(t, true)).child(L("update"))))
      .when(r.kind === "foreign" && r.foreign.inLibrary, (el) => el.child(div().flex_none().text_size(TEXT.caption).text_color(t.ansi3).child(L("the library has it too"))))
      .child(div().flex_1().min_w(0).truncate().text_size(TEXT.caption).text_color(t.dim).child(r.description))
      .when(Boolean(side), (el) => el.child(div().flex_none().text_size(TEXT.caption).text_color(t.dim).child(side)))
      .when(r.kind === "skill", (el) => el.child(h_flex().flex_none().children(this.data.targets.map((x) => this.cell(t, r.skill, x)))));
  }

  empty(t, title, detail, busy = false) {
    const ram = div().id("sk-ram").text_size(TEXT.body).text_color(t.dim).font_family(appSettings().font_family ?? "JetBrains Mono");
    return v_flex().id("sk-empty").flex_1().min_h(0).items_center().justify_center().gap(10).p(16)
      .child(busy ? ram.frames(["@<_<@", "@^_^@", "@>_>@", "@^_^@"], 350) : ram.child("@o_o@"))
      .child(v_flex().items_center().gap(2)
        .child(div().text_size(TEXT.body).font_medium().text_color(t.muted).child(title))
        .when(Boolean(detail), (el) => el.child(div().text_size(TEXT.small).text_color(t.dim).child(detail))));
  }

  list(t, rows) {
    if (!this.data) return this.note?.error ? this.empty(t, L("Nothing here"), this.note.text) : this.empty(t, L("Reading skills…"), null, true);
    if (!rows.length) return this.input.value().trim() ? this.empty(t, L("Nothing matches"), L("Try another word")) : this.empty(t, L("Nothing here"), null);
    return v_flex().id("sk-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).px(8).pt(6).pb(8).children(rows.map((r, i) => this.row(t, r, i)));
  }

  section(t, title) {
    return div().pt(6).text_size(TEXT.small).font_medium().text_color(t.muted).child(title);
  }

  // Each agent's line in the details, with a switch.
  targetLine(t, s, target) {
    const x = s.targets[target.id];
    const cell = cellOf(x, target.installed);
    const lit = cell === "on" || cell === "extra";
    const can = !["none", "real", "link", "broken"].includes(cell);
    const word = cell === "via" ? L("sees it through {0}", L(targetOf(x.via).name)) : L(CELL_WORDS[cell]);
    return h_flex().h(26).gap(9).items_center().text_size(TEXT.small)
      .child(targetIcon(target.id, 14, t.muted))
      .child(div().w(86).flex_none().text_color(t.foreground).child(L(targetOf(target.id).name)))
      .child(div().flex_1().min_w(0).truncate().text_size(TEXT.caption).text_color(isTrouble(cell) ? t.ansi3 : t.dim).child(`${word} · ${target.path}`))
      .child(div().id(`sk-switch-${target.id}`).w(28).h(16).p(2).flex_none().flex().rounded_full().bg(lit ? fieldBorder(t, true) : t.border)
        .when(lit, (el) => el.justify_end())
        .when(!can, (el) => el.opacity(0.4))
        .when(can, (el) => el.cursor_pointer().tooltip(lit ? L("Turn off") : L("Turn on")).on_click((_e, cx) => this.setTarget(cx, s.name, target.id, !lit)))
        .child(div().size(12).rounded_full().flex_none().bg(lit ? t.popover : t.muted)));
  }

  sourceLines(t, row) {
    const m = row.skill.meta;
    if (!m) return [div().text_size(TEXT.small).text_color(t.dim).child(L("no meta.json"))];
    const kind = m.type === "own" ? L("own") : m.type === "derived" ? L("built from {0} sources", m.from.length) : m.type === "unknown" || !m.type ? L("unknown") : m.type;
    const marks = [kind, m.version ? `v${String(m.version).replace(/^v/, "")}` : null, m.modified ? L("edited here") : null, m.status === "development" ? L("in development") : null].filter(Boolean);
    const checked = this.data.updates?.sources ?? [];
    const lines = (m.type === "derived" ? m.from : [m]).filter((s) => s.url);
    return [
      div().text_size(TEXT.small).text_color(t.foreground).child(marks.join(" · ")),
      ...lines.map((s, i) => {
        const at = checked.find((u) => u.skill === row.name && u.url === s.url && u.ref === s.ref && (s.path || "").includes(u.path));
        const url = at && hasUpdate(at.state) ? compareUrl(s) : githubUrl(s);
        return h_flex().id(`sk-source-${i}`).gap(6).items_center().text_size(TEXT.caption).text_color(t.dim)
          .when(Boolean(url), (el) => el.cursor_pointer().hover((st) => st.text_color(t.foreground)).tooltip(at && hasUpdate(at.state) ? L("Compare on GitHub") : L("Open on GitHub")).on_click(() => { exec("open", [url]).catch(() => {}); }))
          .child(div().min_w(0).truncate().child(`${s.url.replace(/^https?:\/\/(www\.)?(github\.com\/)?/, "")}${s.path ? ` · ${s.path}` : ""}`))
          .when(Boolean(at), (el) => el.child(div().flex_none().text_color(hasUpdate(at.state) ? fieldBorder(t, true) : t.dim).child(L(UPDATE_WORDS[at.state]))));
      }),
    ];
  }

  filesView(t) {
    const s = this.shown;
    if (!s) return [];
    const files = s.files ?? [];
    const list = this.allFiles ? files : files.slice(0, FILES_SHOWN);
    const rest = files.length - FILES_SHOWN;
    return [
      ...(files.length > 1 ? [this.section(t, `${L("Files")} · ${files.length}`), h_flex().flex_wrap().gap(4)
        .children(list.map((f) => div().id(`sk-file-${f.name}`).h(20).px(6).flex().items_center().rounded(RADIUS.small).cursor_pointer().text_size(TEXT.caption)
          .text_color(f.name === s.file ? t.foreground : t.muted)
          .bg(f.name === s.file ? activeFill(t) : t.hover)
          .hover((st) => st.text_color(t.foreground))
          .on_click((_e, cx) => { this.readFile(cx, s, f.name); cx.notify(); })
          .child(f.name)))
        .when(rest > 0, (el) => el.child(div().id("sk-files-more").h(20).px(6).flex().items_center().cursor_pointer().text_size(TEXT.caption).text_color(t.dim).hover((st) => st.text_color(t.foreground))
          .on_click((_e, cx) => { this.allFiles = !this.allFiles; cx.notify(); })
          .child(this.allFiles ? L("Show less") : L("{0} more", rest))))] : []),
      div().mt(6).pt(10).border_t(fieldLine()).border_color(t.border)
        .child(s.problem ? div().text_size(TEXT.small).text_color(t.dim).child(s.problem)
          : s.text === null ? div().text_size(TEXT.small).text_color(t.dim).child(L("Reading…"))
          : TextView.markdown(`sk-text-${s.path}-${s.file}`, s.text).text_size(TEXT.small).w_full().min_w(0).scrollable(false).selectable(true).raw_html(false)),
    ];
  }

  confirmView(t) {
    return v_flex().flex_none().gap(8).p(10).rounded(RADIUS.row).border(fieldLine()).border_color(t.ansi1)
      .child(div().text_size(TEXT.small).font_medium().text_color(t.foreground).child(this.confirm.title))
      .child(div().text_size(TEXT.caption).text_color(t.muted).child(this.confirm.detail))
      .child(h_flex().gap(6)
        .child(this.button(t, "sk-confirm-yes", "trash-2", L("Move to trash"), (cx) => this.confirm?.run(cx), { strong: true }))
        .child(this.button(t, "sk-confirm-no", null, L("Cancel"), (cx) => { this.confirm = null; cx.notify(); })));
  }

  details(t, row) {
    const box = v_flex().id(`sk-details-${row?.key ?? ""}`).flex_1().min_w(0).h_full().overflow_y_scrollbar().px(16).py(12).gap(6);
    if (!row) return v_flex().flex_1().min_w(0).h_full().child(this.empty(t, L("Pick a skill"), null));
    const buttons = this.actionsOf(row).flat().map((a) => this.button(t, `sk-act-${a.id}`, a.icon, a.label, (cx) => { a.run(cx); cx.notify(); }, { strong: ["toggle", "adopt", "restore", "update"].includes(a.id) }));
    const say = (text) => div().text_size(TEXT.small).text_color(t.dim).child(text);
    const about = row.kind === "skill" ? row.skill.description : row.kind === "trash" ? "" : row.description;
    return box
      .child(div().text_size(TEXT.body).font_semibold().text_color(t.foreground).child(row.name))
      .child(div().text_size(TEXT.caption).text_color(t.dim).child(this.pathOf(row) ?? row.foreign?.path ?? ""))
      .when(buttons.length > 0, (el) => el.child(h_flex().py(4).gap(6).flex_wrap().children(buttons)))
      .when(Boolean(this.confirm), (el) => el.child(this.confirmView(t)))
      .when(row.kind === "skill", (el) => el
        .child(this.section(t, L("Linked"))).children(this.data.targets.map((x) => this.targetLine(t, row.skill, x)))
        .child(this.section(t, L("Source"))).children(this.sourceLines(t, row)))
      .when(row.kind === "foreign", (el) => el.child(say(row.foreign.system ? `${L("Part of the agent")}. ${L("This place is read only here.")}` : L(FOREIGN_WORDS[row.foreign.kind]))))
      .when(row.kind === "plugin", (el) => el.child(say(`${row.plugin.id} ${row.plugin.version}`)).children(row.plugin.installs.map((x) => say(`${x.scope} · ${x.project ?? L("every project")}`))))
      .when(row.kind === "double", (el) => el.child(say(L("An agent may load any of these."))).children(row.places.map((p) => div().text_size(TEXT.small).text_color(t.foreground).child(p))))
      .when(row.kind === "trash", (el) => el.child(say(`${row.record.from} · ${ago(row.record.at)}`)))
      .when(Boolean(about), (el) => el.child(this.section(t, L("Description"))).child(div().text_size(TEXT.small).text_color(t.muted).whitespace_normal().child(about)))
      .children(this.filesView(t));
  }

  footer(t) {
    const hint = (keys, label) => h_flex().gap(5).items_center().child(div().px(5).h(18).flex().items_center().rounded(RADIUS.small).border(fieldLine()).border_color(t.border).text_color(t.muted).child(keys)).child(div().child(label));
    return h_flex().h(32).flex_none().px(16).gap(14).items_center().border_t(fieldLine()).border_color(t.border).text_size(TEXT.caption).text_color(t.dim)
      .child(hint("↑↓", L("pick"))).child(hint("⌘↵", L("on or off"))).child(hint("⇥", L("section"))).child(hint("esc", L("close")));
  }

  onKey(e, cx) {
    const k = { "ctrl-n": "down", "ctrl-p": "up" }[e.keystroke] ?? e.keystroke;
    const turn = (by) => this.setView(cx, VIEWS[(VIEWS.indexOf(this.view) + by + VIEWS.length) % VIEWS.length]);
    if (k === "escape" && this.menu) this.menu = null;
    else if (k === "escape" && this.confirm) this.confirm = null;
    else if (k === "escape") this.close();
    else if (k === "down") this.step(cx, 1);
    else if (k === "up") this.step(cx, -1);
    else if (k === "pagedown") this.step(cx, 10);
    else if (k === "pageup") this.step(cx, -10);
    else if (k === "tab") turn(1);
    else if (k === "shift-tab") turn(-1);
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  render() {
    const t = theme();
    const rows = this.rows();
    return v_flex().id("myazin-skills").relative().size_full().bg(t.popover).text_color(t.foreground).text_size(TEXT.body)
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.onKey(e, cx))
      .on_mouse_down("right", (e, cx) => this.openMenu(e, cx))
      .child(this.header(t))
      .child(this.toolbar(t))
      .child(h_flex().flex_1().min_h(0).items_start().border_t(fieldLine()).border_color(t.border)
        .child(v_flex().w("56%").h_full().flex_none().min_h(0).border_r(fieldLine()).border_color(t.border).child(this.list(t, rows)))
        .child(this.details(t, rows.find((r) => r.key === this.pick) ?? null)))
      .child(this.footer(t))
      .when(Boolean(this.menu), (el) => el.child(this.menuView(t)));
  }
}
