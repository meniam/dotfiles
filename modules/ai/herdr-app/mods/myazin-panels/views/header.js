// A pane's header, for layouts that frame their panes:
//   { "tab": "active", "pane": { "header": { "content": { "mod": "myazin-panels" } } } }
// Left: the program's icon, the agent's name or the terminal's title, the folder, the
// branch, and where a copy came from (fork of, side chat of). Right: for Claude Code, Codex,
// Pi and Qwen Code, the conversation's name (a click copies its session id), the context
// used and (Claude Code, Codex) its sub-agents; then "Bottom" while scrolled into history, the agent's status, and buttons:
// brief, side chat, fork, copy mode, split, zoom, close. Each part has a setting.
// Props from the app: { pane, terminal }. Click: focus the pane.
// Keys (keys.json): myazin-panels.fork / .side / .brief / .subagents / .copy act on the
// focused pane's header. Was the mod myazin-pane-dim, cloned from Herdr's pane 0.1.16.

import { displayNames } from "../privacy.js";
import { div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, panes, props, run, theme, home, layout, settings as appSettings, nextCommand, openOverlay, notify } from "herdr";
import { loadSettings, duration } from "../settings.js";
import { DEFAULT_SETTINGS } from "../defaults.js";
import { sessionOf, contextOf, subagentsOf, hasSubagents, subagentSource, labelsOf, originOf, formatTokens, copyConversation, askBrief } from "./agent.js";
import { listHeight } from "./subagents.js";

const ICON = (name) => `mods/myazin-panels/icons/${name}.svg`;
const SUBAGENTS_EVERY = 15000;

