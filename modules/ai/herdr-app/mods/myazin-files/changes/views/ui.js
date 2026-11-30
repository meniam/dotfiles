// The design kit: Herdr's own conventions, measured from its shipped mods, as
// tokens and small components. UI only: values in, callbacks out, no Git or
// Herdr commands. Components return ordinary elements, so callers can chain.
import { appear, arm } from "../../views/motion.js";
import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Popover, Textarea } from "gpui-base";
import { theme, settings } from "herdr";
import { fileIcon, isLight } from "../file-icons.js";

// Plain px: Herdr scales a mod's sizes by zoom itself.
export const TEXT = { badge: 10, caption: 11, small: 12, menu: 12.8, body: 13 };
const RADIUS = { small: 4, control: 6, row: 7, button: 8, panel: 10 };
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
// One turn of a spinning icon, the speed of Herdr's own spinner.
export const SPIN_MS = 900;

// shortcut: icons resolve inside this mod, upgrade when the kit is copied into a second mod.
const ICONS = "mods/myazin-files/changes/icons";

export const codeFont = () => settings().font_family ?? "JetBrains Mono";
// The terminals' size, which a layout can set. Rows and columns of code grow with it.
export const codeSize = () => settings().font_size ?? 14;

export const Icon = (name, size = 14) => svg(`${ICONS}/${name}.svg`).size(size).flex_none();

// A file's or folder's icon: Myazin Icons' one when it's installed, else this mod's plain file,
// tinted. Folders draw it only with the table. t: the theme the caller already holds.
export function FileIcon({ icons, path, dir = false, open = false, color, t, size = 14 }) {
  const picture = fileIcon(icons, path, { dir, open, light: isLight(t.background) });
  if (picture) return image(picture).size(size).flex_none();
  return Icon("file", size).text_color(color);
}

// A folder's first column.
export function Chevron(open) {
  const t = theme();
  return div()
    .w(SLOT)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .text_color(t.dim)
    .child(Icon(open ? "chevron-down" : "chevron-right", 12));
}

// A sidebar panel's frame. A tab's content sits inside Herdr's pane frame, so `framed: false`.
export function Panel({ id, framed = true }) {
  const t = theme();
  return v_flex()
    .id(id)
    .size_full()
    .min_h(0)
    .overflow_hidden()
    .bg(t.background)
    .text_color(t.foreground)
    .text_size(TEXT.body)
    .when(framed, (el) => el.rounded(RADIUS.panel).border_1().border_color(t.border));
}

export function PanelHeader() {
  const t = theme();
  return h_flex()
    .h(SIZE.header)
    .flex_none()
    .px(14)
    .gap(8)
    .items_center()
    .border_b(1)
    .border_color(t.border);
}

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

function Badge(text) {
  const t = theme();
  return div()
    .flex_none()
    .px(5)
    .py(1)
    .rounded(RADIUS.small)
    .border_1()
    .border_color(t.border)
    .text_size(TEXT.badge)
    .text_color(t.muted)
    .child(String(text));
}

// A panel title that doubles as a tab, the same pill as Herdr's tab bar.
export function HeaderTab({ id, label, count, active, onClick }) {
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
    .border_color(active ? t.border : t.background)
    .bg(active ? t.raised : t.background)
    .text_size(TEXT.menu)
    .text_color(active ? t.foreground : t.muted)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .role("tab")
    .aria_selected(Boolean(active))
    .on_click((_e, cx) => onClick(cx))
    .child(label)
    .when(count !== undefined && count !== null, (el) => el.child(Badge(count)));
}

export function IconButton({
  id,
  icon,
  label,
  onClick,
  small = false,
  disabled = false,
  spinning = false,
}) {
  const t = theme();
  const size = small ? SIZE.iconSmall : SIZE.icon;
  return div()
    .id(id)
    .size(size)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(small ? RADIUS.small : RADIUS.control)
    .text_color(t.dim)
    .accessibility_label(label)
    .tooltip(label)
    .when(!disabled, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
    .when(Boolean(onClick) && !disabled, (el) =>
      el.on_click((_e, cx) => {
        cx.stop_propagation();
        onClick(cx);
      }),
    )
    .child(spinning ? Icon(icon, small ? 12 : 15).spin(SPIN_MS) : Icon(icon, small ? 12 : 15));
}

// A small labelled action, for a heading with room to say what it does.
export function TextButton({ id, icon, label, onClick, active = false }) {
  const t = theme();
  return h_flex()
    .id(id)
    .h(SIZE.iconSmall)
    .flex_none()
    .px(5)
    .gap(4)
    .items_center()
    .rounded(RADIUS.small)
    .text_size(TEXT.caption)
    .text_color(active ? t.foreground : t.dim)
    .when(active, (el) => el.bg(t.selected))
    .cursor_pointer()
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .when(Boolean(onClick), (el) =>
      el.on_click((_e, cx) => {
        cx.stop_propagation();
        onClick(cx);
      }),
    )
    .when(Boolean(icon), (el) => el.child(Icon(icon, 12)))
    .child(label);
}

// A section heading in a list, as in Herdr's agents list. With `onClick` it
// collapses its section; `divided` draws the rule that separates it from the last.
export function GroupHeader({
  id,
  label,
  count,
  detail,
  danger = false,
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
    .text_size(TEXT.caption)
    .text_color(t.muted)
    .when(divided, (el) => el.mt(4).border_t(1).border_color(t.border))
    .when(collapsible, (el) =>
      el
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .when(Boolean(onClick), (el) => el.on_click((_e, cx) => onClick(cx)))
        .child(Chevron(!collapsed)),
    )
    .child(
      div()
        .flex_none()
        .font_medium()
        .when(danger, (el) => el.text_color(t.ansi1))
        .child(label),
    )
    .child(Badge(count))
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
export function Row({ id, depth = 0, selected = false, onClick }) {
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

// The colours of Myazin Files' tree (its views/ui.js GIT_COLORS): VS Code's Git decorations
// from the owner's profile. They don't follow the Herdr theme. Deleted files stay readable
// here in the stageDeleted red: the tree never lists them, this panel does.
const GIT_COLORS = {
  modified: "#71adff",
  untracked: "#e88f89",
  added: "#4CAF50",
  conflicting: "#e88f89",
  renamed: "#73C991",
  stageModified: "#E2C08D",
  stageDeleted: "#c74e39",
};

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

export function Message(text, error = false) {
  const t = theme();
  return div()
    .flex_none()
    .p(8)
    .text_size(TEXT.small)
    .whitespace_normal()
    .text_color(error ? t.ansi1 : t.dim)
    .child(text);
}

// A multi-line field, the look of Herdr's commit message field.
export function TextBox({ id, state, focused, label, height = 84 }) {
  const t = theme();
  return Textarea.new(state)
    .id(id)
    .w_full()
    .h(height)
    .px(10)
    .py(7)
    .rounded(RADIUS.button)
    .border(0.5 / (settings().zoom || 1)) // One Retina device pixel, as Myazin Files' hairline().
    // As Myazin Files' fields: no fill, lavender border in focus.
    .border_color(focused ? (isLight(t.background) ? "#7287fd" : "#b4befe") : t.border)
    .text_size(TEXT.small)
    .text_color(t.foreground)
    .accessibility_label(label);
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
        .rounded_l(RADIUS.button)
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
    .rounded_r(RADIUS.button)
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
    .when(selected, (el) => el.child(Icon("check", 14)));
}
