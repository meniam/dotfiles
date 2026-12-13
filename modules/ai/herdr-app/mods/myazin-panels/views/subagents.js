// A conversation's sub-agents: the popup the header's bot count opens (view "subagents",
// props { source: { kind, log, id, dir } }), and one sub-agent's task and replies in a window
// (view "subagent", props { jsonl, kind, title, type }). Claude Code and Codex have them.
import { displayNames } from "../privacy.js";
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { props, theme, openOverlay, closeOverlay } from "herdr";
import { subagentsOf, transcriptOf, ago } from "./agent.js";

const ICON = (name) => `mods/myazin-panels/icons/${name}.svg`;
const ROW = 31;
// A popup is as tall as it is told: a title row and up to eleven rows.
export const listHeight = (n) => 46 + Math.min(11 * ROW, ROW * Math.max(1, n));

export function openPage(x) {
  openOverlay({
    kind: "window",
    key: `myazin-panels:subagent:${x.id}`,
    mod: "myazin-panels",
    width: 760,
    height: 560,
    props: { view: "subagent", jsonl: x.jsonl, kind: x.kind, title: x.description || x.type, type: x.type },
  });
}

export class SubagentList {
  init(_given, cx) {
    this.list = null;
    const load = (cx) => {
      if (this.loading) return;
      this.loading = true;
      cx.spawn(async (cx) => {
        try {
          this.list = await subagentsOf(props().source);
          cx.notify();
        } finally {
          this.loading = false;
        }
      });
    };
    load(cx);
    cx.timer.every(3000, load);
  }

  render() {
    const t = theme();
    const list = this.list ?? [];
    const running = list.filter((x) => x.running).length;
    const row = (x) =>
      h_flex()
        .id(`sub-${x.id}`)
        .h(ROW - 1)
        .px(8)
        .gap(8)
        .flex_none()
        .items_center()
        .rounded(6)
        .cursor_pointer()
        .text_color(x.running ? t.foreground : t.muted)
        .hover((s) => s.bg(activeFill(t)))
        .on_click(() => {
          openPage(x);
          closeOverlay(props().overlay);
        })
        .child(
          x.running
            ? svg(ICON("spinner")).size(11).flex_none().text_color(t.working).spin(900)
            : svg(ICON("check")).size(11).flex_none().text_color(t.dim),
        )
        .child(div().flex_1().min_w(0).truncate().child(displayNames().name(x.description) || x.type))
        .child(div().flex_none().max_w(110).truncate().px(6).py(1).rounded(4).bg(t.raised).text_size(10).text_color(t.dim).child(x.type))
        .child(div().flex_none().w(30).text_right().text_size(11).text_color(t.dim).child(ago(Date.now() - x.at)));
    return v_flex()
      .size_full()
      .p(6)
      .gap(1)
      .bg(t.popover)
      .text_size(12)
      .text_color(t.foreground)
      .child(
        h_flex()
          .h(28)
          .px(8)
          .gap(6)
          .flex_none()
          .items_center()
          .text_size(11)
          .font_semibold()
          .text_color(t.dim)
          .child(`Sub-agents · ${list.length}`)
          .when(running > 0, (el) => el.child(div().text_color(t.working).child(`${running} running`))),
      )
      .when(Boolean(this.list) && !list.length, (el) => el.child(div().px(8).py(6).text_color(t.dim).child("None in this conversation yet")))
      .child(v_flex().id("subs").h(Math.min(11 * ROW, ROW * list.length)).flex_none().overflow_y_scrollbar().gap(1).children(list.map(row)));
  }
}

export class SubagentPage {
  init(_given, cx) {
    this.page = null;
    cx.spawn(async (cx) => {
      this.page = await transcriptOf(props().jsonl, props().kind);
      cx.notify();
    });
  }

  render() {
    const t = theme();
    const p = props();
    const block = (label, text, i) =>
      v_flex()
        .id(`para-${i}`)
        .gap(4)
        .child(div().text_size(10).font_semibold().text_color(t.dim).child(label))
        .child(div().text_size(12.8).text_color(t.foreground).child(text));
    const page = this.page;
    return v_flex()
      .size_full()
      .bg(t.popover)
      .child(
        h_flex()
          .h(34)
          .px(12)
          .gap(8)
          .flex_none()
          .items_center()
          .border_b_1()
          .border_color(t.border)
          .child(svg(ICON("bot")).size(14).flex_none().text_color(t.dim))
          .child(div().flex_1().min_w(0).truncate().font_semibold().text_size(12.8).text_color(t.foreground).child(displayNames().name(p.title) ?? "Sub-agent"))
          .child(div().flex_none().px(6).py(1).rounded(4).bg(t.raised).text_size(10).text_color(t.dim).child(p.type ?? ""))
          .child(
            div()
              .id("close")
              .flex_none()
              .p(4)
              .rounded(6)
              .text_color(t.dim)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => {
                cx.stop_propagation();
                closeOverlay(p.overlay);
              })
              .child(svg(ICON("close")).size(14)),
          ),
      )
      .child(
        v_flex()
          .id("page")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .p(14)
          .gap(14)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .when(!page, (el) => el.child(div().text_color(t.dim).child("Reading…")))
          .when(Boolean(page), (el) =>
            el
              .child(block("TASK", page.task || "—", 0))
              .children(page.replies.map((r, i) => block(i === page.replies.length - 1 ? "LAST REPLY" : "REPLY", r, i + 1))),
          ),
      );
  }
}

// The fill of an active, selected or highlighted item: lavender, Catppuccin's (Mocha on a
// dark background, Latte on a light one), see-through so text stays readable. The same in
// every Myazin mod (activeFill in their ui.js).
export function activeFill(t) {
  const hex = /^#([0-9a-f]{6})/i.exec(t.background ?? "")?.[1] ?? "000000";
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 128 ? "#7287fd33" : "#b4befe2e";
}
