// The footer's keys as Myazin's Sentry draws them (its look.js cap and key): one keycap per key,
// symbols as icons (enter, tab, the arrows, ctrl, cmd, shift), then what the key does.
// Change both together.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";

const ICONS = "mods/myazin-sessions/icons";
// JetBrains Mono ships with Herdr.
const MONO = "JetBrains Mono";

const KEY_ICONS = {
  enter: "key-enter", "↵": "key-enter",
  tab: "key-tab", "⇥": "key-tab",
  "↑": "key-up", up: "key-up", "↓": "key-down", down: "key-down",
  "←": "key-left", left: "key-left", "→": "key-right", right: "key-right",
  ctrl: "key-ctrl", "^": "key-ctrl",
  cmd: "key-cmd", "⌘": "key-cmd",
  shift: "key-shift", "⇧": "key-shift",
};

// "cmd-enter" is ⌘↵, "^n" or "ctrl-n" ⌃N; a letter is drawn capitalised, as on the key.
function keyParts(k) {
  const m = /^(\^|ctrl[-+]|cmd[-+]|shift[-+])(.+)$/i.exec(k);
  if (m) return [m[1][0] === "^" ? "ctrl" : m[1].slice(0, -1).toLowerCase(), ...keyParts(m[2])];
  return [KEY_ICONS[k.toLowerCase()] ? k.toLowerCase() : k.length === 1 ? k.toUpperCase() : k];
}

const icon = (name, color, size) => svg(`${ICONS}/${name}.svg`).flex_none().w(size).h(size).text_color(color);

// One keycap.
function cap(t, k) {
  return h_flex()
    .flex_none()
    .min_w(20)
    .h(20)
    .px(5)
    .gap(1)
    .items_center()
    .justify_center()
    .rounded(4)
    .border_1()
    .border_b_2()
    .border_color(t.border)
    .bg(t.popover)
    .font_family(MONO)
    .text_size(11)
    .text_color(t.muted)
    .children(keyParts(k).map((p) => (KEY_ICONS[p] ? icon(KEY_ICONS[p], t.muted, 11) : div().child(p))));
}

// A key in the footer: its keycaps and what it does; a click does it too, when it can.
export function footerKey(t, keys, label, click, id) {
  return h_flex()
    .id(id)
    .flex_none()
    .gap(6)
    .items_center()
    .text_size(12)
    .text_color(t.dim)
    .when(Boolean(click), (el) => el.cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => click(cx)))
    .children(keys.map((k) => cap(t, k)))
    .child(div().child(label));
}
