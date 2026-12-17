// Myazin's Sessions: the Claude Code, Codex and pi sessions on this computer and the connected
// machines, newest first, to resume one (cmd-shift-\, "mod.open:myazin-sessions").
// index.mjs finds them (which run now, how many prompts, the days they were worked on),
// model.js filters and groups them. Beside the list a month calendar shades each day by its
// sessions and narrows the list to a day or a span (shift-click); under it the chosen
// session's details. Favorites (cmd-d) and names given here (cmd-r) live in
// data/myazin-sessions/marks.json, never in the agents' files.
// Enter on a running one goes to its terminal; on another, it opens a tab in the space that
// holds the session's folder on its machine (else the shown one), with the agent resuming it:
// `claude --resume`, `codex resume`, `pi --session`, after the launch command from
// settings.launch. Cmd-enter opens it without leaving where you are, shift-enter resumes a
// second copy of a running one.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import * as fs from "fs/promises";
import { appHome, checking, closeOverlay, exec, focused, home, machines, notify, props, readTextFile, run, spaces, terminals, theme } from "herdr";
import { activeFill, fieldBorder, fieldLine } from "./field.js";
import { footerKey } from "./keys.js";
import { loadSettings } from "./settings.js";
import { displayNames } from "./privacy.js";
import {
  AGENTS, AGENT_FILTERS, MONTHS, SCOPES, WEEKDAYS,
  ago, dayCounts, projectsOf, emptyMarks, firstPick, keyOf, levelOf, monthGrid, move, projectOf, resumeArgv, rowsOf,
  search, spaceFor, span, spanLabel, starred, terminalOf, tildePath, titleOf, todayKey, when,
} from "./model.js";

const MOD = "myazin-sessions";
const INDEX = `${appHome()}/mods/${MOD}/index.mjs`;
const DATA = `${appHome()}/data/${MOD}`;
const MARKS = `${DATA}/marks.json`;
// `key` is bound in keys.json by Myazin's Settings when it changes; the popup never reads it.
const DEFAULT_SETTINGS = {
  key: "cmd-shift-\\",
  limit: 0,
  machines: true,
  launch: {
    claude: ["claude", "--dangerously-skip-permissions"],
    codex: ["codex"],
    pi: ["pi"],
  },
};

const ROW_H = 32;
const HEAD_H = 26;
const SHOWN = 10;
const LIST_H = SHOWN * ROW_H;
const CELL = 26;
const DETAILS_H = 104;
const BODY_H = 6 + LIST_H + DETAILS_H + 2;
const heightOf = (r) => (r.kind === "head" ? HEAD_H : ROW_H);
// Claude's orange; pi draws in the text color, Codex as its own picture.
const TINT = { claude: "#d97757" };
const agentIcon = (agent, size, color) => (AGENTS[agent].image ? image(AGENTS[agent].icon).size(size).flex_none() : svg(AGENTS[agent].icon).size(size).flex_none().text_color(color));
const icon = (name, size) => svg(`mods/${MOD}/icons/${name}.svg`).size(size).flex_none();
const chrome = (name, size) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();
const STATUS_WORDS = { working: "working", blocked: "waiting for you", done: "done", idle: "idle" };

// The popup's own fill, as Myazin's Palette: the theme's canvas, nearly opaque.
const hue = (color) => (/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color ?? "") ? color.slice(0, 7) : null);
const glass = (t) => {
  const base = hue(t.canvas) ?? hue(t.background);
  return base ? `${base}fa` : t.popover;
};
// The calendar's shades: the accent at four strengths.
const SHADES = ["", "33", "59", "8c", "c7"];
const shade = (t, level) => (level ? `${hue(fieldBorder(t, true))}${SHADES[level]}` : "#00000000");

// Cmd-D, Cmd-R and Cmd-K are Herdr's own elsewhere (Cmd-D splits the pane): bound here for the
// popup's context, they reach it first.
const CONTEXT = "MyazinSessions";
const ACTIONS = { star: "myazin_sessions_star", rename: "myazin_sessions_rename", calendar: "myazin_sessions_calendar" };
let keysBound = false;
function bindKeys(cx) {
  if (keysBound) return;
  keysBound = true;
  try {
    cx.bind_keys([
      { keystroke: "cmd-d", action: ACTIONS.star, context: CONTEXT },
      { keystroke: "cmd-r", action: ACTIONS.rename, context: CONTEXT },
      { keystroke: "cmd-k", action: ACTIONS.calendar, context: CONTEXT },
    ]);
  } catch (e) {
    console.warn(`${MOD}: keys not bound: ${e?.message ?? e}`);
  }
}

