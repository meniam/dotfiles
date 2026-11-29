// Myazin's Tabs: everything about tabs, one part per place.
//   the tab bar (a layout block, no overlay): tabs, + , Files and Changes, window buttons;
//     takes myazin-tabs.panel:<id> and myazin-tabs.focus:<id> from keys.json
//   closing a tab (mod.open:myazin-tabs, an overlay): asks first, or closes at once
//     when close.confirm is off
//   a list of tabs (a popup the bar opens with props.list): all of them, or the settled ones
// Settings come from this mod's mod.json, described in mod.schema.json; Myazin's Settings
// edits them, and Herdr reloads every copy when the file is saved.
// Started from the built-in tabs 0.1.18 (via myazin-tabs-calm) and myazin-close-tab, see meta.json.
import { View } from "gpui-kit";
import { props } from "herdr";
import { Bar } from "./views/bar.js";
import { CloseTab } from "./views/close.js";
import { TabList } from "./views/list.js";

export default class MyazinTabs extends View {
  init(given, cx) {
    const p = props();
    const Part = p?.list ? TabList : p?.overlay ? CloseTab : Bar;
    this.part = new Part();
    this.part.init(given, cx);
  }

  render(cx) {
    return this.part.render(cx);
  }
}
