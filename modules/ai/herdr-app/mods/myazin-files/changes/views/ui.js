// The design kit: Herdr's own conventions, measured from its shipped mods, as
// tokens and small components. UI only: values in, callbacks out, no Git or
// Herdr commands. Components return ordinary elements, so callers can chain.
import { appear, arm } from "../../views/motion.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, Popover } from "gpui-base";
import { theme, settings } from "herdr";
import { isLight } from "../file-icons.js";
// The parts both halves of the panel draw live once, in Myazin Files' kit; this file keeps
// what only the Git half has (rows, group headers, tabs, menus, the sync and split buttons).
import { Chevron, fieldBorder, GIT_COLORS, hairline, Icon, RADIUS, SPIN_MS } from "../../views/ui.js";
export { Chevron, codeFont, codeSize, FileIcon, Icon, IconButton, Message, Panel, PanelHeader, SPIN_MS, TextBox, TextButton } from "../../views/ui.js";

// Plain px: Herdr scales a mod's sizes by zoom itself.
export const TEXT = { badge: 10, caption: 11, small: 12, menu: 12.8, body: 13 };
export const SIZE = {
  button: 32,
  header: 42,
  paneHeader: 30,
  tab: 29,
  row: 28,
  group: 30,
  menu: 24, // Every menu row in Myazin Files, Git half and Files half alike.
  icon: 26,
  iconSmall: 20,
};
// The tree's grid, the same as Myazin Files' tree: 26px rows, a 14px step per level, and
// a file keeps an empty chevron slot before its icon, so its name lines up with its
// sibling folders' names.
const SLOT = 14;
const ROW_GAP = 6;
const ROW_PADDING = 8;
const ROW_HEIGHT = 26;
const INDENT = SLOT;








// A row matching Herdr's pane header, for a layout that doesn't use ours.
export function PaneBar() {
  const t = theme();
  return h_flex()
    .h(SIZE.paneHeader)
    .flex_none()
    .px(10)
    .gap(8)
    .items_center()
    .border_b(1)
    .border_color(t.border)
    .text_size(TEXT.small);
}

// A panel title that doubles as a tab, the same pill as Herdr's tab bar.
export function HeaderTab({ id, label, count, countIcon = null, active, onClick }) {
  const t = theme();
  return h_flex()
    .id(id)
    .h(SIZE.tab)
    .flex_none()
    .px(10)
    .gap(7)
    .items_center()
    .rounded(RADIUS.row)
    .border(1)
    // Inactive: see-through, so the panel's own (possibly translucent) fill shows. The
    // theme's background is opaque and drew a dark pill.
    .border_color(active ? t.border : "#00000000")
    .bg(active ? t.raised : "#00000000")
    .text_size(TEXT.menu)
    .text_color(active ? t.foreground : t.muted)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .role("tab")
    .aria_selected(Boolean(active))
    .on_click((_e, cx) => onClick(cx))
    .child(label)
    // The count after a middot, as in the group headers (GroupHeader): one no-break space on
    // both sides of the dot, in the muted colour. No gap and no nested flex: the tab's width
    // must count it, or the next tab draws over it.
    .when(count !== undefined && count !== null, (el) =>
      el
        .gap(0)
        .when(Boolean(countIcon), (el) => el.child(div().flex_none().text_color(t.muted).child("\u00a0\u00b7\u00a0")).child(Icon(countIcon, 10)))
        .child(div().flex_none().text_color(t.muted).child(countIcon ? String(count) : `\u00a0\u00b7\u00a0${count}`)),
    );
}



