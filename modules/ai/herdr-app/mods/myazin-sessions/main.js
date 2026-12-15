// Myazin's Sessions: the Claude Code, Codex and pi sessions on this computer, newest first, to
// resume one (cmd-shift-\, "mod.open:myazin-sessions"). index.mjs finds them (and which run
// now), model.js filters and groups them. Enter on a running one goes to its terminal; on
// another, it opens a tab in the space that holds the session's folder (else the shown one),
// in that folder, with the agent resuming it: `claude --resume`, `codex resume`, `pi --session`,
// after the launch command from settings.launch.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { appHome, checking, closeOverlay, exec, focused, home, notify, props, run, spaces, terminals, theme } from "herdr";
import { activeFill, fieldBorder, fieldLine } from "./field.js";
import { footerKey } from "./keys.js";
import { loadSettings } from "./settings.js";
import { displayNames } from "./privacy.js";
import { AGENTS, FILTERS, FILTER_LABELS, ago, firstPick, move, resumeArgv, rowsOf, search, spaceFor, terminalFor, tildePath } from "./model.js";

const MOD = "myazin-sessions";
// `key` is bound in keys.json by Myazin's Settings when it changes; the popup never reads it.
const DEFAULT_SETTINGS = {
  key: "cmd-shift-\\",
  limit: 500,
  launch: {
    claude: ["claude", "--dangerously-skip-permissions"],
    codex: ["codex"],
    pi: ["pi"],
  },
};

const ROW_H = 32;
const HEAD_H = 26;
const SHOWN = 14;
const LIST_H = SHOWN * ROW_H;
const heightOf = (r) => (r.kind === "head" ? HEAD_H : ROW_H);
// Claude's orange; pi draws in the text color, Codex as its own picture.
const TINT = { claude: "#d97757" };
const agentIcon = (agent, size, color) => (AGENTS[agent].image ? image(AGENTS[agent].icon).size(size).flex_none() : svg(AGENTS[agent].icon).size(size).flex_none().text_color(color));

// The popup's own fill, as Myazin's Palette: the theme's canvas, nearly opaque.
const hue = (color) => (/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color ?? "") ? color.slice(0, 7) : null);
const glass = (t) => {
  const base = hue(t.canvas) ?? hue(t.background);
  return base ? `${base}fa` : t.popover;
};

