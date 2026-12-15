// A list of the shown space's tabs, opened from the bar: "all" (the all-tabs button, from six tabs)
// or "away" (the settled ones, behind "N away"). Click or Enter shows a tab, which also brings a
// settled one back; ↑ ↓ move, Esc closes. "closed": the tabs closed last, newest first; picking one
// reopens it (actions/reopen.js, run by the bar).

import { displayNames } from "../privacy.js";
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, panes, run, props, closeOverlay, theme, shared } from "herdr";
import { TEXT, TabIcon, StatusMark, panesByTab, iconSources, activeFill } from "./ui.js";
import { loadClosed, describe, CLOSED_KEY } from "../actions/closed.js";

// How long ago, as a person says it.
function ago(ms) {
  const min = Math.floor(ms / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  return h < 24 ? `${h} h ago` : `${Math.floor(h / 24)} d ago`;
}

export class TabList {
  init(_props, cx) {
    this.cursor = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  rows() {
    const { list, space } = props();
    if (list === "closed") return loadClosed(shared(CLOSED_KEY));
    const tabs = spaces().find((s) => s.id === space)?.tabs ?? [];
    return list === "away" ? tabs.filter((tab) => tab.settled) : tabs;
  }

  pick(tab, i) {
    closeOverlay(props().overlay);
    if (props().list === "closed") run(`myazin-tabs.reopen:${i}`);
    else run("tab.select", { id: tab.id });
  }

  render() {
    const t = theme();
    const away = props().list === "away";
    const closed = props().list === "closed";
    const names = displayNames();
    const rows = this.rows();
    const byTab = panesByTab(panes());
    const sources = iconSources();
    if (this.cursor === null) this.cursor = closed ? 0 : Math.max(0, rows.findIndex((tab) => tab.active));
    const cursor = Math.min(this.cursor, rows.length - 1);
    const closedRow = (entry, i) => h_flex().id(`row-${entry.id}`).h(24).px(8).gap(9).flex_none().items_center().rounded(7).cursor_pointer()
      .bg(i === cursor ? activeFill(t) : t.popover).hover((s) => s.bg(activeFill(t)))
      .on_click(() => this.pick(entry, i))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(names.tab(entry.name)))
      .child(div().flex_none().max_w(120).truncate().text_size(11).text_color(t.muted).child(describe(entry)))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(ago(Date.now() - entry.closedAt)));
    const row = (tab, i) => {
      const icon = TabIcon(byTab.get(tab.id) ?? [], t, sources);
      const mark = StatusMark(tab.status, t);
      const when = tab.settled ? (tab.settled_at ? ago(Date.now() - tab.settled_at) : "away") : "";
      return h_flex().id(`row-${tab.id}`).h(24).px(8).gap(9).flex_none().items_center().rounded(7).cursor_pointer()
        .bg(i === cursor ? activeFill(t) : t.popover).hover((s) => s.bg(activeFill(t)))
        .on_click(() => this.pick(tab, i))
        .when(Boolean(icon), (el) => el.child(icon))
        .child(div().flex_1().min_w(0).truncate().text_color(tab.settled && !away ? t.muted : t.foreground).child(names.tab(tab.name, byTab.get(tab.id)?.[0]?.program?.name)))
        .when(Boolean(mark), (el) => el.child(mark))
        .when(Boolean(when), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(when)));
    };
    return v_flex()
      .id("myazin-tabs-list")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        const n = rows.length;
        if ((e.key === "up" || e.key === "down") && n) this.cursor = (cursor + (e.key === "down" ? 1 : -1) + n) % n;
        else if (e.key === "enter") { if (rows[cursor]) this.pick(rows[cursor], cursor); }
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .size_full()
      .min_h(0)
      .p(5)
      .gap(1)
      .bg(t.popover)
      .text_size(TEXT.list)
      .text_color(t.foreground)
      .child(div().px(8).pt(3).pb(4).text_size(11).font_semibold().text_color(t.dim)
        .child(`${closed ? "Recently closed" : away ? "Settled" : "All tabs"} · ${rows.length}`))
      .child(v_flex().id("rows").flex_1().min_h(0).gap(1).overflow_y_scroll().children(rows.map(closed ? closedRow : row)));
  }
}
