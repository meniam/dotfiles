// The sidebar's last line: Settings, Myazin's Settings and Add machine as icons. Herdr's
// own footer gives each a labelled row, which costs twice the height. Myazin's Settings
// opens myazin-settings, and shows only when that mod is installed. On the rail the buttons
// stack, and the block (id sidebar-footer) grows to hold them.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, run, updates, readTextFile, appHome, layout } from "herdr";
import { Icon, SIZE } from "./ui.js";
import { findNode, narrow, resizeSidebar } from "./find-node.js";

const ROW = 37;

export class Footer {
  init(_given, cx) {
    this.hasConfig = false;
    // shortcut: checked once, so installing myazin-settings shows the button after the next reload.
    readTextFile(`${appHome()}/mods/myazin-settings/mod.json`)
      .then((raw) => {
        this.hasConfig = raw !== null;
        if (this.hasConfig && this.width != null) this.fit();
        cx?.notify();
      })
      .catch(() => {});
  }

  resized(size, cx) {
    resizeSidebar(this, size, cx);
    this.fit();
  }

  // Stacked: 28 px a button, 2 between, 4 above and 8 below.
  fit() {
    const n = this.hasConfig ? 3 : 2;
    const want = narrow(this) ? 4 + n * SIZE.row + (n - 1) * 2 + 8 : ROW;
    const footer = findNode(layout(), "sidebar-footer");
    if (footer && footer.size?.px !== want) run("layout.resize", { id: "sidebar-footer", px: want });
  }

  button(id, label, action, t, icons) {
    return h_flex()
      .id(id)
      .h(SIZE.icon)
      .px(6)
      .gap(3)
      .flex_none()
      .items_center()
      .rounded(6)
      .text_color(t.muted)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(label)
      .tooltip(label)
      .on_click(action)
      .children(icons);
  }

  render() {
    const t = theme();
    const ready = updates().app.ready;
    const updateDot = ready ? [div().size(6).rounded_full().bg(t.accent)] : [];
    if (narrow(this)) {
      const stacked = (el) => el.w(32).h(SIZE.row).justify_center().relative();
      return v_flex()
        .id("sidebar-footer")
        .on_size_change((size, cx) => this.resized(size, cx))
        .size_full()
        .pt(4)
        .pb(8)
        .gap(2)
        .items_center()
        .bg(t.chrome)
        .border_t(1)
        .border_color(t.border)
        .child(
          stacked(this.button("settings", ready ? "Settings \u00b7 an update is ready" : "Settings", () => run("app.settings"), t, [Icon("settings")]))
            .when(ready, (el) => el.child(div().absolute().top(5).right(6).size(6).rounded_full().bg(t.accent))),
        )
        .when(this.hasConfig, (el) =>
          el.child(stacked(this.button("mod-settings", "Myazin's Settings", () => run("mod.open", { name: "myazin-settings" }), t, [Icon("sliders")]))),
        )
        .child(stacked(this.button("machine", "Add machine", () => run("mod.open", { name: "machine-add" }), t, [Icon("plus")])));
    }
    return h_flex()
      .id("sidebar-footer")
      .on_size_change((size, cx) => this.resized(size, cx))
      .size_full()
      .px(8)
      .gap(2)
      .items_center()
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .child(
        this.button("settings", "Settings", () => run("app.settings"), t, [
          Icon("settings"),
          ...updateDot,
        ]),
      )
      .when(this.hasConfig, (el) =>
        el.child(
          this.button("mod-settings", "Myazin's Settings", () => run("mod.open", { name: "myazin-settings" }), t, [
            Icon("sliders"),
          ]),
        ),
      )
      // The gap that puts Add machine at the right end of the line.
      .child(div().flex_1())
      .child(
        this.button("machine", "Add machine", () => run("mod.open", { name: "machine-add" }), t, [
          Icon("plus", 12),
          Icon("server"),
        ]),
      );
  }
}
