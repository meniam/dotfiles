// Myazin's Panels: everything about panes and the side panel, one part per block.
//   a pane's header (no view; the app gives { pane, terminal })
//     { "tab": "active", "pane": { "header": { "content": { "mod": "myazin-panels" } } } }
//   the panel zoom (view "zoom"): a block with nothing to draw that takes
//     myazin-panels.toggle (Cmd+Shift+Enter in keys.json)
//   overlays the header opens: "subagents" (popup), "subagent" (window), "copy" (popup)
// Settings come from this mod's mod.json, described in mod.schema.json; Myazin's Settings
// edits them, and Herdr reloads every copy when the file is saved.
import { View } from "gpui-kit";
import { props } from "herdr";
import { Header } from "./views/header.js";
import { Zoom } from "./views/zoom.js";
import { SubagentList, SubagentPage } from "./views/subagents.js";
import { CopyMode } from "./views/copy.js";

const PARTS = { zoom: Zoom, subagents: SubagentList, subagent: SubagentPage, copy: CopyMode };

export default class MyazinPanels extends View {
  init(given, cx) {
    const Part = PARTS[props()?.view] ?? Header;
    this.part = new Part();
    this.part.init(given, cx);
  }

  render(cx) {
    return this.part.render(cx);
  }
}
