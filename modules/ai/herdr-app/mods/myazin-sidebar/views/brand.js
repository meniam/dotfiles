// The sidebar's first line: the ram face @^_^@ of the app icon, the palette (search) and the button that
// folds the sidebar to a rail and back. Taken from Herdr's workspace-chrome 0.1.18 header,
// by way of myazin-chrome. Give its block window_drag, so the window moves by it.
import { div, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { theme, run, window } from "herdr";
import { narrow, resizeSidebar, toggleSidebar } from "./find-node.js";
import { Icon } from "./ui.js";

export class Brand {
  init() {}

  button(id, label, icon, action, t) {
    return div()
      .id(id)
      .size(26)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(6)
      .text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(label)
      .tooltip(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(action)
      .child(Icon(icon, 15));
  }

  render() {
    const t = theme();
    const collapsed = narrow(this);
    const macos = window()?.platform === "macos";
    return h_flex()
      .id("myazin-sidebar-brand")
      .on_size_change((size, cx) => resizeSidebar(this, size, cx))
      .size_full()
      .bg(t.chrome)
      .pl(collapsed ? 6 : 14)
      .pr(10)
      .gap(4)
      .items_center()
      .text_size(13)
      // On macOS the traffic lights sit at the left of this line.
      .when(macos && !window()?.fullscreen && !collapsed, (el) => el.pl(76))
      .when(!collapsed, (el) =>
        el
          .child(
            // The ram face of the app icon on a transparent ground, drawn by build/ram-face.py.
            h_flex()
              .flex_1()
              .items_center()
              .child(image("mods/myazin-sidebar/icons/ram-face.png").w(47).h(12)),
          )
          .child(this.button("search", "Search", "search", () => run("mod.open", { name: "picker" }), t)),
      )
      // On the macOS rail the traffic lights fill the line; the agents list's » unfolds it.
      .when(!(collapsed && macos), (el) => el.child(this.button("sidebar-toggle", "Fold sidebar", "sidebar", toggleSidebar, t)));
  }
}