// A section heading in a list, as in Herdr's agents list. With `onClick` it
// collapses its section; `divided` draws the rule that separates it from the last.
export function GroupHeader({
  id,
  label,
  count,
  detail,
  danger = false,
  labelColor = null,
  marked = false,
  collapsed = false,
  divided = false,
  action,
  onClick,
  collapsible = Boolean(onClick),
}) {
  const t = theme();
  return h_flex()
    .id(id)
    .h(SIZE.group)
    .flex_none()
    .px(ROW_PADDING)
    .gap(ROW_GAP)
    .items_center()
    // The size of the group headers in Myazin Sidebar's Agents (TEXT.small).
    .text_size(TEXT.small)
    .text_color(t.muted)
    // A later group stands apart by space alone, no rule above it, as in Agents.
    .when(divided, (el) => el.mt(4))
    .rounded(RADIUS.row)
    .border(hairline())
    .border_color(marked ? fieldBorder(t, true) : "#00000000")
    .when(collapsible, (el) =>
      el
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .when(Boolean(onClick), (el) => el.on_click((_e, cx) => onClick(cx)))
        .child(Chevron(!collapsed)),
    )
    // The label, then the count after a middot in the header's own colour, not in a badge.
    // One box without a gap, so the same space, one no-break space, sits on both sides of
    // the dot, and the box's width counts both.
    .child(
      h_flex()
        .flex_none()
        .child(
          div()
            .flex_none()
            .font_medium()
            .when(Boolean(labelColor), (el) => el.text_color(labelColor))
            .when(danger, (el) => el.text_color(t.ansi1))
            .child(label),
        )
        .when(count != null, (el) => el.child(div().flex_none().text_color(t.muted).child(`\u00a0\u00b7\u00a0${count}`))),
    )
    .child(
      div()
        .flex_1()
        .min_w(0)
        .truncate()
        .text_right()
        .text_color(t.dim)
        .child(detail ?? ""),
    )
    .when(Boolean(action), (el) => el.child(action));
}

// A list row. `depth` indents it; like Myazin Files' tree it draws no guide lines.

// `marked`: the keyboard cursor is on the row, or its right-click menu is open: a lavender
// hairline, as the file tree marks its rows.
export function Row({ id, depth = 0, selected = false, marked = false, onClick }) {
  const t = theme();
  return h_flex()
    .id(id)
    .relative()
    .h(ROW_HEIGHT)
    .flex_none()
    .pl(ROW_PADDING + depth * INDENT)
    .pr(ROW_PADDING)
    .gap(ROW_GAP)
    .items_center()
    .rounded(RADIUS.row)
    .border(hairline())
    .border_color(marked ? fieldBorder(t, true) : "#00000000")
    .cursor_pointer()
    .when(selected, (el) => el.bg(t.selected))
    .hover((s) => s.bg(t.hover))
    .when(Boolean(onClick), (el) => el.on_click((_e, cx) => onClick(cx)));
}

// The chevron's room in a file row of the tree.
export const ChevronSlot = () => div().w(SLOT).flex_none();

export function DiffStat({ add, del }) {
  const t = theme();
  return h_flex()
    .flex_none()
    .gap(5)
    .text_size(TEXT.caption)
    .when(add > 0, (el) => el.child(div().text_color(t.ansi2).child(`+${add}`)))
    .when(del > 0, (el) => el.child(div().text_color(t.ansi1).child(`−${del}`)));
}


// A file's colour for its status letter in a group: staged changes take VS Code's "stage"
// shades, a new file in the work tree is untracked, a conflict is a conflict.
export function statusColor(status, scope) {
  if (scope === "conflict" || status === "U") return GIT_COLORS.conflicting;
  if (status === "D") return GIT_COLORS.stageDeleted;
  if (status === "R" || status === "C") return GIT_COLORS.renamed;
  if (status === "A") return scope === "unstaged" ? GIT_COLORS.untracked : GIT_COLORS.added;
  return scope === "staged" ? GIT_COLORS.stageModified : GIT_COLORS.modified;
}

export function StatusLetter(status, scope) {
  const color = statusColor(status, scope);
  return div()
    .w(12)
    .flex_none()
    .text_center()
    .text_size(TEXT.caption)
    .text_color(color)
    .child(status);
}



// Pull, Push, Publish: the branch's next step, in the panel's lavender (as a focused
// field): a tinted pill with a hairline edge, the label and a solid count chip. Running,
// its icon turns.
// `compact`: the icon and the count only, the word hidden (a narrow panel); `onSize` gets the
// button's width as drawn.
export function SyncButton({ id, icon, label, count, running = false, compact = false, onSize = null, onClick }) {
  const t = theme();
  const light = isLight(t.background);
  const lavender = fieldBorder(t, true);
  return h_flex()
    .id(id)
    .h(24)
    .flex_none()
    .pl(8)
    .pr(count ? 4 : 9)
    .gap(6)
    .items_center()
    .rounded(RADIUS.row)
    .border(hairline())
    .border_color(`${lavender}66`)
    .bg(`${lavender}1a`)
    .text_size(TEXT.small)
    .font_medium()
    .text_color(lavender)
    .cursor_pointer()
    .hover((s) => s.bg(`${lavender}33`))
    .accessibility_label(count ? `${label} ${count}` : label)
    .on_click((_e, cx) => {
      cx.stop_propagation();
      onClick(cx);
    })
    .when(Boolean(onSize), (el) => el.on_size_change((size, cx) => onSize(size.width / (settings().zoom || 1), cx)))
    .child(running ? Icon("refresh", 12).spin(SPIN_MS) : Icon(icon, 12))
    .when(!compact, (el) => el.child(label))
    .when(Boolean(count), (el) =>
      el.child(
        div()
          .flex_none()
          .min_w(16)
          .h(16)
          .px(4)
          .rounded(RADIUS.small)
          .bg(lavender)
          // Catppuccin Base on the dark lavender, Latte's on the light: the theme's own
          // background may be see-through.
          .text_color(light ? "#eff1f5" : "#1e1e2e")
          .text_size(TEXT.badge)
          .font_semibold()
          .flex()
          .items_center()
          .justify_center()
          .child(String(count)),
      ),
    );
}

