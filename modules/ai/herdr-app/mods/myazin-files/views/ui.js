// The design kit: Herdr's own conventions, measured from its shipped mods, as
// tokens and small components, with only what this mod uses. UI only: values in,
// callbacks out. Components return ordinary elements, so callers can chain.
import { appear, arm } from "./motion.js";
import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Input, Popover, Textarea, TextView } from "gpui-base";
import { theme, settings, props } from "herdr";
import { fileIcon, isLight } from "../files/file-icons.js";

// Plain px: Herdr scales a mod's sizes by zoom itself.
export const TEXT = { badge: 10, caption: 11, small: 12, tab: 12.8, body: 13 };
// Corner radii, one scale for the whole mod: labels and small chips, buttons, rows (menu
// items, fields, blocks), the panel.
export const RADIUS = { small: 4, control: 6, row: 7, panel: 10 };
// One turn of a spinning icon, the speed of Herdr's own spinner.
export const SPIN_MS = 900;

export const codeFont = () => settings().font_family ?? "JetBrains Mono";
// The terminals' size, so a file reads like the terminal beside it.
export const codeSize = () => settings().font_size ?? 14;

export const Icon = (name, size = 14) =>
  svg(`mods/myazin-files/icons/${name}.svg`).size(size).flex_none();

// A file's or folder's icon: Myazin Icons' full-colour one when it's installed, else this
// mod's own, tinted.
export function FileIcon({ icons, path, dir = false, open = false, color, t, light = isLight(t.background), size = 14 }) {
  const picture = fileIcon(icons, path, { dir, open, light });
  return picture ? image(picture).size(size).flex_none() : Icon(dir ? "folder" : "file", size).text_color(color);
}

// A sidebar panel's frame, on the chrome as Herdr's sidebar. A tab's content sits inside
// Herdr's pane frame (`framed: false`), on the terminals' background. A block with
// `"props": { "frame": false }` sits at the window's edge beside the layout's divider, as the
// sidebar does: the chrome without a card's border and corners.
export function Panel({ id, framed = true }) {
  const t = theme();
  const card = framed && props()?.frame !== false;
  return v_flex()
    .id(id)
    .size_full()
    .min_w(0)
    .min_h(0)
    .overflow_hidden()
    .bg(framed ? t.chrome : t.background)
    .text_color(t.foreground)
    .text_size(TEXT.body)
    .when(card, (el) => el.rounded(RADIUS.panel).border_1().border_color(t.border));
}


export function PanelHeader() {
  const t = theme();
  return h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border);
}

// A row matching Herdr's pane header (30px), for a tab's own bar: a file's viewer, a diff.
export function PaneBar() {
  const t = theme();
  return h_flex().h(30).flex_none().px(10).gap(8).items_center().border_b(1).border_color(t.border).text_size(TEXT.small);
}

export function Badge(text) {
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

// An icon-only button, 26px (22 `small`), its label as tooltip. Without `onClick` it takes
// no click itself: in a virtual list's row the list takes it (on_item_click), and a row
// may hold no handler.
export function IconButton({
  id,
  icon,
  label,
  onClick,
  disabled = false,
  spinning = false,
  small = false,
}) {
  const t = theme();
  const size = small ? 13 : 15;
  return div()
    .id(id)
    .size(small ? 22 : 26)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(RADIUS.control)
    .text_color(t.dim)
    .accessibility_label(label)
    .tooltip(label)
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
    .when(!disabled && Boolean(onClick), (el) =>
      el.on_click((_e, cx) => {
        cx.stop_propagation();
        onClick(cx);
      }),
    )
    .child(spinning ? Icon(icon, size).spin(SPIN_MS) : Icon(icon, size));
}


// A small labelled action, for a row with room to say what it does. `framed`: a hairline
// frame on a clear fill (the hover fills it), so it reads as a button where it sits on a
// line of text (Stage all, Unstage all in a group's header). Without `onClick` it takes no
// click itself, as IconButton.
export function TextButton({ id, icon, label, onClick, disabled = false, active = false, framed = false }) {
  const t = theme();
  return h_flex()
    .id(id)
    .h(22)
    .flex_none()
    .px(framed ? 7 : 6)
    .gap(4)
    .items_center()
    .rounded(RADIUS.control)
    // t.dim, not t.border: on the panel's chrome the border colour all but vanishes.
    .when(framed, (el) => el.border(hairline()).border_color(t.dim))
    .text_size(TEXT.caption)
    .text_color(framed ? t.muted : active ? t.foreground : t.dim)
    .when(active, (el) => el.bg(activeFill(t)))
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(active ? activeFill(t) : t.hover).text_color(t.foreground)))
    .when(!disabled && Boolean(onClick), (el) =>
      el.on_click((_e, cx) => {
        cx.stop_propagation();
        onClick(cx);
      }),
    )
    .when(Boolean(icon), (el) => el.child(Icon(icon, 12)))
    .child(label);
}


