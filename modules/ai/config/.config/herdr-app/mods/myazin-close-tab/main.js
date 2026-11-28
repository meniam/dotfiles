// Asks before closing the focused tab. Bound to cmd-shift-w in keys.json via mod.open:myazin-close-tab.
// Enter or Confirm closes it, Esc or Cancel keeps it.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, theme, focused, spaces } from "herdr";

export default class CloseTab extends View {
  init(_props, cx) {
    const f = focused();
    this.tab = f?.tab ?? null;
    const space = spaces().find((s) => s.id === f?.space);
    this.name = space?.tabs.find((t) => t.id === this.tab)?.name ?? "";
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  yes() {
    closeOverlay(props().overlay);
    if (this.tab) run("tab.close", { id: this.tab });
  }

  render(cx) {
    const t = theme();
    const button = (id, label, bg, fg, onClick) =>
      h_flex().id(id).h(32).px(14).items_center().rounded(8).border_1().border_color(id === "no" ? t.input : bg).bg(bg).text_color(fg).cursor_pointer().hover((s) => s.opacity(0.88)).on_click(onClick).child(label);
    return v_flex()
      .id("myazin-close-tab")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "enter") this.yes();
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.stop_propagation();
      })
      .size_full()
      .min_h(0)
      .p(18)
      .gap(12)
      .rounded(8)
      .bg(t.popover)
      .text_size(13)
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child("Close tab?")).child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().flex_1().min_h(0).truncate().text_color(t.muted).child(this.name ? `«${this.name}» and its terminals will end.` : "Its terminals will end."))
      .child(
        h_flex()
          .justify_end()
          .gap(8)
          .text_size(12)
          .child(button("no", "Cancel", t.raised, t.foreground, () => closeOverlay(props().overlay)))
          .child(button("yes", "Close", t.solid, t.solid_foreground, () => this.yes())),
      );
  }
}
