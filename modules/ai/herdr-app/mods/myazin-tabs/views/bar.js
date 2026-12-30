// The tab bar: tabs, then +, the all-tabs and settled buttons, Files and Changes, and window
// buttons where the system has none. Settled tabs (tab.settle) leave the bar, as they leave the
// sidebar, and wait behind "N away" (tabs.hide_settled).
// Tabs scroll sideways or wrap onto more lines (tabs.overflow). A tab drags after a short
// press: a copy follows the pointer, a line shows where it lands, nothing moves until release.
// keys.json: "myazin-tabs.panel:files" works like clicking Files; "myazin-tabs.focus:files"
// opens that panel if needed and gives its mod the keyboard; "myazin-tabs.last" returns to the tab
// shown before, "myazin-tabs.cycle" / "cycle:back" step through tabs by recent use when
// tabs.recent_switch is on (else they run tab.next / tab.prev), "myazin-tabs.move-left" / "move-right" move the shown one, "myazin-tabs.list:all"
// and "list:away" open those lists. "myazin-tabs.reopen" (cmd-shift-t) brings back the tab closed
// last, with its splits, folders, side panel and agent sessions; "list:closed" lists the last ten.
// Dragging, icons, auto names and wrapping come from Better Tabs 3.3.0 (munza/herdr-mods).
import { displayNames, HIDE_NAMES } from "../privacy.js";
import { div } from "gpui-kit";
import { h_flex, Scrollbar, ScrollHandle } from "gpui-base";
import { checking, spaces, panes, run, openOverlay, theme, window, shared, setShared, layout, settings, nextCommand } from "herdr";
import { loadSettings, duration } from "../settings.js";
import { DEFAULT_SETTINGS } from "../defaults.js";
import { nameMethods, titleText } from "../actions/names.js";
import { editorMethods } from "../actions/editor.js";
import * as recent from "../actions/recent.js";
import { reopenMethods } from "../actions/reopen.js";
import { loadClosed, CLOSED_KEY } from "../actions/closed.js";
import { TEXT, Icon, IconButton, DropLine, TabIcon, StatusMark, panesByTab, iconSources, activeFill } from "./ui.js";


const TAB_HEIGHT = 29;
const TAB_GAP = 3;
const BAR_HEIGHT = 42;
const BAR_PADDING = BAR_HEIGHT - TAB_HEIGHT;
// Herdr's scroll thumb is 5 px high, 3.4 px above the bar's edge, and takes no size or color.
// This strip clips it to its lowest 2 px and dims it.
const SCROLL_THUMB = { height: 2, bottom: 3.4, opacity: 0.4 };
const DRAG_DISTANCE = 8; // A click may slip this far and stay a click.
const CHAR_WIDTH = 8; // Roughly, to size the drag preview.
const ALL_TABS_FROM = 6; // The all-tabs button shows from this many tabs.

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// naming "title": a tab Herdr named (unnamed, or after its program) shows its agent's live
// title without renaming it; a name the person gave stays.
function liveLabel(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  // The same test auto names use: no status glyph, path, host or bare program name.
  const live = titleText(lead.title, lead);
  return (tab.name === prog || !tab.named) && live && live !== prog ? live : base;
}

// Which of before/after the pointer is nearer, from a tab's own event.
const afterMiddle = (event) => (event.local_position?.x ?? 0) > (event.bounds?.width ?? Infinity) / 2;

// A before/after boundary as Herdr's one-based tab.move index; null when nothing moves.
function tabMoveIndex(tabs, sourceID, targetID, after) {
  const from = tabs.findIndex((tab) => tab.id === sourceID);
  const target = tabs.findIndex((tab) => tab.id === targetID);
  if (from < 0 || target < 0) return null;
  const boundary = target + (after ? 1 : 0);
  const destination = boundary - (from < boundary ? 1 : 0);
  return destination === from ? null : destination + 1;
}

