// Cmd+Shift+Enter outside a terminal: show the Files/Changes panel alone
// across the work area, or bring the panes back. With the panel closed it
// zooms the focused pane, as the default binding does.
import { View, div } from "gpui-kit";
import { run, layout, nextCommand } from "herdr";

function find(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const c of node.children ?? []) { const n = find(c, id); if (n) return n; }
  return null;
}

export default class PanelZoom extends View {
  init(_props, cx) {
    this.px = 368;
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "toggle") this.toggle();
        cx.notify();
      }
    });
  }

  toggle() {
    const root = layout(), main = find(root, "main"), panel = find(root, "panel");
    if (!main || !panel) return run("pane.zoom");
    if (main.hidden) {
      run("layout.resize", { id: "panel", px: this.px });
      run("layout.show", { id: "main" });
    } else if (panel.hidden) {
      run("pane.zoom");
    } else {
      if (typeof panel.size?.px === "number") this.px = panel.size.px;
      run("layout.hide", { id: "main" });
      run("layout.resize", { id: "panel", weight: 1 });
    }
  }

  render() { return div(); }
}