// Match the first visible tab frame, including the active child of a stack.
function paneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab && node.content.pane) return node.content.pane;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter((child) => !child.hidden);
    children = [visible.find((child) => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) {
    const frame = paneFrame(child);
    if (frame) return frame;
  }
  return null;
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

export class Header {
  init(_given, cx) {
    this.hovered = false;
    this.width = Infinity;
    this.settings = DEFAULT_SETTINGS.header;
    this.agent = DEFAULT_SETTINGS.agent;
    this.session = null;
    this.key = null;
    this.context = null;
    this.subs = { total: 0, running: 0 };
    this.subsAt = 0;
    this.copiedUntil = 0;
    if (checking()) return;
    cx.spawn(async (cx) => {
      const { settings } = await loadSettings("myazin-panels", DEFAULT_SETTINGS);
      this.settings = settings.header;
      this.agent = settings.agent;
      cx.notify();
      if (!this.agent.enabled) return;
      this.refresh(cx);
      cx.timer.every(duration(this.agent.refresh, 5000), (cx) => this.refresh(cx));
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (this.me()?.focused) this.command(command, cx);
        cx.notify();
      }
    });
  }

  me() {
    const pane = props()?.pane;
    return panes().find((p) => p.pane === pane);
  }

  // The conversation and its readings; only what a setting shows is read.
  refresh(cx) {
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      try {
        const a = this.agent;
        const terminal = props()?.terminal;
        const s = terminal && this.me()?.program?.agent ? await sessionOf(terminal, a) : null;
        const key = s && `${s.kind}:${s.id}`;
        if (key !== this.key) Object.assign(this, { key, context: null, subs: { total: 0, running: 0 }, subsAt: 0 });
        this.session = s;
        if (s?.log && a.context_meter) this.context = (await contextOf(s, a)) ?? this.context;
        if (s?.log && a.subagents && hasSubagents(s) && Date.now() - this.subsAt > SUBAGENTS_EVERY) {
          const list = await subagentsOf(subagentSource(s, a));
          this.subs = { total: list.length, running: list.filter((x) => x.running).length };
          this.subsAt = Date.now();
        }
        cx.notify();
      } finally {
        this.refreshing = false;
      }
    });
  }

  command(command, cx) {
    const a = this.agent, s = this.session, me = this.me();
    if (command === "copy") return this.settings.copy_mode && this.openCopyMode();
    if (!a.enabled || !s) return;
    if (command === "fork" && a.fork) cx.spawn(async () => copyConversation("fork", s, me, a));
    if (command === "side" && a.side_chat) cx.spawn(async () => copyConversation("side", s, me, a));
    if (command === "brief" && a.brief) this.brief();
    if (command === "subagents" && a.subagents) this.openSubagents();
  }

  mainOf() {
    return labelsOf(props()?.terminal)["herdr.sidechat.of"] ?? null;
  }

  brief() {
    const main = this.mainOf();
    if (!main || !this.session) return;
    askBrief(this.session, main);
    notify({ title: "Asked the side chat for a brief", level: "info", timeout: 2500 });
  }

  openSubagents() {
    const s = this.session;
    if (!s?.log || !hasSubagents(s)) return;
    openOverlay({ mod: "myazin-panels", kind: "popup", width: 400, height: listHeight(this.subs.total), props: { view: "subagents", source: subagentSource(s, this.agent) } });
  }

  openCopyMode() {
    const terminal = this.me()?.terminal;
    if (terminal) openOverlay({ mod: "myazin-panels", kind: "popup", width: 300, height: 154, props: { view: "copy", terminal } });
  }

  button(t, id, name, tip, action) {
    return div()
      .id(id)
      .flex_none()
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        action(cx);
      })
      .child(svg(ICON(name)).size(14));
  }

  sessionChip(t, s, pane, names) {
    const copied = Date.now() < this.copiedUntil;
    return h_flex()
      .id(`ph-session-${pane}`)
      .flex_none()
      .max_w(180)
      .h(18)
      .px(7)
      .gap(5)
      .items_center()
      .rounded(4)
      .border_1()
      .border_color("#00000000")
      .bg(t.raised)
      .cursor_pointer()
      .font_family("JetBrains Mono")
      .text_size(10)
      .tooltip(names.hidden ? "Copy the session id" : `Copy the session id ${s.id}`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        cx.write_to_clipboard(s.id);
        this.copiedUntil = Date.now() + 1500;
        cx.notify();
        cx.timer.after(1600, (cx) => cx.notify());
      })
      .child(div().min_w(0).truncate().text_color(copied ? t.done : t.muted).child(copied ? "copied" : names.name(s.name ?? s.id.slice(0, 8))));
  }

  meter(t, pane) {
    const a = this.agent, used = this.context.used;
    // The model's window when the agent or a model list knows it, else the setting.
    const size = this.context.window || a.context_window;
    const pct = size > 0 ? (100 * used) / size : 0;
    return h_flex()
      .id(`ph-ctx-${pane}`)
      .flex_none()
      .gap(5)
      .items_center()
      .font_family("JetBrains Mono")
      .text_size(10)
      .text_color(t.dim)
      .tooltip(`Context: ${formatTokens(used)} of ${formatTokens(size)} (${Math.round(pct)}%)`)
      .child(div().w(28).h(4).rounded_full().bg(t.border).child(div().h(4).rounded_full().bg(pct >= a.context_warn ? t.blocked : t.muted).w(Math.min(1, pct / 100) * 28)))
      .child(formatTokens(used));
  }

  render() {
    const t = theme();
    const s = this.settings, a = this.agent;
    const p = this.me();
    if (!p) return div();
    const names = displayNames();
    const name = p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
    const st = p.status;
    const pane = p.pane;
    const frame = paneFrame(layout());
    const bottom = frame?.header?.position === "bottom";
    const track = (el) =>
      el
        .on_hover((hovered, cx) => {
          this.hovered = hovered;
          cx.notify();
        })
        .on_size_change((size, cx) => {
          const width = size.width / (appSettings()?.zoom || 1);
          if (Math.abs(width - this.width) >= 1) {
            this.width = width;
            cx.notify();
          }
        });
    // With reveal: "hover" Herdr leaves the header on the pane the pointer was on last, so the
    // strip stays empty and transparent until the pointer is on the strip itself.
    if (frame?.header?.reveal === "hover" && !this.hovered) return track(div().id(`pane-head-${pane}`).size_full());

    const session = a.enabled ? this.session : null;
    const wide = this.width >= 520, roomy = this.width >= 640;
    // The buttons: "hover" under the pointer only, "show" always, "hide" never.
    const tools = s.buttons === "show" || (s.buttons === "hover" && this.hovered);
    const pic = icon(p.program, 14, t.dim);
    const labels = (wide && s.show_origin) || (tools && session && a.brief) ? labelsOf(p.terminal) : {};
    const origin = wide && s.show_origin ? originOf(labels) : null;
    const agentTools = tools && session && (a.fork || a.side_chat || (a.brief && labels["herdr.sidechat.of"]));
    // An inactive pane: its header on the darker chrome and faded.
    const dimmed = s.dim_inactive && !p.focused;
    const sep = () => div().w(1).h(14).mx(2).flex_none().bg(t.border);
    return track(h_flex().id(`pane-head-${pane}`))
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .bg(dimmed ? t.chrome : t.background)
      .opacity(dimmed ? s.dim_opacity : 1)
      .when(bottom, (el) => el.border_t(1))
      .when(!bottom, (el) => el.border_b(1))
      .border_color(t.border)
      .text_size(12)
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(s.name_width).font_medium().text_color(t.foreground).child(names.tab(name, p.program?.name)))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(s.show_folder ? names.name(names.hidden ? folder(p.cwd).split("/").pop() : folder(p.cwd)) : ""))
      .when(s.show_branch && wide && Boolean(p.branch), (el) =>
        el.child(
          h_flex()
            .flex_none()
            .max_w(170)
            .h(18)
            .px(6)
            .gap(4)
            .items_center()
            .rounded(4)
            .bg(t.raised)
            .text_color(t.muted)
            .child(svg(ICON("branch")).size(11).flex_none())
            .child(div().truncate().font_family("JetBrains Mono").text_size(10).child(names.branch(p.branch))),
        ),
      )
      .when(wide && Boolean(origin), (el) => el.child(div().flex_none().max_w(220).truncate().text_size(11).text_color(t.dim).child(names.name(origin))))
      .when(Boolean(session) && a.session_chip, (el) => el.child(this.sessionChip(t, session, pane, names)))
      .when(Boolean(session) && a.context_meter && roomy && this.context != null, (el) => el.child(this.meter(t, pane)))
      .when(Boolean(session) && a.subagents && hasSubagents(session) && this.subs.total > 0, (el) =>
        el.child(
          h_flex()
            .id(`ph-subs-${pane}`)
            .flex_none()
            .h(18)
            .px(5)
            .gap(4)
            .items_center()
            .rounded(4)
            .cursor_pointer()
            .text_size(11)
            .text_color(this.subs.running ? t.working : t.dim)
            .hover((x) => x.bg(t.hover).text_color(t.foreground))
            .tooltip("Sub-agents")
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => {
              cx.stop_propagation();
              this.openSubagents();
            })
            .child(svg(ICON("bot")).size(13).flex_none())
            .child(this.subs.running ? `${this.subs.running}/${this.subs.total}` : String(this.subs.total)),
        ),
      )
      // Scrolled up into the history: back to the live screen.
      .when(s.jump_to_bottom && (p.scroll?.from_bottom ?? 0) > 0, (el) =>
        el.child(
          h_flex()
            .id(`ph-bottom-${pane}`)
            .flex_none()
            .h(18)
            .px(6)
            .gap(4)
            .items_center()
            .rounded(4)
            .cursor_pointer()
            .bg(t.raised)
            .text_size(11)
            .text_color(t.muted)
            .hover((x) => x.bg(t.hover).text_color(t.foreground))
            .tooltip("Jump to the bottom")
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => {
              cx.stop_propagation();
              run("terminal.scroll", { to: "bottom", terminal: p.terminal });
            })
            .child(svg(ICON("to-bottom")).size(12).flex_none())
            .when(wide, (x) => x.child("Bottom")),
        ),
      )
      .when(st === "working", (el) => el.child(svg(ICON("spinner")).size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", (el) =>
        el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(4).bg(t.blocked + "26").text_size(10).font_semibold().text_color(t.blocked).child("Needs you")),
      )
      .when(st === "done", (el) => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(Boolean(agentTools), (el) =>
        el
          .child(sep())
          .when(a.brief && Boolean(labels["herdr.sidechat.of"]), (x) => x.child(this.button(t, `ph-brief-${pane}`, "send", "Send a brief to the main conversation", () => this.brief())))
          .when(a.side_chat, (x) => x.child(this.button(t, `ph-side-${pane}`, "side", "Side chat", (cx) => cx.spawn(async () => copyConversation("side", session, p, a)))))
          .when(a.fork, (x) => x.child(this.button(t, `ph-fork-${pane}`, "fork", "Fork into a new tab", (cx) => cx.spawn(async () => copyConversation("fork", session, p, a))))),
      )
      .when(Boolean(tools), (el) =>
        el
          .child(sep())
          .when(s.copy_mode && Boolean(p.terminal), (x) =>
            x.child(
              this.button(t, `ph-copy-${pane}`, "copy", "Copy mode", () => {
                run("pane.focus", { pane });
                this.openCopyMode();
              }),
            ),
          )
          .child(this.button(t, `ph-r-${pane}`, "split-right", "Split right", () => run("pane.split", { direction: "right", pane })))
          .child(this.button(t, `ph-d-${pane}`, "split-down", "Split down", () => run("pane.split", { direction: "down", pane })))
          .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", p.zoomed ? "Unzoom" : "Zoom", () => run("pane.zoom", { pane })))
          .child(this.button(t, `ph-x-${pane}`, "close", "Close the pane", () => run("pane.close", { pane }))),
      );
  }
}