// Shared state persists on disk. Reset it on the first bar of a new runtime.
let started = false;
export class Bar {
  init(_props, cx) {
    this.settings = DEFAULT_SETTINGS;
    this.scroll = ScrollHandle.new();
    try { this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}"); } catch { this.panels = {}; }
    if (!this.panels || typeof this.panels !== "object" || Array.isArray(this.panels)) this.panels = {};
    this.recent = recent.load(localStorage.getItem("recent"));
    this.recentRun = null;
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    this.drag = null;
    this.barHeight = BAR_HEIGHT;
    if (checking()) return;
    if (!started) {
      started = true;
      if (shared(HIDE_NAMES)) setShared(HIDE_NAMES, false);
    }
    cx.spawn(async (cx) => {
      const { settings, problems } = await loadSettings("myazin-tabs", DEFAULT_SETTINGS);
      for (const problem of problems) console.warn(`myazin-tabs mod.json settings: ${problem}`);
      this.settings = settings;
      this.settingsReady = true;
      cx.notify();
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "hide-names") setShared(HIDE_NAMES, !shared(HIDE_NAMES));
        else if (command.startsWith("panel:")) this.togglePanel(command.slice(6));
        else if (command.startsWith("focus:")) this.focusPanel(command.slice(6), cx);
        else if (command.startsWith("open:")) this.focusPanel(command.slice(5), cx, false);
        else if (command.startsWith("list:")) this.openList(command.slice(5));
        else if (command === "editor" || command.startsWith("editor:")) this.openInEditor(command.slice(7));
        else if (command === "last") this.lastTab();
        else if (command === "reopen" || command.startsWith("reopen:")) this.reopen(cx, Number(command.slice(7)) || 0);
        else if (command === "cycle" || command === "cycle:back") this.cycleTab(command === "cycle" ? 1 : -1, cx);
        else if (command === "move-left" || command === "move-right") this.moveTab(command === "move-left" ? -1 : 1);
      }
    });
    // Renames run from a timer, never in render.
    this.commands = new Map();
    cx.timer.every(300, () => {
      if (this.settings.tabs.naming === "auto") this.readRecipes();
      this.nameTabs();
    });
    // Closed tabs and what they held, for reopening (actions/reopen.js).
    cx.timer.every(1000, () => this.watchTabs(cx));
  }

  // ── Wheel ────────────────────────────────────────────────────────────────

  // One tab per wheel notch. A touchpad sends many small events per gesture: a short
  // swipe switches one tab, a longer one keeps going a tab per 60 px, at most one every 100 ms.
  wheel(e) {
    if (!this.settings.tabs.wheel_switch) return;
    if (e.delta_lines) {
      if (e.delta_lines.y) this.step(e.delta_lines.y > 0 ? -1 : 1);
      return;
    }
    const s = this.swipe, now = Date.now();
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    this.step(e.delta.y > 0 ? -1 : 1);
  }

  // The tabs the bar shows: settled ones wait behind "N away", except the shown tab, since
  // showing a tab brings it back.
  visibleTabs(all) {
    return this.settings.tabs.hide_settled ? all.filter((tab) => !tab.settled || tab.active) : all;
  }

  // The shown space's tabs, the visible ones, and where the shown tab is among them.
  visibleNow() {
    const all = spaces().find((sp) => sp.active)?.tabs ?? [];
    const shown = this.visibleTabs(all);
    return { all, shown, from: shown.findIndex((tab) => tab.active) };
  }

  // The visible tab `by` places over, around the ends; tab.prev/next would step onto hidden ones.
  step(by) {
    const { shown, from } = this.visibleNow();
    if (from < 0 || shown.length < 2) return;
    run("tab.select", { id: shown[(from + by + shown.length) % shown.length].id });
  }

  // ── Side panel ───────────────────────────────────────────────────────────

  // layout() read outside render lacks the panel's hidden flag, so the toggle uses what
  // the last render saw (the same state the Files button shows).
  togglePanel(id) {
    const seen = this.panelSeen;
    if (!seen?.ids.includes(id)) return;
    if (!seen.hidden && seen.active === id) run("layout.hide", { id: "panel" });
    else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
  }

  // Herdr hands "<mod>.focus" only to a shown copy, so the panel is shown first and the
  // command follows once it has drawn. "focus:files:search" sends "<mod>.search" instead.
  // `toggle` false ("open:", the panel button's menu): a view already shown stays shown.
  focusPanel(target, cx, toggle = true) {
    const [id, command = "focus"] = target.split(":");
    const seen = this.panelSeen;
    if (!seen?.ids.includes(id)) return;
    const mod = this.panelMods?.[id];
    if (!mod) return;
    // Already shown: "again:" lets the mod hide the panel if it shows that already.
    if (!seen.hidden && seen.active === id) return run(`${mod}.${command === "focus" || !toggle ? "" : "again:"}${command}`);
    run("layout.select", { stack: "panel-body", child: id });
    run("layout.show", { id: "panel" });
    cx.timer.after(duration(this.settings.panel.focus_delay, 80), () => run(`${mod}.${command}`));
  }

  // The side panel is remembered per tab or per space (panel.remember): switching shows
  // that tab's or space's choice (closed if it never had one), and opening or closing it
  // records it.
  syncPanel(space, panel, body, enabled) {
    const mode = this.settings.panel.remember;
    if ((mode !== "tab" && mode !== "space") || !space || !panel) return;
    const key = mode === "tab" ? space.tabs?.find((tab) => tab.active)?.id : space.id;
    if (!key) return;
    const now = panel.hidden ? null : body?.active ?? null;
    // A tab or space that appeared since the last look (a file's or diff's tab opened from
    // the panel, cmd-t) keeps the panel as it is: it inherits, rather than closing it.
    // "Appeared": first seen under 3 s ago, since a new tab can be listed a tick before it's
    // selected.
    const ids = new Set();
    for (const sp of spaces()) {
      ids.add(sp.id);
      for (const tab of sp.tabs ?? []) ids.add(tab.id);
    }
    const nowMs = Date.now();
    const firstScan = !this.bornAt;
    this.bornAt ??= new Map();
    for (const id of ids) if (!this.bornAt.has(id)) this.bornAt.set(id, firstScan ? 0 : nowMs);
    for (const id of this.bornAt.keys()) if (!ids.has(id)) this.bornAt.delete(id);
    // So does a tab Myazin Files just opened or selected (a file's viewer, a diff: shared
    // myazin-files.opened, actions/open.js panelRun): closing the panel under the click would
    // hide what was clicked. Coming back to that tab later restores its own state.
    const opened = nowMs - (Number(shared("myazin-files.opened")) || 0) < 2000;
    const fresh = opened || (!(key in this.panels) && nowMs - (this.bornAt.get(key) ?? 0) < 3000);
    if (key !== this.space) {
      const first = this.space === undefined;
      this.space = key; this.pending = null;
      if (!(first && !(key in this.panels)) && !fresh) {
        const stored = this.panels[key] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[key] === now) return;
    this.panels[key] = now;
    // Closed local spaces and tabs are forgotten; a remote one (machine/ id) may only be offline.
    for (const id of Object.keys(this.panels)) if (!ids.has(id) && !id.includes("/")) delete this.panels[id];
    try {
      localStorage.setItem("panels", JSON.stringify(this.panels));
    } catch (error) {
      console.warn(`myazin-tabs: couldn't save panel state: ${error?.message ?? error}`);
    }
  }

  // ── Dragging ─────────────────────────────────────────────────────────────

  press(tab, event, cx) {
    cx.stop_propagation();
    if (event.click_count === 2 && this.settings.tabs.double_click_rename) {
      this.drag = null;
      return run("tab.rename", { id: tab.id });
    }
    const point = event.position ?? { x: 0, y: 0 };
    this.drag = { id: tab.id, label: tab.name, space: spaces().find((s) => s.active)?.id, start: point, point, at: Date.now(), active: false, target: null };
  }

  // A press has to last before it drags, so a click that slips stays a click.
  ready(drag, point) {
    if (!this.settings.tabs.drag_reorder) return false;
    const far = Math.hypot(point.x - drag.start.x, point.y - drag.start.y) >= DRAG_DISTANCE;
    return far && Date.now() - drag.at >= duration(this.settings.tabs.drag_delay, 250);
  }

  hover(tab, event, cx) {
    if (!this.drag) return;
    const point = event.position ?? this.drag.point;
    this.drag.point = point;
    this.drag.active ||= this.ready(this.drag, point);
    if (!this.drag.active) return;
    // The bar's own on_mouse_move gets this event next and redraws.
    this.drag.target = { id: tab.id, after: afterMiddle(event) };
  }

  release(tab, event, cx) {
    if (!this.drag) return;
    cx.stop_propagation();
    this.hover(tab, event, cx);
    this.commit(cx, tab.id);
  }

  commit(cx, clicked = null) {
    const drag = this.drag;
    this.drag = null;
    if (!drag) return;
    const space = spaces().find((s) => s.active);
    if (space?.id === drag.space) {
      if (drag.active && drag.target) {
        const index = tabMoveIndex(space.tabs ?? [], drag.id, drag.target.id, drag.target.after);
        if (index !== null) run("tab.move", { id: drag.id, index });
        this.ignoreClickUntil = Date.now() + 300;
      } else if (!drag.active && drag.id === clicked) run("tab.select", { id: clicked });
    }
    cx.notify();
  }

  cancel(cx) {
    if (!this.drag) return;
    this.drag = null;
    cx.notify();
  }

  preview(t) {
    const drag = this.drag;
    if (!drag?.active) return null;
    const label = this.names.tab(drag.label);
    const width = Math.min(200, Math.max(90, String(label).length * CHAR_WIDTH + 32));
    const x = drag.point.x - (this.bounds?.x ?? 0);
    // Beside the pointer, so it never covers the tab under it.
    const left = x + width + 12 < (this.width ?? 1200) ? x + 12 : Math.max(0, x - width - 12);
    return h_flex().id("drag-preview").absolute().left(left).top(BAR_PADDING / 2).h(TAB_HEIGHT).w(width).px(9).items_center()
      .rounded(7).border(1).border_color(t.accent).bg(t.raised).text_color(t.foreground).opacity(0.95)
      .child(div().min_w(0).truncate().child(label));
  }

  // ── Drawing ──────────────────────────────────────────────────────────────

  // ── Keys and lists ───────────────────────────────────────────────────────

  // The tab shown before this one, like cd -: in another space, that space is shown first.
  lastTab() {
    this.showTab(this.previousTab);
  }

  showTab(id) {
    const space = spaces().find((sp) => (sp.tabs ?? []).some((tab) => tab.id === id));
    if (!space) return;
    if (!space.active) run("space.select", { id: space.id });
    run("tab.select", { id });
  }

  // Ctrl+Tab. With tabs.recent_switch: the tab used before this one, in this space or in any
  // (tabs.recent_scope); presses within tabs.recent_delay
  // go further back (actions/recent.js). Off: Herdr's next and previous tab.
  cycleTab(by, cx) {
    if (!this.settings.tabs.recent_switch) return run(by > 0 ? "tab.next" : "tab.prev");
    const all = spaces();
    const shown = all.find((sp) => sp.active);
    const from = this.settings.tabs.recent_scope === "all" ? all : shown ? [shown] : [];
    const existing = from.flatMap((sp) => (sp.tabs ?? []).map((tab) => tab.id));
    const current = shown?.tabs?.find((tab) => tab.active)?.id;
    const ms = duration(this.settings.tabs.recent_delay, recent.SESSION_MS);
    const { session, target } = recent.cycle(this.recentRun, this.recent, existing, current, by, Date.now(), ms);
    this.recentRun = session;
    if (!target) return;
    this.showTab(target);
    // The run ends after a pause: the tab it stopped on becomes the most recent.
    cx.timer.after(ms + 50, () => {
      if (recent.active(this.recentRun, Date.now())) return;
      this.recentRun = null;
      this.useTab(this.currentTab);
    });
  }

  // Records a shown tab as the most recent, unless a Ctrl+Tab run is passing through it.
  useTab(id) {
    if (recent.active(this.recentRun, Date.now())) return;
    const next = recent.touch(this.recent, id);
    if (next === this.recent) return;
    this.recent = next;
    try { localStorage.setItem("recent", JSON.stringify(next)); } catch { /* kept in memory */ }
  }

  // The shown tab past its visible neighbour, around the ends. tab.move {by} counts hidden
  // settled tabs too and could swap with one, which shows no change.
  moveTab(by) {
    const { all, shown, from } = this.visibleNow();
    if (from < 0 || shown.length < 2) return;
    const to = (from + by + shown.length) % shown.length;
    const index = tabMoveIndex(all, shown[from].id, shown[to].id, to > from);
    if (index !== null) run("tab.move", { id: shown[from].id, index });
  }

  // "all": every tab of the shown space; "away": its settled ones; "closed": tabs to reopen.
  openList(kind) {
    if (kind === "closed") {
      const count = loadClosed(shared(CLOSED_KEY)).length;
      if (!count) return this.reopen(null);
      return openOverlay({ mod: "myazin-tabs", kind: "popup", width: 360, height: Math.min(420, 25 * count + 40), props: { list: "closed" } });
    }
    const space = spaces().find((sp) => sp.active);
    const rows = (space?.tabs ?? []).filter((tab) => kind !== "away" || tab.settled);
    if (!rows.length || (kind !== "all" && kind !== "away")) return;
    openOverlay({ mod: "myazin-tabs", kind: "popup", width: 300, height: Math.min(420, 25 * rows.length + 40), props: { list: kind, space: space.id } });
  }

  closeTab(id) {
    if (!this.settings.close.confirm) return run("tab.close", { id });
    openOverlay({ mod: "myazin-tabs", kind: "dialog", width: 380, height: 150, props: { tab: id } });
  }

  // A button that ignores the click a drag's release can leave behind.
  button(id, content, label, action) {
    return IconButton({ id, content, label, onClick: (e, cx) => { if (!(Date.now() < this.ignoreClickUntil)) action(e, cx); } });
  }

  tab(c, i, space, mine, sources, active, t) {
    const s = this.settings.tabs;
    const lead = mine.find((p) => p.program?.agent) ?? mine[0];
    const name = this.names.tab(s.naming === "title" ? liveLabel(c, lead) : c.name, lead?.program?.name);
    const icon = s.show_icon ? TabIcon(mine, t, sources) : null;
    const mark = s.show_status ? StatusMark(c.status, t) : null;
    const drag = this.drag;
    return h_flex().id(`tab-${c.id}`).relative().h(TAB_HEIGHT).px(10).gap(7).rounded(7).items_center().text_size(TEXT.tab)
      // Every tab has the same width. Short of room they shrink together, down to tabs.min_width,
      // and only then the bar scrolls; wrapped, they keep their width.
      .w(s.max_width).min_w(s.overflow === "scroll" ? Math.min(s.min_width, s.max_width) : s.max_width).flex_shrink(s.overflow === "scroll" ? 1 : 0)
      // A rename or status dot on this or an earlier tab can push the active one out.
      .when(s.overflow === "scroll" && i <= active, (el) => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
      .border(1).border_color(t.chrome).bg(c.active ? activeFill(t) : t.chrome).text_color(c.active ? t.foreground : t.muted)
      .hover((st) => st.bg(c.active ? activeFill(t) : t.hover))
      .when(drag?.active && drag.id === c.id, (el) => el.opacity(0.35))
      .on_mouse_down("left", (e, cx) => this.press(c, e, cx))
      .on_mouse_move((e, cx) => this.hover(c, e, cx))
      .on_mouse_up("left", (e, cx) => this.release(c, e, cx))
      // Middle click closes, through the same question as × when close.confirm is on.
      .when(s.middle_click_close, (el) => el.on_mouse_down("middle", (_e, cx) => { cx.stop_propagation(); this.cancel(cx); this.closeTab(c.id); }))
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.cancel(cx);
        openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } });
      })
      .when(Boolean(icon), (el) => el.child(icon))
      .child(div().flex_1().min_w(0).truncate().tooltip(name).child(c.zoomed ? `${name} Z` : name))
      .when(Boolean(mark), (el) => el.child(mark))
      .when(s.close_button && c.active, (el) =>
        el.child(this.button(`close-${c.id}`, Icon("close", 12), "Close tab", (_e, cx) => { this.cancel(cx); this.closeTab(c.id); })
          .size(18).on_mouse_up("left", (_e, cx) => cx.stop_propagation())))
      .when(drag?.active && drag.target?.id === c.id, (el) => el.child(DropLine(drag.target.after)));
  }

  // Wrapped tabs can only grow the bar through the layout. Sizes reach us scaled by zoom,
  // layout sizes are written as at zoom 1.
  fitHeight(height) {
    if (height === this.barHeight) return;
    this.barHeight = height;
    run("layout.resize", { id: "tabs", px: height });
  }

  // Layout commands wait until the render that asked for them is over: the latest request
  // runs once, right after it.
  afterRender(cx, work) {
    if (checking()) return;
    this.afterWork = work;
    if (this.afterQueued) return;
    this.afterQueued = true;
    cx.timer.after(0, () => {
      this.afterQueued = false;
      const run = this.afterWork;
      this.afterWork = null;
      run?.();
    });
  }

  render(cx) {
    // Whatever woke this render may give a tab a new name; the timer plans it, never render.
    this.names = displayNames();
    this.namesDirty = true;
    this.recipesStale = true;
    const t = theme();
    const s = this.settings;
    const wrap = s.tabs.overflow === "wrap";
    const space = spaces().find((p) => p.active);
    const all = space?.tabs ?? [];
    const shown = this.visibleTabs(all);
    const away = all.length - shown.length;
    const needPanes = s.tabs.show_icon || s.tabs.naming === "title";
    const byTab = needPanes ? panesByTab(panes()) : null;
    const sources = s.tabs.show_icon ? iconSources() : null;
    const active = shown.findIndex((tab) => tab.active);
    const current = shown[active]?.id;
    if (current && current !== this.currentTab) { this.previousTab = this.currentTab; this.currentTab = current; }
    if (current && !checking()) this.useTab(current);
    if (!wrap && (current !== this.selected || active !== this.selectedIndex)) {
      this.selected = current;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    // A button only for a panel the layout has (Myazin Files holds Changes as a tab now).
    const panels = shared("workspace.panels");
    const enabled = (Array.isArray(panels) ? panels : ["files", "changes"]).filter(
      (id) => s.buttons[id] !== false && (body?.children ?? []).some((c) => c.id === id),
    );
    // The panel restore reads what this render saw; layout() outside render lacks hidden.
    this.afterRender(cx, () => {
      this.syncPanel(space, panel, body, enabled);
      // Back from wrap, the bar returns to one line.
      if (!wrap && this.settingsReady && this.barHeight !== BAR_HEIGHT) this.fitHeight(BAR_HEIGHT);
    });
    this.panelSeen = panel && { hidden: Boolean(panel.hidden), active: body?.active ?? null, ids: (body?.children ?? []).map((c) => c.id) };
    this.panelMods = Object.fromEntries((body?.children ?? []).map((c) => [c.id, c.content?.mod]));
    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(TEXT.button).bg(on ? activeFill(t) : t.chrome).text_color(on ? t.foreground : t.muted)
        .hover((st) => st.bg(on ? activeFill(t) : t.hover)).on_mouse_down("left", stop)
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          this.cancel(cx);
          // myazin-menu draws its own frame (props.frame), so the whole menu fades in.
          openOverlay({ mod: "myazin-menu", kind: "popup", frame: "none", width: 232, height: 290, props: { tab: "panel", target: { id }, frame: true } });
        })
        .on_click(() => this.togglePanel(id)).child(Icon(icon, 14)).child(label);
    };
    // The side panel at the window's right edge, the mirror of the sidebar's fold button: shows the
    // panel with the view it had (Files, Cron) or hides it. Right click: the panel menu, as Files had.
    const panelOpen = Boolean(panel && !panel.hidden);
    const panelIcon = div().id("panel-files").size(26).flex_none().flex().items_center().justify_center().rounded(6)
      .text_color(panelOpen ? t.foreground : t.muted).hover((st) => st.bg(t.hover).text_color(t.foreground))
      .accessibility_label(panelOpen ? "Hide side panel" : "Show side panel").tooltip(panelOpen ? "Hide side panel" : "Show side panel")
      .on_mouse_down("left", stop)
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.cancel(cx);
        openOverlay({ mod: "myazin-menu", kind: "popup", frame: "none", width: 232, height: 290, props: { tab: "panel", target: { id: "files" }, frame: true } });
      })
      .on_click(() => (panelOpen ? run("layout.hide", { id: "panel" }) : run("layout.show", { id: "panel" })))
      .child(Icon("panel-right", 15));
    // Buttons that open a list get no tooltip: it would sit over the list.
    const listButton = (kind, icon, label) => h_flex().id(`list-${kind}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
      .text_size(TEXT.button).bg(t.chrome).text_color(t.muted).hover((st) => st.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(() => this.openList(kind)).child(Icon(icon, 14)).child(label);
    // Dropping a tab on the + puts it last.
    const asLast = (e) => ({ ...e, local_position: { x: Infinity } });
    const plus = this.button("tab-new", Icon("plus", 14), "New tab", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }))
      .on_mouse_move((e, cx) => { if (shown.length) this.hover(shown.at(-1), asLast(e), cx); })
      .on_mouse_up("left", (e, cx) => { if (this.drag && shown.length) this.release(shown.at(-1), asLast(e), cx); });
    const tabs = h_flex().id("tab-scroll").flex_1().min_w(0).items_center().gap(TAB_GAP)
      .when(wrap, (el) => el.flex_wrap().on_size_change((size) =>
        this.fitHeight(Math.max(BAR_HEIGHT, Math.round(size.height / (settings().zoom || 1)) + BAR_PADDING))))
      .when(!wrap, (el) => el.h_full().overflow_x_scroll().track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } }))
      .children(shown.map((c, i) => this.tab(c, i, space, byTab?.get(c.id) ?? [], sources, active, t)))
      // Wrapped, the + follows the last tab; scrolling, it stays outside so it never scrolls away.
      .when(wrap && s.buttons.new_tab, (el) => el.child(plus));
    const scroller = wrap ? tabs : h_flex().relative().flex_1().min_w(0).h_full().child(tabs)
      .child(div().absolute().left(0).right(0).bottom(SCROLL_THUMB.bottom).h(SCROLL_THUMB.height).overflow_hidden().opacity(SCROLL_THUMB.opacity)
        .child(div().absolute().left(0).right(0).bottom(-SCROLL_THUMB.bottom).h(BAR_HEIGHT)
          .child(Scrollbar.horizontal("tab-scroll").absolute().inset_0())));
    const bar = h_flex().id("myazin-tabs-root").relative().size_full().min_w(0).px(10).pl(lightsPadding).gap(3).bg(t.chrome).border_b(1).border_color(t.border)
      .when(wrap, (el) => el.items_start().pt(BAR_PADDING / 2))
      .when(!wrap, (el) => el.items_center())
      .on_size_change((size, cx) => { if (this.width !== size.width) { this.width = size.width; cx.notify(); } })
      .on_mouse_move((e, cx) => {
        if (e.bounds) this.bounds = e.bounds;
        if (!this.drag) return;
        this.drag.point = e.position ?? this.drag.point;
        this.drag.active ||= this.ready(this.drag, this.drag.point);
        if (this.drag.active) cx.notify();
      })
      .on_mouse_up("left", (_e, cx) => this.commit(cx))
      .on_mouse_down_out((_e, cx) => this.cancel(cx))
      .on_hover((on, cx) => { if (!on) this.cancel(cx); })
      .on_scroll_wheel((e) => this.wheel(e))
      .child(scroller)
      .when(!wrap && s.buttons.new_tab, (el) => el.child(plus))
      .child(h_flex().h(TAB_HEIGHT).flex_none().items_center().gap(3)
        .when(s.buttons.all_tabs && all.length >= ALL_TABS_FROM, (el) => el.child(listButton("all", "layers", String(all.length))))
        .when(away > 0, (el) => el.child(listButton("away", "archive", `${away} away`)))
        .when(enabled.includes("files"), (el) => el.child(panelIcon))
        .when(enabled.includes("changes"), (el) => el.child(panelButton("changes", "Changes", "changes")))
        .when(Boolean(w?.buttons), (el) => el.children(this.windowButtons(w))));
    const ghost = this.preview(t);
    return ghost ? bar.child(ghost) : bar;
  }

  // Windows and Linux draw their own window controls.
  windowButtons(w) {
    const windows = w.platform === "windows";
    return [
      this.button("minimize", windows ? Icon("win-min", 16) : "−", "Minimize", () => run("window.minimize")),
      this.button("maximize", windows ? Icon(w.maximized ? "win-restore" : "win-max", 16) : "□", "Maximize", () => run("window.maximize")),
      this.button("close-window", Icon("close", 13), "Close window", () => run("window.close")),
    ];
  }
}

Object.assign(Bar.prototype, nameMethods, editorMethods, reopenMethods);