// A full-size action. `primary` is the solid one; a view has at most one.
export function Button({ id, icon, label, onClick, primary = false, disabled = false }) {
  const t = theme();
  const solid = primary && !disabled;
  return h_flex()
    .id(id)
    .h(32)
    .flex_none()
    .px(14)
    .gap(7)
    .items_center()
    .justify_center()
    .rounded(RADIUS.control)
    .text_size(TEXT.small)
    .bg(solid ? t.solid : t.raised)
    .text_color(solid ? t.solid_foreground : disabled ? t.dim : t.foreground)
    .accessibility_label(label)
    .when(!disabled, (el) =>
      el
        .cursor_pointer()
        .hover((s) => (solid ? s.opacity(0.88) : s.bg(t.hover)))
        .on_click((_e, cx) => onClick(cx)),
    )
    .when(Boolean(icon), (el) => el.child(Icon(icon, 14)))
    .child(label);
}

// The same, as the trigger of a menu.
export function MenuButton({ id, label }) {
  const t = theme();
  return h_flex()
    .id(id)
    .h(26)
    .flex_none()
    .px(8)
    .gap(5)
    .items_center()
    .rounded(RADIUS.control)
    .border_1()
    .border_color(t.border)
    .text_size(TEXT.small)
    .cursor_pointer()
    .accessibility_label(label)
    .hover((s) => s.bg(t.hover))
    .child(label)
    .child(Icon("chevron-down", 11).text_color(t.dim));
}

export function Chevron(open) {
  const t = theme();
  return div()
    .w(14)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .text_color(t.dim)
    .child(Icon(open ? "chevron-down" : "chevron-right", 12));
}

// An empty place's picture: the ram of the sidebar's brand (@^_^@) in a pose, a title
// without a final stop (a heading, not a message) and a line on what's next. `art`: its
// lines, top down; a line given as { frames, ms } is drawn frame by frame by Herdr itself
// (.frames), the sleeping ram's z. Centred in the room it's given (flex_1).
export function EmptyState({ id, art, title, detail = null }) {
  const t = theme();
  const nbsp = (s) => s.replace(/ /g, "\u00a0");
  const line = (l, i) =>
    typeof l === "string"
      ? div().flex_none().child(nbsp(l))
      : div().id(`${id}-art-${i}`).flex_none().frames(l.frames.map(nbsp), l.ms);
  return v_flex()
    .id(id)
    .flex_1()
    .min_h(0)
    .items_center()
    .justify_center()
    .gap(10)
    .p(16)
    .child(v_flex().items_start().font_family(codeFont()).text_size(TEXT.body).text_color(t.dim).children(art.map(line)))
    .child(
      v_flex()
        .items_center()
        .gap(2)
        .child(div().text_size(TEXT.body).font_medium().text_color(t.muted).child(title))
        .when(Boolean(detail), (el) => el.child(div().text_size(TEXT.small).text_color(t.dim).child(detail))),
    );
}

// The ram's poses for the empty places (EmptyState). The sleeping one breathes: its z come
// and go, one step a second.
export const RAM = {
  asleep: [
    { frames: ["     ", "     ", "    z"], ms: 1000 },
    { frames: ["     ", "  z  ", "  z  "], ms: 1000 },
    "@-_-@",
  ],
  waiting: ["@o_o@"],
  // Loading: it looks one way, then the other, while it fetches.
  busy: [{ frames: ["@<_<@", "@^_^@", "@>_>@", "@^_^@"], ms: 350 }],
  shrug: ["¯\\@'_'@/¯"],
  looking: ["@._.@"],
};

