// Cmd+Shift+Enter outside a terminal: show the Files/Changes panel alone across the work
// area, or bring the panes back. With the panel closed it zooms the focused pane, as the
// default binding does. Was the mod myazin-panel-zoom.
import { div } from "gpui-kit";
import { run, layout, nextCommand } from "herdr";
import { loadSettings } from "../settings.js";
import { DEFAULT_SETTINGS } from "../defaults.js";

function find(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const c of node.children ?? []) {
    const n = find(c, id);
    if (n) return n;
  }
  return null;
}

// What the work area shows: { main, panel } hidden flags and the panel's width in px.
// layout() read outside render lacks the hidden flags (the tab bar mod works around it the same way),
// so render records them and the toggle acts on that record.
function workArea(root) {
  const main = find(root, "main"), panel = find(root, "panel");
  if (!main || !panel) return null;
  return { main: Boolean(main.hidden), panel: Boolean(panel.hidden), px: panel.size?.px };
}

export class Zoom {
  init(_given, cx) {
    // The panel's width to come back to; the width it had before zooming wins.
    this.px = DEFAULT_SETTINGS.zoom.panel_width;
    this.remembered = false;
    this.seen = null;
    cx.spawn(async () => {
      const { settings, problems } = await loadSettings("myazin-panels", DEFAULT_SETTINGS);
      for (const problem of problems) console.warn(`myazin-panels mod.json settings: ${problem}`);
      if (!this.remembered && settings.zoom.panel_width > 0) this.px = settings.zoom.panel_width;
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "toggle") this.toggle();
        cx.notify();
      }
    });
  }

  restore() {
    run("layout.resize", { id: "panel", px: this.px });
    run("layout.show", { id: "main" });
  }

  toggle() {
    const s = this.seen;
    if (!s) return run("pane.zoom");
    if (s.main) this.restore();
    else if (s.panel) run("pane.zoom");
    else {
      if (typeof s.px === "number") {
        this.px = s.px;
        this.remembered = true;
      }
      run("layout.hide", { id: "main" });
      run("layout.resize", { id: "panel", weight: 1 });
    }
  }

  render() {
    this.seen = workArea(layout());
    // The panel closed while it filled the work area (its tab-bar button, or a space
    // without a panel): nothing would be left there, so the panes come back.
    if (this.seen?.main && this.seen.panel) this.restore();
    return div();
  }
}
