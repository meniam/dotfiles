// Small pieces the bar draws with. Plain px: Herdr scales a mod's sizes by zoom itself.
import { div, svg, image } from "gpui-kit";
import { theme, shared } from "herdr";

export const TEXT = { button: 12, tab: 12.8, list: 12.8 };

// A bundled icon's name, or the path of another mod's.
export const Icon = (name, size = 14) =>
  svg(name.includes("/") ? name : `mods/myazin-tabs/icons/${name}.svg`).size(size).flex_none();

export function IconButton({ id, content, label, onClick }) {
  const t = theme();
  return div()
    .id(id)
    .size(26)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(6)
    .text_color(t.dim)
    .tooltip(label)
    .accessibility_label(label)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((event, cx) => {
      cx.stop_propagation();
      onClick(event, cx);
    })
    .child(content);
}

// Where a dragged tab would land: its own line in the gap between two tabs.
export function DropLine(after) {
  const t = theme();
  return div()
    .id("drop-indicator")
    .absolute()
    .top(2)
    .bottom(2)
    .w(2)
    .rounded_full()
    .bg(t.accent)
    .when(after, (el) => el.right(-3))
    .when(!after, (el) => el.left(-3));
}

// Every pane grouped by its tab, built once per render so each tab doesn't scan them all.
export function panesByTab(ps) {
  const byTab = new Map();
  for (const p of ps) {
    if (!byTab.has(p.tab)) byTab.set(p.tab, []);
    byTab.get(p.tab).push(p);
  }
  return byTab;
}

// What mods publish about their panes' icons; read once per render and handed to TabIcon.
export const iconSources = () => ({ heads: shared("pane-heads") ?? {}, mods: shared("mod-icons") ?? {} });

// A tab's icon from its panes (`mine`), the same lead the sidebar picks: an agent, else the
// focused program, else the first. A mod's tab may publish its icon in pane-heads, as a file tab
// does, or the mod one for itself.
export function TabIcon(mine, t, { heads, mods } = iconSources()) {
  const draw = (pic) =>
    pic?.icon ? (pic.tint ? svg(pic.icon).size(14).flex_none().text_color(t.muted) : image(pic.icon).size(14).flex_none()) : null;
  const progs = mine.filter((p) => !p.mod);
  const program = (progs.find((p) => p.program?.agent) ?? progs.find((p) => p.focused) ?? progs[0])?.program;
  if (program?.icon) return draw(program);
  const head = heads[mine.find((p) => p.mod && heads[p.pane]?.icon)?.pane];
  if (head) return draw({ icon: head.icon, tint: !head.color });
  return draw({ icon: mods[mine.find((p) => p.mod)?.mod], tint: true });
}

// What a tab's agent is doing: a spinner while it works, a dot when it needs the person, a check
// when it is done; null otherwise.
export function StatusMark(status, t) {
  if (status === "working") return Icon("spinner", 12).text_color(t.working).spin(900);
  if (status === "blocked") return div().size(6).flex_none().rounded_full().bg(t.blocked);
  if (status === "done") return Icon("check", 12).text_color(t.done);
  return null;
}

// The fill of an active, selected or highlighted item (a tab, the current space or agent, a
// picked file, a toggle that's on, a menu row under the pointer or the keys): lavender,
// Catppuccin's (Mocha on a dark background, Latte on a light one), see-through so text stays
// readable. Before it was the theme's t.selected (t.raised for tabs, t.hover in menus).
export function activeFill(t) {
  const hex = /^#([0-9a-f]{6})/i.exec(t.background ?? "")?.[1] ?? "000000";
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 128 ? "#7287fd33" : "#b4befe2e";
}
