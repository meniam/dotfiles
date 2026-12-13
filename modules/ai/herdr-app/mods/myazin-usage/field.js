// field.js: how a text field looks in the myazin-* mods, shared byte for byte between them
// (Myazin Files has the same in views/ui.js). No fill: the field shows what's behind it.
// The border is one device pixel on a Retina screen, as Herdr's own hairlines (a mod's
// sizes are scaled by settings().zoom, and mods can't read the screen's scale), and turns
// lavender in focus (Catppuccin Lavender: Latte on a light theme, Mocha on a dark one).
import { settings } from "herdr";

export const fieldLine = () => 0.5 / (settings().zoom || 1);

function isLight(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex ?? "");
  if (!m) return false;
  const [r, g, b] = m.slice(1).map((x) => parseInt(x, 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 140;
}

export const fieldBorder = (t, focused) =>
  focused ? (isLight(t.background) ? "#7287fd" : "#b4befe") : t.border;