// Something on its way, in the place it will fill: the ram looking about (RAM.busy) and
// what it fetches, as EmptyState draws an empty place.
export const Loading = (id, title) => EmptyState({ id, art: RAM.busy, title });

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

// Rendered Markdown, selectable, in Herdr's own TextView, the way its PR mod shows a description.
export const Markdown = (id, text) =>
  TextView.markdown(id, text).text_size(codeSize()).w_full().min_w(0).scrollable(false).selectable(true);

// One line of text, such as the filter, the way Branch PR draws its search.
// Every text field in the panel: the panel's own background, a quiet border, and in focus
// a lavender border (Catppuccin Lavender, the editor's link colour) with the same background.
export const fieldBorder = (t, focused) =>
  focused ? (isLight(t.background) ? "#7287fd" : "#b4befe") : t.border;
// One device pixel on a Retina screen, as Herdr's own hairlines: Herdr scales a mod's sizes
// by settings().zoom (1 at 1.1 is 2.2 device pixels, blurred). Mods can't read the screen's
// scale, so a 1x screen gets a half pixel, drawn fainter.
export const hairline = () => 0.5 / (settings().zoom || 1);

export function TextField({ id, state, height = 28, focused = false }) {
  const t = theme();
  return Input.new(state)
    .id(id)
    .flex_1()
    .min_w(0)
    .h(height)
    .px(10)
    .rounded(RADIUS.row)
    .border(hairline())
    .border_color(fieldBorder(t, focused))
    .text_size(TEXT.small)
    .text_color(t.foreground);
}

export function TextBox({ id, state, label, height = 96, focused = false }) {
  const t = theme();
  return Textarea.new(state)
    .id(id)
    .w_full()
    .h(height)
    .px(10)
    .py(7)
    .rounded(RADIUS.row)
    .border(hairline())
    .border_color(fieldBorder(t, focused))
    .text_size(TEXT.small)
    .text_color(t.foreground)
    .accessibility_label(label);
}

function MenuBody({ id, width, focus, children, onKey }) {
  const t = theme();
  return v_flex()
    .id(`${id}-menu`)
    .w(width)
    .max_h(300)
    .overflow_y_scrollbar()
    .p(5)
    .gap(1)
    .rounded(RADIUS.row)
    .border_1()
    .border_color(t.border)
    .bg(t.popover)
    .text_color(t.foreground)
    .track_focus(focus)
    .on_key_down(onKey)
    .children(children);
}