export default class MyazinSessions extends View {
  init(_props, cx) {
    bindKeys(cx);
    this.settings = DEFAULT_SETTINGS;
    this.byMachine = new Map(); // "" (here) or a machine's name → its sessions.
    this.scans = new Map(); // The same keys → { label, took, count, error }.
    this.sessions = null; // null until this computer's list arrives.
    this.loading = false;
    this.problem = null;
    this.marks = emptyMarks();
    this.scope = "all";
    this.agent = "all";
    this.machine = "all";
    this.days = null; // [from, to] day keys, or null for every day.
    this.anchor = null; // Where a shift-click span starts.
    const now = new Date();
    this.month = { y: now.getFullYear(), m: now.getMonth() };
    this.calendar = localStorage.getItem("calendar") !== "off";
    this.renaming = null; // The key of the session being renamed.
    this.at = null;
    this.scroll = 0;
    this.home = home();
    // "Project": the focused terminal's space folder (and machine), else its own folder.
    const f = focused();
    const space = spaces().find((s) => s.id === f?.space) ?? spaces().find((s) => s.active);
    const folder = space?.folder || f?.cwd || null;
    this.here = folder ? { folder, machine: space?.machine ?? null } : null;
    this.current = this.here; // The shown space's project, first in the project menu.
    this.projectMenu = false;
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Search by name, project, last prompt" });
    this.input.on("change", (_e, cx) => {
      this.at = null;
      this.scroll = 0;
      cx.notify();
    });
    // Submit events carry the keys flat: `shift`, and `secondary` for Cmd.
    this.input.on("submit", (e, cx) => this.open(cx, { background: Boolean(e?.secondary), again: Boolean(e?.shift) }));
    this.input.focus();
    this.nameInput = InputState.new({ placeholder: "Name; empty gives the session's own back" });
    this.nameInput.on("submit", (_e, cx) => this.saveName(cx));
    if (checking()) return;
    cx.spawn(async (cx) => {
      const { settings, problems } = await loadSettings(MOD, DEFAULT_SETTINGS);
      for (const p of problems) console.warn(`${MOD} mod.json settings: ${p}`);
      this.settings = settings;
      this.marks = await this.readMarks();
      await this.load(cx);
    });
  }

  // ── Reading ────────────────────────────────────────────────────────────────

