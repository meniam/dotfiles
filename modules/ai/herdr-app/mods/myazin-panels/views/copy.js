// Copy mode (view "copy", props { terminal }): a small popup takes the keyboard while a
// selection grows in the terminal. It starts at the cursor; arrows or hjkl move its moving
// end, v / w / V start again there by cell, word or line, y or Enter copies, Esc or q leaves.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { props, theme, run, terminals, notify, closeOverlay } from "herdr";

const MOVES = {
  left: "left", right: "right", up: "up", down: "down",
  h: "left", l: "right", k: "up", j: "down",
  pageup: "page_up", pagedown: "page_down", home: "line_start", end: "line_end",
  "0": "line_start", $: "line_end", g: "home", G: "end",
};

export class CopyMode {
  init(_given, cx) {
    this.terminal = props().terminal;
    this.handle = cx.focus_handle();
    this.handle.focus();
    run("terminal.select", { terminal: this.terminal, at: "cursor", mode: "cell" });
  }

  selection() {
    return terminals().find((x) => x.address === this.terminal)?.selection ?? null;
  }

  leave() {
    closeOverlay(props().overlay);
  }

  key(e, cx) {
    const terminal = this.terminal;
    const ch = e.key_char ?? e.key;
    const dir = e.modifiers?.control ? null : MOVES[ch] ?? MOVES[e.key];
    if (dir) run("terminal.adjust_selection", { terminal, direction: dir });
    else if (ch === "v" || ch === "w" || ch === "V") {
      run("terminal.select", { terminal, at: this.selection()?.end ?? "cursor", mode: ch === "w" ? "word" : ch === "V" ? "line" : "cell" });
    } else if (ch === "y" || e.key === "enter") {
      run("terminal.copy");
      run("terminal.clear_selection", { terminal });
      notify({ title: "Copied", level: "success", timeout: 1500 });
      this.leave();
    } else if (e.key === "escape" || ch === "q") {
      run("terminal.clear_selection", { terminal });
      this.leave();
    } else return;
    cx.stop_propagation();
    cx.notify();
  }

  render() {
    const t = theme();
    const sel = this.selection();
    const rows = sel ? Math.abs(sel.end.row - sel.start.row) + 1 : 0;
    const hint = (keys, what) =>
      h_flex()
        .gap(8)
        .child(div().w(84).flex_none().font_family("JetBrains Mono").text_size(11).text_color(t.foreground).child(keys))
        .child(div().text_size(11.5).text_color(t.dim).child(what));
    return v_flex()
      .id("copy-mode")
      .track_focus(this.handle)
      .size_full()
      .p(10)
      .gap(4)
      .bg(t.popover)
      .on_key_down((e, cx) => this.key(e, cx))
      .on_mouse_down("left", () => this.handle.focus())
      .child(
        h_flex()
          .gap(7)
          .mb(2)
          .items_center()
          .child(svg("mods/myazin-panels/icons/copy.svg").size(14).text_color(t.accent))
          .child(div().font_semibold().text_size(12.5).text_color(t.foreground).child("Copy mode"))
          .child(div().flex_1())
          .child(div().text_size(11).text_color(t.dim).child(sel ? `${rows} line${rows === 1 ? "" : "s"}` : "no selection")),
      )
      .child(hint("←↑↓→ hjkl", "move the end"))
      .child(hint("0 $  g G", "line start, end; top, bottom"))
      .child(hint("v  w  V", "start here: cell, word, line"))
      .child(hint("y  Enter", "copy and leave"))
      .child(hint("Esc  q", "leave"));
  }
}
