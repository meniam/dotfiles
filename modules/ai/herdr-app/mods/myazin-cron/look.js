// The accent of the myazin-* mods, copied as they keep it (myazin-files/views/ui.js,
// myazin-tabs/views/ui.js): edit one copy, edit them all. Lavender, Catppuccin's (Mocha on a
// dark background, Latte on a light one), never the theme's accent.

// The fill of a selected or active item (a picked option, a toggle that's on): see-through
// lavender, so text stays readable.
export function activeFill(t) {
  const hex = /^#([0-9a-f]{6})/i.exec(t.background ?? "")?.[1] ?? "000000";
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 128 ? "#7287fd33" : "#b4befe2e";
}

// Solid lavender, for a mark that must stand out (the next run on the timeline, a paused row).
export function lavender(t) {
  return activeFill(t).slice(0, 7);
}
