// Myazin's Sidebar: the brand line, spaces, agents, both in one block (lists), a footer and a
// right panel toggle. A layout puts one copy per block, and `view` in its props picks which part.
// Started from Better Sidebar (munza/herdr-mods), see meta.json.
import { View } from "gpui-kit";
import { props } from "herdr";
import { Spaces } from "./views/spaces.js";
import { Agents } from "./views/agents.js";
import { Lists } from "./views/lists.js";
import { Footer } from "./views/footer.js";
import { PanelToggle } from "./views/panel-toggle.js";
import { Brand } from "./views/brand.js";
import { FolderMenu, MachineMenu, ListMenu, FolderDialog } from "./views/popups.js";

const PARTS = {
  brand: Brand,
  lists: Lists,
  agents: Agents,
  footer: Footer,
  "panel-toggle": PanelToggle,
  // Popups the spaces list opens.
  "folder-menu": FolderMenu,
  "machine-menu": MachineMenu,
  "list-menu": ListMenu,
  "folder-dialog": FolderDialog,
};

export default class MyazinSidebar extends View {
  init(given, cx) {
    const Part = PARTS[props()?.view] ?? Spaces;
    this.part = new Part();
    this.part.init(given, cx);
  }

  render(cx) {
    return this.part.render(cx);
  }
}
