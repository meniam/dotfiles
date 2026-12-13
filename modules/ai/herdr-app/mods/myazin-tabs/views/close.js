// Asks before closing a tab: the focused one from mod.open:myazin-tabs (cmd-shift-w in keys.json),
// or the one whose × was pressed.
// Enter or Close closes it, Esc or Cancel keeps it. With close.confirm off it closes at once.

import { displayNames } from "../privacy.js";
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, theme, focused, spaces } from "herdr";
import { loadSettings } from "../settings.js";
import { DEFAULT_SETTINGS } from "../defaults.js";

export class CloseTab {
  init(_props, cx) {
    // The bar's × names its tab; mod.open (cmd-shift-w) means the focused one.
    this.tab = props().tab ?? focused()?.tab ?? null;
    this.name = spaces().flatMap((s) => s.tabs ?? []).find((t) => t.id === this.tab)?.name ?? "";
    this.handle = cx.focus_handle();
    this.handle.focus();
    // Nothing shows until the settings say whether to ask: no flash when it closes at once.
    this.ready = false;
    cx.spawn(async (cx) => {
      const { settings } = await loadSettings("myazin-tabs", DEFAULT_SETTINGS);
      if (!settings.close.confirm) return this.yes();
      this.ready = true;
      cx.notify();
    });
  }

  yes() {
    closeOverlay(props().overlay);
    if (this.tab) run("tab.close", { id: this.tab });
  }

  render() {
    const t = theme();
    if (!this.ready) return div().id("myazin-tabs-close").track_focus(this.handle).size_full();
    const button = (id, label, bg, fg, onClick) =>
      h_flex().id(id).h(32).px(14).items_center().rounded(6).border_1().border_color(id === "no" ? t.input : bg).bg(bg).text_color(fg).cursor_pointer().hover((s) => s.opacity(0.88)).on_click(onClick).child(label);
    return v_flex()
      .id("myazin-tabs-close")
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
      .rounded(7)
      .bg(t.popover)
      .text_size(13)
      .child(h_flex().items_center().child(div().flex_1().text_size(13).font_semibold().text_color(t.foreground).child("Close tab?")).child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().flex_1().min_h(0).truncate().text_color(t.muted).child(this.name ? `«${displayNames().tab(this.name)}» and its terminals will end.` : "Its terminals will end."))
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