  // This computer first, then each connected machine, one after another; each list shows as
  // it arrives.
  async load(cx) {
    if (this.loading) return;
    this.loading = true;
    this.problem = null;
    cx.notify();
    const limit = ["--limit", String(this.settings.limit)];
    const here = await this.scan("", () => exec("node", [INDEX, "--cache", DATA, ...limit], { timeout: 120000 }), cx);
    if (this.settings.machines) {
      let source = null;
      for (const m of machines()) {
        if (!m.name || m.layout !== "ready") continue;
        source ??= (await readTextFile(INDEX))?.replace(/^#!.*\n/, "") ?? null;
        if (!source) break;
        const tz = here?.tz ? ["--tz", here.tz] : [];
        await this.scan(m.name, () => exec("node", ["--input-type=module", "-e", source, "--", "--run", "--cache", "auto", ...tz, ...limit], { on: m.name, timeout: 600000 }), cx);
      }
    }
    this.loading = false;
    cx.notify();
  }

  // One machine's run of index.mjs: its sessions replace that machine's old ones.
  async scan(machine, start, cx) {
    const label = (out) => machine || (out?.platform === "darwin" ? "Mac" : out?.host || "Here");
    try {
      const r = await start();
      let out = null;
      try { out = JSON.parse(r.stdout); } catch { /* below */ }
      if (!out) throw new Error((r.stderr || `index.mjs exited with ${r.code}`).trim().split("\n").slice(-2).join(" "));
      const list = (out.sessions ?? []).map((s) => (machine ? { ...s, machine } : s));
      this.byMachine.set(machine, list);
      this.scans.set(machine, { label: label(out), took: out.took, count: out.total ?? list.length });
      this.merge();
      cx.notify();
      return out;
    } catch (error) {
      const message = String(error?.message ?? error);
      const why = /not found|ENOENT|No such file/i.test(message) && machine ? "Node.js isn't installed there." : message;
      this.scans.set(machine, { label: label(null), error: why });
      if (!machine) this.problem = `Couldn't read the sessions: ${why}`;
      this.merge();
      cx.notify();
      return null;
    }
  }

  merge() {
    this.sessions = [...this.byMachine.values()].flat().sort((a, b) => b.updated - a.updated);
    this.total = [...this.scans.values()].reduce((n, s) => n + (s.count ?? 0), 0);
  }

  async readMarks() {
    try {
      const saved = JSON.parse((await readTextFile(MARKS)) ?? "{}");
      return { favorites: saved.favorites ?? {}, names: saved.names ?? {} };
    } catch {
      return emptyMarks();
    }
  }

  async writeMarks() {
    try {
      await fs.mkdir(DATA, { recursive: true });
      await fs.writeFile(MARKS, JSON.stringify(this.marks, null, 2));
    } catch (error) {
      notify({ title: "Couldn't save", body: String(error?.message ?? error), level: "error", timeout: 6000 });
    }
  }

  // ── What's shown ───────────────────────────────────────────────────────────

  filters(withDays = true) {
    return { scope: this.scope, agent: this.agent, machine: this.machine, here: this.here, marks: this.marks, days: withDays ? this.days : null };
  }

  rows() {
    if (!this.sessions) return [];
    return rowsOf(search(this.sessions, this.input.value(), this.filters()), Date.now(), this.marks);
  }

  chosen() {
    return this.rowsNow?.[this.at]?.session ?? null;
  }

  label(machine) {
    return this.scans.get(machine ?? "")?.label ?? (machine || "Here");
  }

  manyMachines() {
    return this.scans.size > 1;
  }

  // ── Acting ─────────────────────────────────────────────────────────────────

  close() {
    closeOverlay(props().overlay);
  }

  // Enter: a running session's terminal, or a new tab resuming it. background: the tab opens
  // without taking you there. again: resumes even a running one, as a second copy.
  async open(cx, { background = false, again = false } = {}) {
    if (this.renaming) return;
    const s = this.chosen();
    if (!s) return;
    const machine = s.machine ?? null;
    const terminal = terminalOf(terminals(), s.live, machine);
    if (terminal && !again) {
      this.close();
      return run("agent.focus", { terminal: terminal.address });
    }
    if (s.live && !again) {
      notify({ title: "Running outside Herdr", body: "This session is open in another terminal. Shift-Enter resumes a second copy here.", level: "warning", timeout: 6000 });
      return;
    }
    const argv = resumeArgv(s, this.settings.launch);
    if (!argv) return;
    const there = await exec("test", ["-d", s.cwd], { timeout: 15000, ...(machine ? { on: machine } : {}) }).catch(() => ({ code: 1 }));
    if (there.code !== 0) {
      notify({ title: "Folder is gone", body: `${tildePath(s.cwd, machine ? null : this.home)} doesn't exist${machine ? ` on ${machine}` : ""}, so the session can't resume there.`, level: "error", timeout: 6000 });
      return;
    }
    this.close();
    const all = spaces();
    const space = spaceFor(all, s.cwd, machine) ?? (machine ? all.find((sp) => sp.machine === machine) : all.find((sp) => sp.active && !sp.machine));
    if (!space && machine) return run("space.new", { machine, folder: s.cwd, argv, focus: !background });
    // tab.new shows the tab in its space, not the space itself.
    if (space && !space.active && !background) run("space.select", { id: space.id });
    run("tab.new", { ...(space ? { space: space.id } : {}), folder: s.cwd, argv, focus: !background });
    if (background) notify({ title: "Resumed in the background", body: titleOf(s, this.marks), timeout: 3000 });
  }

  toggleStar(cx) {
    const s = this.chosen();
    if (!s) return;
    const key = keyOf(s);
    if (this.marks.favorites[key]) delete this.marks.favorites[key];
    else this.marks.favorites[key] = true;
    cx.notify();
    this.writeMarks();
  }

  rename(cx) {
    const s = this.chosen();
    if (!s) return;
    this.renaming = keyOf(s);
    this.nameInput.set_value(titleOf(s, this.marks));
    this.nameInput.focus();
    cx.notify();
  }

  saveName(cx) {
    const key = this.renaming;
    const s = this.sessions?.find((x) => keyOf(x) === key);
    const name = this.nameInput.value().replace(/\s+/g, " ").trim();
    if (s) {
      if (!name || name === s.title) delete this.marks.names[key];
      else this.marks.names[key] = name;
      this.writeMarks();
    }
    this.stopRenaming(cx);
  }

  stopRenaming(cx) {
    this.renaming = null;
    this.input.focus();
    cx.notify();
  }

  toggleCalendar(cx) {
    this.calendar = !this.calendar;
    localStorage.setItem("calendar", this.calendar ? "on" : "off");
    cx.notify();
  }

  // A click picks a day (again: every day), a shift-click the span from the last one picked.
  pickDay(key, shift, cx) {
    if (shift && this.anchor) this.days = span(this.anchor, key);
    else if (this.days && this.days[0] === key && this.days[1] === key) { this.days = null; this.anchor = null; }
    else { this.days = [key, key]; this.anchor = key; }
    this.at = null;
    this.scroll = 0;
    cx.notify();
  }

  stepMonth(by, cx) {
    const d = new Date(this.month.y, this.month.m + by, 1);
    this.month = { y: d.getFullYear(), m: d.getMonth() };
    cx.notify();
  }

  setFilter(name, value, cx) {
    this[name] = value;
    this.at = null;
    this.scroll = 0;
    cx.notify();
  }

  step(by, cx) {
    const scopes = SCOPES.filter((s) => s !== "here" || this.here);
    const i = scopes.indexOf(this.scope);
    this.setFilter("scope", scopes[(i + by + scopes.length) % scopes.length], cx);
  }

  // ── Drawing ────────────────────────────────────────────────────────────────

  list(t, rows) {
    // As Myazin's Palette: each row at a fixed y, only the visible ones drawn, scrolled only as
    // far as keeps the chosen row (and the heading above it) in view.
    const tops = [];
    let y = 0;
    for (const r of rows) { tops.push(y); y += heightOf(r); }
    this.maxScroll = Math.max(0, y - LIST_H);
    if (rows[this.at]) {
      const from = this.at > 0 && rows[this.at - 1].kind === "head" ? tops[this.at - 1] : tops[this.at];
      if (from < this.scroll) this.scroll = from;
      if (tops[this.at] + ROW_H > this.scroll + LIST_H) this.scroll = tops[this.at] + ROW_H - LIST_H;
    }
    this.scroll = Math.max(0, Math.min(this.scroll, this.maxScroll));
    const h = (i) => heightOf(rows[i]);
    const place = (el, i) => el.absolute().left(0).right(0).top(tops[i] - this.scroll).bottom(LIST_H - (tops[i] + h(i) - this.scroll));
    const visible = (i) => tops[i] + h(i) > this.scroll && tops[i] < this.scroll + LIST_H;
    const now = Date.now();
    const items = rows.map((r, i) => (visible(i) ? place(this.row(t, r, i, i === this.at, now), i) : null)).filter(Boolean);
    return div().id("ms-rows").relative().h(LIST_H).flex_none().overflow_hidden()
      .on_scroll_wheel((e, cx) => {
        this.scroll = Math.max(0, Math.min(this.scroll - e.delta.y, this.maxScroll));
        while (this.at < rows.length - 1 && tops[this.at] < this.scroll) this.at++;
        while (this.at > 0 && tops[this.at] + ROW_H > this.scroll + LIST_H) this.at--;
        if (rows[this.at]?.kind === "head") this.at = move(rows, this.at, 1);
        cx.notify();
      })
      .children(items);
  }

  // The dot before a running session: its agent's status in Herdr, hollow when it runs in a
  // terminal Herdr doesn't show.
  dot(t, s) {
    const base = div().flex_none().size(7).rounded_full();
    if (!s.live) return base;
    const terminal = terminalOf(terminals(), s.live, s.machine ?? null);
    if (!terminal) return base.border_1().border_color(t.muted);
    const color = { working: t.working, blocked: t.blocked, done: t.done }[terminal.status] ?? t.dim;
    return base.bg(color ?? t.dim);
  }

  row(t, r, i, on, now) {
    if (r.kind === "head") {
      return h_flex().px(14).pb(4).items_end().text_size(12).font_semibold().text_color(t.dim).child(`${r.title} · ${r.count}`);
    }
    const s = r.session;
    const star = starred(s, this.marks);
    return h_flex().id(`ms-${i}`).mx(4).px(10).gap(9).items_center().rounded(7).cursor_pointer()
      .text_size(12.8).text_color(t.foreground)
      .when(on, (el) => el.bg(activeFill(t)))
      .hover((st) => st.bg(activeFill(t)))
      .on_click((e, cx) => {
        if (this.at === i || e.click_count > 1) return this.open(cx, { background: e.modifiers?.platform, again: e.modifiers?.shift });
        this.at = i;
        cx.notify();
      })
      .child(this.dot(t, s))
      .child(agentIcon(s.agent, 15, TINT[s.agent] ?? t.foreground))
      .child(div().flex_1().min_w(0).truncate().child(this.names.tab(titleOf(s, this.marks))))
      .child(div().id(`ms-proj-${i}`).flex_none().max_w(150).truncate().text_size(11).text_color(t.dim)
        .hover((st) => st.text_color(t.foreground)).tooltip("Only this project")
        .on_click((_e, cx) => { this.pickProject({ folder: s.cwd, machine: s.machine ?? null }, cx); cx.stop_propagation(); })
        .child(this.names.name(projectOf(s.cwd))))
      .when(this.manyMachines(), (el) => el.child(div().flex_none().w(44).truncate().text_size(11).text_color(t.dim).child(this.label(s.machine))))
      .child(div().flex_none().w(28).text_size(11).text_color(t.dim).child(ago(s.updated, now)))
      .child(div().id(`ms-star-${i}`).flex_none().size(16).flex().items_center().justify_center()
        .on_click((_e, cx) => { this.at = i; this.toggleStar(cx); cx.stop_propagation(); })
        .child(star ? icon("star-fill", 12).text_color(t.ansi3 ?? t.foreground) : div()));
  }

  chip(t, id, on, click, children) {
    return h_flex().id(id).gap(5).px(8).py(3).items_center().rounded(6).cursor_pointer()
      .bg(on ? activeFill(t) : "#00000000")
      .hover((st) => st.bg(on ? activeFill(t) : t.hover))
      .on_click((_e, cx) => click(cx))
      .children(children);
  }

  chips(t) {
    const word = (text, on) => div().text_size(11).text_color(on ? t.foreground : t.muted).child(text);
    const gap = () => div().w(10);
    const scopes = SCOPES.filter((s) => s !== "here" || this.here).map((s) => {
      const on = this.scope === s;
      const what = s === "all" ? [word("All", on)]
        : s === "here" ? [word(`Project · ${this.names.name(projectOf(this.here.folder))}`, on), chrome("chevron-down", 11).text_color(on ? t.foreground : t.dim)]
        : s === "open" ? [word("Open", on)]
        : [icon(on ? "star-fill" : "star", 12).text_color(on ? t.ansi3 ?? t.foreground : t.dim)];
      // The project chip opens the menu of projects; it picks this one first.
      const click = s === "here" ? (cx) => {
        // A press outside the menu shuts it just before this click: that click only shuts it.
        this.projectMenu = !this.projectMenu && Date.now() - (this.menuShut ?? 0) > 300;
        this.setFilter("scope", s, cx);
      } : (cx) => { this.projectMenu = false; this.setFilter("scope", s, cx); };
      return this.chip(t, `ms-scope-${s}`, on, click, what);
    });
    const agents = AGENT_FILTERS.map((a) => {
      const on = this.agent === a;
      const what = a === "all" ? [word("All", on)] : [agentIcon(a, 13, on ? TINT[a] ?? t.foreground : t.dim)];
      return this.chip(t, `ms-agent-${a}`, on, (cx) => this.setFilter("agent", a, cx), what).tooltip(a === "all" ? "Every agent" : AGENTS[a].name);
    });
    const machineChips = !this.manyMachines() ? [] : [gap(), ...["all", ...this.scans.keys()].map((m) => {
      const on = this.machine === m;
      const what = m === "all" ? [word("All", on)] : [chrome(m ? "server" : "monitor", 12).text_color(on ? t.foreground : t.dim), word(this.label(m), on)];
      return this.chip(t, `ms-machine-${m || "here"}`, on, (cx) => this.setFilter("machine", m, cx), what);
    })];
    return h_flex().px(4).flex_wrap().gap(4).items_center().children([...scopes, gap(), ...agents, ...machineChips]);
  }

  pickProject(p, cx) {
    this.here = { folder: p.folder, machine: p.machine ?? null };
    this.projectMenu = false;
    this.setFilter("scope", "here", cx);
  }

  // Under the project chip: the shown space's project, then every project sessions ran in,
  // the latest first.
  projectsView(t) {
    const all = projectsOf(this.sessions);
    const same = (a, b) => a && b && a.folder === b.folder && (a.machine ?? null) === (b.machine ?? null);
    const list = [...(this.current ? [{ ...this.current, here: true }] : []), ...all.filter((p) => !same(p, this.current))].slice(0, 14);
    const now = Date.now();
    return v_flex().id("ms-projects").absolute().top(104).left(70).w(440).p(4).gap(1)
      .bg(t.popover).border_1().border_color(t.border).rounded(7).shadow_xl()
      .on_mouse_down_out((_e, cx) => { this.projectMenu = false; this.menuShut = Date.now(); cx.notify(); })
      .children(list.map((p, i) => {
        const on = same(p, this.here);
        const folder = p.machine ? p.folder : tildePath(p.folder, this.home);
        return h_flex().id(`ms-project-${i}`).h(26).px(8).gap(9).items_center().rounded(7).cursor_pointer()
          .when(on, (el) => el.bg(activeFill(t)))
          .hover((st) => st.bg(activeFill(t)))
          .on_click((_e, cx) => this.pickProject(p, cx))
          .child(chrome(p.machine ? "server" : "folder", 13).text_color(t.dim))
          .child(div().flex_none().max_w(150).truncate().text_size(12.8).text_color(t.foreground).child(this.names.name(projectOf(p.folder))))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(`${p.machine ? `${p.machine} · ` : ""}${this.names.name(folder)}`))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(p.here ? "this space" : `${p.count} · ${ago(p.updated, now)}`));
      }));
  }

  calendarView(t) {
    const { y, m } = this.month;
    const cells = monthGrid(y, m);
    const counts = dayCounts(search(this.sessions ?? [], this.input.value(), this.filters(false)));
    const inMonth = cells.filter((c) => c.inMonth);
    const max = Math.max(0, ...inMonth.map((c) => counts.get(c.key) ?? 0));
    const prefix = `${y}-${String(m + 1).padStart(2, "0")}-`;
    const monthSessions = (this.sessions ?? []).length ? search(this.sessions, this.input.value(), this.filters(false)).filter((s) => (s.days ?? []).some((d) => d.startsWith(prefix))).length : 0;
    const today = todayKey(Date.now());
    const accent = fieldBorder(t, true);
    const arrow = (name, by) => div().id(`ms-month-${by}`).size(22).flex().items_center().justify_center().rounded(6).cursor_pointer()
      .hover((st) => st.bg(t.hover)).on_click((_e, cx) => this.stepMonth(by, cx)).child(chrome(name, 13).text_color(t.dim));
    const cell = (c) => {
      const n = counts.get(c.key) ?? 0;
      const picked = this.days && c.key >= this.days[0] && c.key <= this.days[1];
      const level = c.inMonth ? levelOf(n, max) : 0;
      return div().id(`ms-day-${c.key}`).w(CELL).h(CELL - 2).flex().items_center().justify_center().rounded(4).cursor_pointer()
        .text_size(11)
        .bg(shade(t, level))
        .text_color(!c.inMonth ? t.dim : n ? t.foreground : t.muted)
        .when(c.inMonth && !n, (el) => el.opacity(0.7))
        .when(!c.inMonth, (el) => el.opacity(0.45))
        .when(c.key === today, (el) => el.border(fieldLine() * 2).border_color(t.muted))
        .when(Boolean(picked), (el) => el.border_1().border_color(accent).font_semibold())
        .hover((st) => st.bg(level ? shade(t, Math.min(4, level + 1)) : t.hover))
        .tooltip(`${spanLabel([c.key, c.key])} · ${n} session${n === 1 ? "" : "s"}`)
        .on_click((e, cx) => this.pickDay(c.key, Boolean(e.modifiers?.shift), cx))
        .child(String(c.day));
    };
    const weeks = [];
    for (let w = 0; w < 6; w++) weeks.push(h_flex().gap(3).children(cells.slice(w * 7, w * 7 + 7).map(cell)));
    return v_flex().w(7 * CELL + 6 * 3 + 16).h_full().flex_none().gap(8).px(8).py(6).border_r_1().border_color(t.border)
      .child(h_flex().items_center().child(arrow("chevron-left", -1))
        .child(div().flex_1().text_center().text_size(12.8).font_semibold().text_color(t.foreground).child(`${MONTHS[m]} ${y}`))
        .child(arrow("chevron-right", 1)))
      .child(h_flex().gap(3).children(WEEKDAYS.map((d) => div().w(CELL).text_center().text_size(10).text_color(t.dim).child(d))))
      .child(v_flex().gap(3).children(weeks))
      .child(h_flex().gap(3).items_center().text_size(10).text_color(t.dim).pt(2)
        .child(div().pr(3).child("less"))
        .children([1, 2, 3, 4].map((l) => div().size(10).rounded(4).bg(shade(t, l))))
        .child(div().pl(3).child("more")))
      .child(div().text_size(11).text_color(t.muted).child(`${MONTHS[m]}: ${monthSessions} session${monthSessions === 1 ? "" : "s"}`))
      .child(this.days
        ? h_flex().id("ms-days-clear").gap(6).items_center().cursor_pointer().text_size(11).text_color(t.foreground)
          .hover((st) => st.text_color(t.muted))
          .on_click((_e, cx) => { this.days = null; this.anchor = null; cx.notify(); })
          .child(div().child(spanLabel(this.days))).child(chrome("x", 11).text_color(t.dim))
        : div().text_size(11).text_color(t.dim).child("shift-click: a span of days"));
  }

  details(t) {
    const s = this.chosen();
    const box = v_flex().flex_none().h(DETAILS_H).px(14).py(10).gap(5).border_t_1().border_color(t.border).text_size(12).text_color(t.dim);
    if (!s) return box;
    const now = Date.now();
    const machine = s.machine ?? null;
    const terminal = terminalOf(terminals(), s.live, machine);
    const title = titleOf(s, this.marks);
    const original = s.first && s.first !== title ? s.first : title !== s.title ? s.title : null;
    const status = terminal ? [STATUS_WORDS[terminal.status] ?? "open", t.done ?? t.muted]
      : s.live ? ["open outside Herdr", t.ansi3 ?? t.muted] : null;
    const head = this.renaming === keyOf(s)
      ? h_flex().flex_1().min_w(0).h(24).px(8).items_center().rounded(7).border(fieldLine()).border_color(fieldBorder(t, true))
        .child(Input.new(this.nameInput).flex_1().h_full().text_size(13).text_color(t.foreground))
      : h_flex().flex_1().min_w(0).gap(8).items_baseline()
        .child(div().flex_none().max_w(320).truncate().text_size(13).font_semibold().text_color(t.foreground).child(this.names.tab(title)))
        .when(Boolean(original), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(`first: ${this.names.tab(original)}`)));
    const button = (id, iconName, text, click) => h_flex().id(id).flex_none().h(22).px(7).gap(5).items_center().rounded(6).cursor_pointer()
      .border(fieldLine()).border_color(t.dim).text_size(11).text_color(t.muted)
      .hover((st) => st.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => click(cx))
      .child(iconName).child(div().child(text));
    const folder = machine ? s.cwd : tildePath(s.cwd, this.home);
    return box
      .child(h_flex().gap(10).items_center()
        .child(agentIcon(s.agent, 15, TINT[s.agent] ?? t.foreground))
        .child(head)
        .when(Boolean(status), (el) => el.child(div().flex_none().text_size(11).text_color(status[1]).child(status[0])))
        .child(button("ms-star", icon(starred(s, this.marks) ? "star-fill" : "star", 11).text_color(starred(s, this.marks) ? t.ansi3 ?? t.foreground : t.muted), starred(s, this.marks) ? "Unstar" : "Star", (cx) => this.toggleStar(cx)))
        .child(this.renaming === keyOf(s)
          ? button("ms-rename", chrome("check", 11).text_color(t.muted), "Save", (cx) => this.saveName(cx))
          : button("ms-rename", chrome("square-pen", 11).text_color(t.muted), "Rename…", (cx) => this.rename(cx))))
      .child(div().truncate().child(`${this.label(machine)} · ${this.names.name(folder)}`))
      .child(div().truncate().child([
        `${s.prompts ?? 0} prompt${s.prompts === 1 ? "" : "s"}`,
        s.started ? `started ${when(s.started, now)}` : null,
        `updated ${when(s.updated, now)}`,
      ].filter(Boolean).join(" · ")))
      .when(Boolean(s.last), (el) => el.child(div().truncate().text_color(t.muted).child(`› ${this.names.tab(s.last)}`)));
  }

  empty(t) {
    const q = this.input.value().trim();
    const say = this.problem ?? (this.sessions === null ? "Reading sessions…"
      : q ? `Nothing matches "${q}".`
      : this.days ? `No sessions on ${spanLabel(this.days)}.`
      : this.scope === "here" ? `No sessions in ${tildePath(this.here?.folder, this.home) || "this project"}.`
      : this.scope === "open" ? "No session runs now."
      : this.scope === "starred" ? "No favorites yet: cmd-d stars the chosen session."
      : "No sessions yet.");
    return div().h(LIST_H).flex_none().px(16).py(14).text_size(13).text_color(t.dim).child(say);
  }

  render() {
    this.names = displayNames();
    const t = theme();
    const rows = this.rows();
    this.rowsNow = rows;
    if (this.at === null || rows[this.at]?.kind !== "session") this.at = firstPick(rows);
    const chosen = this.chosen();
    const running = chosen && terminalOf(terminals(), chosen.live, chosen.machine ?? null);
    const shown = rows.filter((r) => r.kind === "session").length;
    const times = [...this.scans.values()].map((s) => (s.error ? `${s.label}: ${s.error}` : `${s.label} ${s.took} ms`)).join(" · ");
    const hints = this.renaming
      ? [[["enter"], "save name", (cx) => this.saveName(cx)], [["esc"], "cancel", (cx) => this.stopRenaming(cx)]]
      : [
        ...(chosen ? [[["enter"], running ? "go to it" : "resume", (cx) => this.open(cx)]] : []),
        ...(chosen && !running ? [[["cmd-enter"], "in background", (cx) => this.open(cx, { background: true })]] : []),
        ...(chosen?.live ? [[["shift-enter"], "resume again", (cx) => this.open(cx, { again: true })]] : []),
        ...(chosen ? [[["cmd-d"], "favorite", (cx) => this.toggleStar(cx)], [["cmd-r"], "rename", (cx) => this.rename(cx)]] : []),
        [["cmd-k"], "calendar", (cx) => this.toggleCalendar(cx)],
        [["tab"], "filter", (cx) => this.step(1, cx)],
        [["esc"], "close", () => this.close()],
      ];
    const button = (id, child, tip, on, click) => div().id(id).flex_none().size(30).flex().items_center().justify_center().rounded(7).cursor_pointer()
      .border(fieldLine()).border_color(t.border).bg(on ? activeFill(t) : "#00000000")
      .hover((st) => st.bg(on ? activeFill(t) : t.hover))
      .tooltip(tip).on_click((_e, cx) => click(cx)).child(child);
    const refresh = icon("refresh", 14).text_color(t.dim);
    return v_flex()
      .id("myazin-sessions")
      .relative()
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(16)
      .gap(10)
      .bg(glass(t))
      .rounded(10)
      .border_1()
      .border_color(t.border)
      .shadow_xl()
      .key_context(CONTEXT)
      .on_action(ACTIONS.star, (_e, cx) => !this.renaming && this.toggleStar(cx))
      .on_action(ACTIONS.rename, (_e, cx) => !this.renaming && this.rename(cx))
      .on_action(ACTIONS.calendar, (_e, cx) => this.toggleCalendar(cx))
      .on_key_down((e, cx) => {
        if (this.renaming) {
          if (e.keystroke === "escape") { this.stopRenaming(cx); cx.stop_propagation(); }
          return;
        }
        const k = { "ctrl-n": "down", "ctrl-p": "up", "ctrl-j": "pagedown", "ctrl-k": "pageup" }[e.keystroke] ?? e.keystroke;
        if (k === "escape" && this.projectMenu) this.projectMenu = false;
        else if (k === "escape") this.close();
        else if (k === "down") this.at = move(rows, this.at, 1);
        else if (k === "up") this.at = move(rows, this.at, -1);
        else if (k === "pagedown") this.at = move(rows, this.at, SHOWN);
        else if (k === "pageup") this.at = move(rows, this.at, -SHOWN);
        else if (k === "tab") return this.step(1, cx), cx.stop_propagation();
        else if (k === "shift-tab") return this.step(-1, cx), cx.stop_propagation();
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().gap(8).items_center()
        .child(h_flex().flex_1().h(36).px(14).gap(10).items_center().rounded(7).border(fieldLine()).border_color(fieldBorder(t, !this.renaming))
          .child(chrome("search", 15).text_color(t.dim))
          .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(this.sessions ? `${shown} of ${this.total ?? shown}` : "")))
        .child(button("ms-refresh", this.loading ? refresh.spin(900) : refresh, "Read again", false, (cx) => this.load(cx)))
        .child(button("ms-calendar", icon("calendar", 14).text_color(this.calendar ? t.foreground : t.dim), "Calendar (cmd-k)", this.calendar, (cx) => this.toggleCalendar(cx))))
      .child(this.chips(t))
      .child(h_flex().items_start().h(BODY_H).flex_none().border_1().border_color(t.border).rounded(7).overflow_hidden()
        .when(this.calendar, (el) => el.child(this.calendarView(t)))
        .child(v_flex().flex_1().min_w(0).pt(6)
          .child(shown ? this.list(t, rows) : this.empty(t))
          .child(this.details(t))))
      .child(h_flex().flex_none().gap(14).flex_wrap().items_center()
        .children(hints.map(([keys, label, click], i) => footerKey(t, keys, label, click, `ms-key-${i}`)))
        .child(div().flex_1())
        .child(div().flex_none().text_size(11).text_color(t.dim).child(this.loading ? "Reading…" : times)))
      .when(this.projectMenu && Boolean(this.sessions), (el) => el.child(this.projectsView(t)));
  }
}