// A chooser: a trigger and a popup of `choices`, with arrow keys, Enter and Esc.
// Each choice is {id, label, detail?, disabled?, divided?}. `value` marks the current one.
export function Select({
  id,
  label,
  prefix,
  trigger,
  choices,
  value,
  open,
  index,
  focus,
  triggerFocus,
  width = 200,
  anchor = "top_right",
  accessibilityLabel,
  small = false,
  onOpenChange,
  onMove,
  onChoose,
}) {
  const t = theme();
  const enabled = choices.filter((c) => !c.disabled);
  const button =
    trigger ??
    h_flex()
      .id(`${id}-trigger`)
      .h(small ? 26 : 32)
      .flex_none()
      .px(small ? 8 : 10)
      .gap(6)
      .items_center()
      .rounded(RADIUS.control)
      .border_1()
      .border_color(t.border)
      .text_size(TEXT.small)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .when(Boolean(triggerFocus), (el) =>
        el.track_focus(triggerFocus).on_key_down((event, cx) => {
          if (!["enter", "space", "down", "up"].includes(event.key)) return;
          cx.stop_propagation();
          onOpenChange(!open, cx);
        }),
      )
      .when(Boolean(prefix), (el) => el.child(div().text_color(t.dim).child(prefix)))
      .child(div().flex_1().min_w(0).truncate().child(label))
      .child(Icon("chevron-down", 11).text_color(t.dim));
  const onKey = (event, cx) => {
    if (event.key === "escape") {
      cx.stop_propagation();
      onOpenChange(false, cx);
    } else if ((event.key === "up" || event.key === "down") && enabled.length) {
      cx.stop_propagation();
      onMove((index + (event.key === "down" ? 1 : enabled.length - 1)) % enabled.length, cx);
    } else if (event.key === "enter" && enabled[index]) {
      cx.stop_propagation();
      onChoose(enabled[index], cx);
    }
  };
  const highlighted = enabled[index]?.id;
  // `group` runs choices together; a rule parts a run from the one above. No heading: every
  // menu in Myazin Files names its rows well enough to go without (views/context-menu.js).
  const options = choices.flatMap((choice, i) => [
    ...(choice.divided || (choice.group && i > 0 && choices[i - 1].group !== choice.group)
      ? [div().h(1).my(4).flex_none().bg(t.border)]
      : []),
    v_flex()
      .id(`${id}-option-${choice.id}`)
      .flex_none()
      .min_h(24)
      .px(8)
      .py(3)
      .gap(1)
      .justify_center()
      .rounded(RADIUS.row)
      .text_size(TEXT.tab)
      .text_color(choice.disabled ? t.dim : t.foreground)
      .role("list_box_option")
      .aria_selected(choice.id === value)
      .when(choice.id === highlighted, (el) => el.aria_active_descendant().bg(activeFill(t)))
      .when(!choice.disabled, (el) =>
        el
          .cursor_pointer()
          .hover((s) => s.bg(activeFill(t)))
          .on_click((_e, cx) => onChoose(choice, cx)),
      )
      // With `icon`, a row like the menus of Myazin's Git: a muted 14 px icon, then the label.
      // `picture`, a path under the app's home (an app's own icon), takes the icon's place.
      .child(
        choice.icon
          ? h_flex()
              .gap(9)
              .items_center()
              .child(
                choice.picture
                  ? image(choice.picture).w(14).h(14).flex_none()
                  : Icon(choice.icon, 14).text_color(choice.disabled ? t.dim : t.muted),
              )
              .child(div().flex_1().min_w(0).truncate().child(choice.label))
          : div().truncate().child(choice.label),
      )
      .when(Boolean(choice.detail), (el) =>
        el.child(div().truncate().text_size(TEXT.caption).text_color(t.dim).child(choice.detail)),
      ),
  ]);
  return Popover.new(id)
    .accessibility_label(accessibilityLabel ?? label)
    .open(open)
    .anchor(anchor)
    .track_focus(focus)
    .on_open_change((value, cx) => {
      if (value) arm(`menu:${id}`, cx);
      onOpenChange(value, cx);
    })
    .trigger(button)
    .when(open, (el) => el.content(appear(MenuBody({ id, width, focus, children: options, onKey }), `menu:${id}`, { drop: true })));
}

// Git colours as VS Code shows them: `gitDecoration.*` from the owner's VS Code profile,
// and VS Code's own dark defaults where the profile sets none (renamed, stageModified,
// stageDeleted). They don't follow the Herdr theme.
export const GIT_COLORS = {
  modified: "#71adff",
  untracked: "#e88f89",
  added: "#4CAF50",
  // The tree never lists a deleted file; should one show, it takes the red Changes uses.
  deleted: "#c74e39",
  ignored: "#6b6b6b",
  conflicting: "#e88f89",
  submodule: "#a71591",
  renamed: "#73C991",
  stageModified: "#E2C08D",
  stageDeleted: "#c74e39",
};

// Changed lines in the file view, as VS Code's gutter shows them: `editorGutter.*` from the
// GitHub Dark theme of the owner's VS Code profile, which sets none of its own.
export const GUTTER_COLORS = {
  added: "#28a745",
  modified: "#2188ff",
  deleted: "#ea4a5a",
};

// A path's colour, the same as its letter. `change` is a mark from parseStatus, or null.
export const markColor = (change) => (change ? GIT_COLORS[change.kind] ?? null : null);

export function StatusLetter(change) {
  return div()
    .w(12)
    .flex_none()
    .text_center()
    .text_size(TEXT.caption)
    .text_color(markColor(change))
    .child(change.mark);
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