// A primary action and, joined to it, the trigger for choosing another one.
export function SplitButton({ id, icon, label, enabled, primary = true, onClick, menu }) {
  const t = theme();
  const solid = enabled && primary;
  return h_flex()
    .id(id)
    .h(SIZE.button)
    .w_full()
    .gap(1)
    .items_center()
    .text_size(TEXT.small)
    .child(
      h_flex()
        .id(`${id}-main`)
        .h_full()
        .flex_1()
        .min_w(0)
        .px(14)
        .gap(7)
        .items_center()
        .justify_center()
        .rounded_l(RADIUS.control)
        .bg(solid ? t.solid : t.raised)
        .text_color(solid ? t.solid_foreground : enabled ? t.foreground : t.dim)
        .accessibility_label(label)
        .when(enabled, (el) =>
          el
            .cursor_pointer()
            .hover((s) => (solid ? s.opacity(0.88) : s.bg(t.hover)))
            .on_click((_e, cx) => onClick(cx)),
        )
        .child(Icon(icon, 14))
        .child(label),
    )
    .child(menu);
}

export function SplitTrigger({ id, label }) {
  const t = theme();
  return div()
    .id(id)
    .w(30)
    .h(SIZE.button)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded_r(RADIUS.control)
    .bg(t.raised)
    .text_color(t.foreground)
    .cursor_pointer()
    .accessibility_label(label)
    .tooltip(label)
    .hover((s) => s.bg(t.hover))
    .child(Icon("chevron-down", 12));
}

// A popup anchored to its trigger.
export function Menu({
  id,
  open,
  onOpenChange,
  focus,
  trigger,
  children,
  width = 200,
  anchor = "top_right",
}) {
  const t = theme();
  const body = v_flex()
    .id(`${id}-body`)
    .w(width)
    .p(5)
    .gap(1)
    .rounded(RADIUS.row)
    .border_1()
    .border_color(t.border)
    .bg(t.popover)
    .text_color(t.foreground)
    .track_focus(focus)
    .on_key_down((event, cx) => {
      if (event.key !== "escape") return;
      cx.stop_propagation();
      onOpenChange(false, cx);
    })
    .children(children);
  return Popover.new(id)
    .open(open)
    .anchor(anchor)
    .track_focus(focus)
    .on_open_change((value, cx) => {
      if (value) arm(`menu:${id}`, cx);
      onOpenChange(value, cx);
    })
    .trigger(trigger)
    .when(open, (el) => el.content(appear(body, `menu:${id}`, { drop: true })));
}

export function MenuLabel(text) {
  const t = theme();
  return div()
    .px(8)
    .pt(6)
    .pb(3)
    .text_size(TEXT.caption)
    .font_medium()
    .text_color(t.dim)
    .child(text);
}

export function MenuDivider() {
  const t = theme();
  return div().h(1).my(4).bg(t.border);
}

export function MenuOption({ id, icon, label, selected, onClick }) {
  const t = theme();
  return h_flex()
    .id(id)
    .h(SIZE.menu)
    .flex_none()
    .px(8)
    .gap(9)
    .items_center()
    .rounded(RADIUS.row)
    .cursor_pointer()
    .text_size(TEXT.menu)
    .role("menu_item_radio")
    .aria_selected(Boolean(selected))
    .hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => onClick(cx))
    .child(Icon(icon, 14).text_color(t.muted))
    .child(div().flex_1().child(label))
    .when(selected, (el) => el.child(Icon("check", 14).text_color(t.muted)));
}