export default class MyazinSessions extends View {
  init(_props, cx) {
    this.settings = DEFAULT_SETTINGS;
    this.sessions = null; // null while index.mjs runs.
    this.problem = null;
    this.filter = "all";
    this.at = null;
    this.scroll = 0;
    this.home = home();
    // "This folder": the focused terminal's space folder, else its own folder.
    const f = focused();
    const space = spaces().find((s) => s.id === f?.space) ?? spaces().find((s) => s.active);
    this.here = space?.folder || f?.cwd || null;
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Search sessions by title, folder or agent" });
    this.input.on("change", (_e, cx) => {
      this.at = null;
      this.scroll = 0;
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.open(cx));
    this.input.focus();
    if (checking()) return;
    cx.spawn(async (cx) => {
      const { settings, problems } = await loadSettings(MOD, DEFAULT_SETTINGS);
      for (const p of problems) console.warn(`${MOD} mod.json settings: ${p}`);
      this.settings = settings;
      await this.load();
      cx.notify();
    });
  }

  async load() {
    try {
      const r = await exec("node", [`${appHome()}/mods/${MOD}/index.mjs`, "--cache", `${appHome()}/data/${MOD}`, "--limit", String(this.settings.limit)], { timeout: 120000 });
      if (r.code !== 0) throw new Error(r.stderr.trim() || `index.mjs exited with ${r.code}`);
      const out = JSON.parse(r.stdout);
      this.sessions = out.sessions ?? [];
      this.total = out.total ?? this.sessions.length;
    } catch (error) {
      this.sessions = [];
      this.problem = `Couldn't read the sessions: ${error?.message ?? error}.`;
    }
  }

  rows() {
    if (!this.sessions) return [];
    return rowsOf(search(this.sessions, this.input.value(), this.filter, this.here), Date.now());
  }

  close() {
    closeOverlay(props().overlay);
  }

  // Enter: a running session's terminal, or a new tab resuming it.
  async open(cx) {
    const rows = this.rows();
    const r = rows[this.at ?? firstPick(rows)];
    if (r?.kind !== "session") return;
    const s = r.session;
    const terminal = terminalFor(terminals(), s.live);
    if (terminal) {
      this.close();
      return run("agent.focus", { terminal });
    }
    const argv = resumeArgv(s, this.settings.launch);
    if (!argv) return;
    const there = await exec("/bin/test", ["-d", s.cwd], { timeout: 5000 }).catch(() => ({ code: 1 }));
    if (there.code !== 0) {
      notify({ title: "Folder is gone", body: `${tildePath(s.cwd, this.home)} doesn't exist, so the session can't resume there.`, level: "error", timeout: 6000 });
      return;
    }
    this.close();
    const all = spaces();
    const space = spaceFor(all, s.cwd) ?? all.find((sp) => sp.active && !sp.machine);
    // tab.new shows the tab in its space, not the space itself.
    if (space && !space.active) run("space.select", { id: space.id });
    run("tab.new", { ...(space ? { space: space.id } : {}), folder: s.cwd, argv, focus: true });
  }

  step(by, cx) {
    const i = FILTERS.indexOf(this.filter);
    this.filter = FILTERS[(i + by + FILTERS.length) % FILTERS.length];
    this.at = null;
    this.scroll = 0;
    cx.notify();
  }

  list(t, rows) {
    // As Myazin's Palette: each row at a fixed y, only the visible ones drawn, scrolled only as
    // far as keeps the chosen row (and the heading above it) in view.
    const tops = [];
    let y = 0;
    for (const r of rows) { tops.push(y); y += heightOf(r); }
    const fixed = y > LIST_H;
    this.maxScroll = Math.max(0, y - LIST_H);
    if (rows[this.at]) {
      const from = this.at > 0 && rows[this.at - 1].kind === "head" ? tops[this.at - 1] : tops[this.at];
      if (from < this.scroll) this.scroll = from;
      if (tops[this.at] + ROW_H > this.scroll + LIST_H) this.scroll = tops[this.at] + ROW_H - LIST_H;
    }
    this.scroll = Math.max(0, Math.min(this.scroll, this.maxScroll));
    const h = (i) => heightOf(rows[i]);
    const place = (el, i) => (fixed ? el.absolute().left(0).right(0).top(tops[i] - this.scroll).bottom(LIST_H - (tops[i] + h(i) - this.scroll)) : el.flex_none().h(h(i)));
    const visible = (i) => !fixed || (tops[i] + h(i) > this.scroll && tops[i] < this.scroll + LIST_H);
    const items = rows.map((r, i) => (visible(i) ? place(this.row(t, r, i, i === this.at), i) : null)).filter(Boolean);
    return div().id("ms-rows").relative()
      .when(fixed, (el) => el.h(LIST_H).overflow_hidden())
      .on_scroll_wheel((e, cx) => {
        this.scroll = Math.max(0, Math.min(this.scroll - e.delta.y, this.maxScroll));
        while (this.at < rows.length - 1 && tops[this.at] < this.scroll) this.at++;
        while (this.at > 0 && tops[this.at] + ROW_H > this.scroll + LIST_H) this.at--;
        if (rows[this.at]?.kind === "head") this.at = move(rows, this.at, 1);
        cx.notify();
      })
      .children(fixed ? items : [v_flex().children(items)]);
  }

  row(t, r, i, on) {
    if (r.kind === "head") {
      return h_flex().px(16).pb(4).items_end().text_size(11).font_semibold().text_color(t.dim).child(`${r.title} · ${r.count}`);
    }
    const s = r.session;
    const now = Date.now();
    return h_flex().id(`ms-${i}`).mx(6).px(10).gap(10).items_center().rounded(7).cursor_pointer()
      .text_size(12.8).text_color(t.foreground)
      .when(on, (el) => el.bg(activeFill(t)))
      .hover((st) => st.bg(activeFill(t)))
      .on_click((_e, cx) => { this.at = i; this.open(cx); })
      .child(agentIcon(s.agent, 16, TINT[s.agent] ?? t.foreground))
      .child(div().flex_1().min_w(0).truncate().child(this.names.tab(s.title)))
      .child(div().flex_none().max_w(220).truncate().text_size(11).text_color(t.dim).child(this.names.name(tildePath(s.cwd, this.home))))
      .when(Boolean(s.live), (el) => el.child(div().flex_none().text_size(11).text_color(t.done ?? t.muted).child("open")))
      .child(div().flex_none().w(28).text_size(11).text_color(t.dim).child(ago(s.updated, now)));
  }

  chips(t) {
    return h_flex().px(8).flex_wrap().gap(6).children(FILTERS.map((f) => {
      const on = f === this.filter;
      return h_flex().id(`ms-chip-${f}`).gap(5).px(8).py(3).items_center().rounded(6).cursor_pointer()
        .bg(on ? activeFill(t) : "#00000000")
        .hover((st) => st.bg(on ? activeFill(t) : t.hover))
        .on_click((_e, cx) => { this.filter = f; this.at = null; this.scroll = 0; cx.notify(); })
        .when(Boolean(AGENTS[f]), (el) => el.child(agentIcon(f, 12, on ? TINT[f] ?? t.foreground : t.dim)))
        .child(div().text_size(11).text_color(on ? t.foreground : t.muted).child(FILTER_LABELS[f]));
    }));
  }

  empty(t) {
    const q = this.input.value().trim();
    const say = this.problem ?? (this.sessions === null ? "Reading sessions…"
      : q ? `Nothing matches "${q}".`
      : this.filter === "here" ? `No sessions in ${tildePath(this.here, this.home) || "this folder"}.`
      : "No sessions yet.");
    return div().px(16).py(14).text_size(13).text_color(t.dim).child(say);
  }

  render() {
    this.names = displayNames();
    const t = theme();
    const rows = this.rows();
    if (this.at === null || rows[this.at]?.kind !== "session") this.at = firstPick(rows);
    const chosen = rows[this.at]?.session;
    const running = chosen && terminalFor(terminals(), chosen.live);
    const shown = rows.filter((r) => r.kind === "session").length;
    const hints = [
      ...(shown ? [[["↑", "↓"], "choose", null]] : []),
      ...(chosen ? [[["enter"], running ? "go to it" : "resume", (cx) => this.open(cx)]] : []),
      [["tab"], "filter", (cx) => this.step(1, cx)],
      [["esc"], "close", () => this.close()],
    ];
    return v_flex()
      .id("myazin-sessions")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(18)
      .gap(10)
      .bg(glass(t))
      .rounded(10)
      .border_1()
      .border_color(t.border)
      .shadow_xl()
      .on_key_down((e, cx) => {
        const k = { "ctrl-n": "down", "ctrl-p": "up", "ctrl-j": "pagedown", "ctrl-k": "pageup" }[e.keystroke] ?? e.keystroke;
        if (k === "escape") this.close();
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
      .child(h_flex().h(36).flex_none().px(15).gap(10).items_center().rounded(7).border(fieldLine()).border_color(fieldBorder(t, true))
        .child(svg("mods/workspace-chrome/search.svg").size(15).text_color(t.dim))
        .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(this.chips(t))
      .child(shown ? this.list(t, rows) : this.empty(t))
      .child(h_flex().flex_none().gap(14).flex_wrap().items_center().pt(8).border_t_1().border_color(t.border)
        .children(hints.map(([keys, label, click], i) => footerKey(t, keys, label, click, `ms-key-${i}`)))
        .child(div().flex_1())
        .child(div().flex_none().text_size(12).text_color(t.dim).child(this.sessions ? `${shown} of ${this.total ?? shown}` : "")));
  }
}
