// The design kit: Herdr's own conventions, measured from its shipped mods, as
// tokens and small components. UI only: values in, callbacks out, no Git or
// Herdr commands. Components return ordinary elements, so callers can chain.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Popover } from "gpui-base";
import { theme } from "herdr";

// Plain px: Herdr scales a mod's sizes by zoom itself.
export const TEXT = {
  badge: 10,
  avatar: 10,
  caption: 11,
  label: 11,
  small: 12,
  menu: 12.8,
  body: 13,
};
const RADIUS = { small: 4, control: 6, row: 7 };
// menu: a menu row, 24 as in every Myazin menu (Myazin Files).
export const SIZE = { group: 30, menu: 24, row: 28, icon: 26, iconSmall: 20 };

export const Icon = (name, size = 14) =>
  svg(`mods/myazin-sidebar/icons/${name}.svg`).size(size).flex_none();

// icon: an icons/ name drawn before the text, thinner than a font's arrow. Its SVG is cropped
// to the shape (viewBox 4 4 16 16), so gap(0.5) leaves a hairline before the text.
export function Badge(text, icon = null) {
  const t = theme();
  return div()
    .flex_none()
    // min_w equal to h: one character makes a square, longer text widens it.
    .h(16)
    .min_w(16)
    .px(4)
    .flex()
    .items_center()
    .justify_center()
    .rounded(RADIUS.small)
    // A shade darker than the sidebar instead of a frame; black at low alpha suits light themes too.
    .bg("#00000038")
    .text_size(TEXT.badge)
    .text_color(t.muted)
    .when(Boolean(icon), (el) => el.gap(0.5).child(Icon(icon, 8)))
    .child(String(text));
}

export function IconButton({ id, icon, label, onClick, iconSize = 15, muted = false }) {
  const t = theme();
  return div()
    .id(id)
    .size(SIZE.icon)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(RADIUS.control)
    .text_color(muted ? t.dim : t.foreground)
    .cursor_pointer()
    .accessibility_label(label)
    .tooltip(label)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .when(Boolean(onClick), (el) =>
      el.on_click((_e, cx) => {
        cx.stop_propagation();
        onClick(cx);
      }),
    )
    .child(Icon(icon, iconSize));
}

// A section heading in a list. Its chevron and click fold the section.
export function GroupHeader({
  id,
  label,
  count,
  labelColor,
  folded = false,
  divided = false,
  action,
  onClick,
}) {
  const t = theme();
  return h_flex()
    .id(id)
    .h(SIZE.group)
    .flex_none()
    .px(8)
    .gap(6)
    .items_center()
    .text_size(TEXT.small)
    .text_color(t.muted)
    .cursor_pointer()
    // A later group stands apart by space alone, no rule above it.
    .when(divided, (el) => el.mt(4))
    .hover((s) => s.text_color(t.foreground))
    .on_click((_e, cx) => onClick(cx))
    .child(Icon(folded ? "chevron-right" : "chevron-down", 12).text_color(t.dim))
    .child(
      div()
        .min_w(0)
        .truncate()
        .font_medium()
        .text_color(labelColor ?? t.muted)
        .child(label),
    )
    .child(div().flex_1())
    // The count sits in the rows' status column: a 14 px box centres it on the indicators.
    // A folded group's status takes that column, and the count steps left of it.
    .when(Boolean(action), (el) => el.child(Badge(count)).child(action))
    .when(!action, (el) =>
      el.child(div().w(14).flex_none().flex().justify_center().child(Badge(count))),
    );
}

// One step of a tree's line, in front of a nested row: "│" carries on past it,
// "├" branches to it, "└" ends at it, "" leaves the column blank. `mid` is how far
// down the row its title sits, where the branch turns.
export function Rail(kind, mid = 15) {
  const t = theme();
  const line = () => div().absolute().left(17.5).top(0).border_color(t.input);
  return div()
    .relative()
    .w(24)
    .flex_none()
    .self_stretch()
    .when(kind === "│" || kind === "├", (el) => el.child(line().bottom(0).border_l(1.5)))
    .when(kind === "├" || kind === "└", (el) =>
      el.child(line().h(mid).w(7).border_l(1.5).border_b(1.5).rounded_bl(6)),
    );
}

// A popup anchored to its trigger.
export function Menu({ id, open, onOpenChange, focus, trigger, children, width = 220, anchor = "top_right" }) {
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
    .on_open_change((value, cx) => onOpenChange(value, cx))
    .trigger(trigger)
    .when(open, (el) => el.content(body));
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
    .hover((s) => s.bg(activeFill(t)))
    .on_click((_e, cx) => onClick(cx))
    .child(Icon(icon, 14).text_color(t.muted))
    .child(div().flex_1().child(label))
    .when(selected, (el) => el.child(Icon("check", 14)));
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
