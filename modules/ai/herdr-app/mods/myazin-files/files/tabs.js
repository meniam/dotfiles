// The files a viewer tab holds as tabs of its own (views/workbench.js draws them). Pure data:
// a layout is one or two sides, each a row of tabs and the active one, and which side has the
// keyboard. Every change makes a new layout; none of them reads Herdr or the disk.
//
//   { sides: [{ tabs: [Tab], active }], split: null | "right" | "down", focus: 0 | 1 }
//   Tab: { id, file: { path, root, on }, preview, pinned, view: { markdown, editing, side, display } }
//
// A preview tab (a single click) is replaced by the next single click on that side; a double
// click, an edit or a pin keeps it. Pinned tabs come first on their side. A file is open once
// across both sides: opening it again goes to its tab.

export const MAX_TABS = 40;
export const MAX_PATH = 4096;
const MAX_ON = 256;
const MARKDOWN = new Set(["preview", "rich", "code"]);
// CSV, SVG and HTML: drawn, or their source (views/previews.js).
const DISPLAY = new Set(["preview", "source"]);
const ID = /^t[a-z0-9]{1,24}$/;

export const sameFile = (a, b) => Boolean(a && b) && a.path === b.path && (a.on ?? null) === (b.on ?? null);

export const emptyLayout = () => ({ sides: [{ tabs: [], active: null }], split: null, focus: 0 });

let counter = 0;
export const newTabId = () => `t${Date.now().toString(36)}${(counter++ % 1296).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const pinnedCount = (side) => side.tabs.filter((t) => t.pinned).length;

// Where a tab is: { side, index }, or null.
export function findTab(layout, id) {
  for (let s = 0; s < layout.sides.length; s++) {
    const index = layout.sides[s].tabs.findIndex((t) => t.id === id);
    if (index >= 0) return { side: s, index, tab: layout.sides[s].tabs[index] };
  }
  return null;
}

export function findFile(layout, file) {
  for (let s = 0; s < layout.sides.length; s++) {
    const index = layout.sides[s].tabs.findIndex((t) => sameFile(t.file, file));
    if (index >= 0) return { side: s, index, tab: layout.sides[s].tabs[index] };
  }
  return null;
}

export const activeTab = (layout, side = layout.focus) => {
  const s = layout.sides[side];
  return s?.tabs.find((t) => t.id === s.active) ?? null;
};

export const allTabs = (layout) => layout.sides.flatMap((s) => s.tabs);

const copy = (layout) => ({ ...layout, sides: layout.sides.map((s) => ({ ...s, tabs: [...s.tabs] })) });
const cleanFile = (file) => ({ path: file.path, root: file.root || file.path.slice(0, file.path.lastIndexOf("/")) || "/", on: file.on ?? null });

// Opens `file`: its tab if it's open on either side, else the side's preview tab takes it
// (`canReplace(tab)` says whether that tab may let its file go: not with unsaved edits), else a
// new tab after the active one. `keep` makes the tab one you keep. At MAX_TABS across both
// sides a new tab isn't made: `full` says so, and no tab closes to make room. Answers
// { layout, id, created, replaced, full }: `replaced` is the preview tab's id when its file
// changed.
export function openTab(layout, file, { keep = false, side = layout.focus, id = newTabId(), canReplace = () => true } = {}) {
  const next = copy(layout);
  const found = findFile(next, file);
  if (found) {
    const s = next.sides[found.side];
    if (keep && found.tab.preview) s.tabs[found.index] = { ...found.tab, preview: false };
    s.active = found.tab.id;
    next.focus = found.side;
    return { layout: next, id: found.tab.id, created: false, replaced: null };
  }
  side = Math.max(0, Math.min(next.sides.length - 1, side));
  const s = next.sides[side];
  next.focus = side;
  const preview = s.tabs.findIndex((t) => t.preview && !t.pinned);
  if (preview >= 0 && canReplace(s.tabs[preview])) {
    const old = s.tabs[preview];
    s.tabs[preview] = { ...old, file: cleanFile(file), preview: !keep, view: {} };
    s.active = old.id;
    return { layout: next, id: old.id, created: false, replaced: old.id };
  }
  // Nothing closes by itself: past the limit the file isn't opened, and the caller says so.
  if (allTabs(next).length >= MAX_TABS) return { layout, id: null, created: false, replaced: null, full: true };
  // A preview tab that can't let its file go (unsaved edits) becomes one you keep, so the side
  // still has one preview.
  if (preview >= 0) s.tabs[preview] = { ...s.tabs[preview], preview: false };
  const tab = { id, file: cleanFile(file), preview: !keep, pinned: false, view: {} };
  const at = s.tabs.findIndex((t) => t.id === s.active);
  const index = Math.max(at + 1, pinnedCount(s));
  s.tabs.splice(Math.min(index, s.tabs.length), 0, tab);
  s.active = tab.id;
  return { layout: next, id: tab.id, created: true, replaced: null };
}

export function updateTab(layout, id, change) {
  const found = findTab(layout, id);
  if (!found) return layout;
  const next = copy(layout);
  const tab = { ...found.tab, ...change };
  if (change.view) tab.view = { ...found.tab.view, ...change.view };
  if (tab.pinned) tab.preview = false;
  next.sides[found.side].tabs[found.index] = tab;
  return next;
}

export const keepTab = (layout, id) => updateTab(layout, id, { preview: false });

// Pinned tabs come first: pinning moves a tab to the end of the pinned ones, unpinning to
// just after them.
export function pinTab(layout, id, pinned = true) {
  const found = findTab(layout, id);
  if (!found || found.tab.pinned === pinned) return layout;
  const next = copy(layout);
  const s = next.sides[found.side];
  s.tabs.splice(found.index, 1);
  const tab = { ...found.tab, pinned, preview: false };
  s.tabs.splice(pinnedCount(s), 0, tab);
  return next;
}

export function activate(layout, id) {
  const found = findTab(layout, id);
  if (!found) return layout;
  const next = copy(layout);
  next.sides[found.side].active = id;
  next.focus = found.side;
  return next;
}

export function focusSide(layout, side) {
  if (side < 0 || side >= layout.sides.length || side === layout.focus) return layout;
  return { ...layout, focus: side };
}

// Moves a tab to `index` of side `toSide`, before the tab now there. A pinned tab stays among
// the pinned ones and the rest after them. A side left empty closes. Answers the layout.
export function moveTab(layout, id, toSide, index) {
  const found = findTab(layout, id);
  if (!found || toSide < 0 || toSide >= layout.sides.length) return layout;
  let next = copy(layout);
  const from = next.sides[found.side];
  from.tabs.splice(found.index, 1);
  if (found.side === toSide && index > found.index) index--;
  const to = next.sides[toSide];
  const pins = pinnedCount(to);
  const lo = found.tab.pinned ? 0 : pins;
  const hi = found.tab.pinned ? pins : to.tabs.length;
  // A side holds one preview tab: one dragged beside another becomes a tab you keep.
  const tab = found.tab.preview && to.tabs.some((t) => t.preview) ? { ...found.tab, preview: false } : found.tab;
  to.tabs.splice(Math.max(lo, Math.min(hi, index)), 0, tab);
  to.active = id;
  next.focus = toSide;
  if (found.side !== toSide && from.active === id) from.active = neighbour(from.tabs, found.index);
  if (!from.tabs.length && next.sides.length > 1) next = dropSide(next, found.side);
  return next;
}

const neighbour = (tabs, index) => (tabs[Math.min(index, tabs.length - 1)] ?? null)?.id ?? null;

function dropSide(layout, side) {
  const next = copy(layout);
  next.sides.splice(side, 1);
  next.split = null;
  next.focus = 0;
  return next;
}

// Closes a tab; its neighbour on the right, else the left, becomes active. A split side left
// empty closes.
export function closeTab(layout, id) {
  const found = findTab(layout, id);
  if (!found) return layout;
  let next = copy(layout);
  const s = next.sides[found.side];
  s.tabs.splice(found.index, 1);
  if (s.active === id) s.active = neighbour(s.tabs, found.index);
  if (!s.tabs.length && next.sides.length > 1) next = dropSide(next, found.side);
  return next;
}

// A second side, to the right or below. The active tab moves there when its side keeps
// another; with only one tab the new side starts empty and takes the keyboard, so the next
// file opened goes there. A split layout only changes direction.
export function splitLayout(layout, dir) {
  if (dir !== "right" && dir !== "down") return layout;
  if (layout.sides.length > 1) return { ...layout, split: dir };
  const next = copy(layout);
  const s = next.sides[0];
  const side = { tabs: [], active: null };
  const index = s.tabs.findIndex((t) => t.id === s.active);
  if (index >= 0 && s.tabs.length > 1) {
    const [tab] = s.tabs.splice(index, 1);
    side.tabs.push(tab);
    side.active = tab.id;
    s.active = neighbour(s.tabs, index);
  }
  next.sides.push(side);
  next.split = dir;
  next.focus = 1;
  return next;
}

// One side again: the second side's tabs join the first, pinned ones among the pinned. No
// tab is lost: a second preview tab becomes one you keep.
export function unsplit(layout) {
  if (layout.sides.length < 2) return layout;
  const [a, b] = layout.sides;
  const hasPreview = a.tabs.some((t) => t.preview);
  const fromB = b.tabs.map((t) => (t.preview && hasPreview ? { ...t, preview: false } : t));
  const pinned = [...a.tabs.filter((t) => t.pinned), ...fromB.filter((t) => t.pinned)];
  const rest = [...a.tabs.filter((t) => !t.pinned), ...fromB.filter((t) => !t.pinned)];
  const tabs = [...pinned, ...rest];
  const want = layout.focus === 1 ? b.active : a.active;
  return { sides: [{ tabs, active: tabs.some((t) => t.id === want) ? want : tabs[0]?.id ?? null }], split: null, focus: 0 };
}

// ---- saving ----

// What's kept between runs: names, places and modes, never what's in the files.
export function serializeLayout(layout) {
  return {
    v: 1,
    split: layout.split,
    focus: layout.focus,
    sides: layout.sides.map((s) => ({
      active: s.active,
      tabs: s.tabs.map((t) => ({
        id: t.id,
        file: { path: t.file.path, root: t.file.root, on: t.file.on ?? null },
        ...(t.preview ? { preview: true } : {}),
        ...(t.pinned ? { pinned: true } : {}),
        ...(viewOf(t.view) ? { view: viewOf(t.view) } : {}),
      })),
    })),
  };
}

function viewOf(view) {
  if (!view || typeof view !== "object") return null;
  const out = {};
  if (MARKDOWN.has(view.markdown)) out.markdown = view.markdown;
  if (view.editing === true) out.editing = true;
  if (view.side === true) out.side = true;
  if (DISPLAY.has(view.display)) out.display = view.display;
  return Object.keys(out).length ? out : null;
}

const goodPath = (p) => typeof p === "string" && p.startsWith("/") && p.length <= MAX_PATH && !p.includes("\0") && !/(^|\/)\.\.?(\/|$)/.test(p.slice(1));

// A saved layout, checked field by field: anything out of shape is dropped, and nothing
// beyond the known fields is carried. Answers a layout, or null when nothing usable is left.
export function validateLayout(raw) {
  if (!raw || typeof raw !== "object" || raw.v !== 1 || !Array.isArray(raw.sides)) return null;
  const seen = [];
  const ids = new Set();
  const sides = [];
  for (const side of raw.sides.slice(0, 2)) {
    if (!side || typeof side !== "object" || !Array.isArray(side.tabs)) continue;
    const tabs = [];
    let preview = false;
    for (const t of side.tabs.slice(0, MAX_TABS * 4)) {
      if (!t || typeof t !== "object" || typeof t.id !== "string" || !ID.test(t.id) || ids.has(t.id)) continue;
      const f = t.file;
      if (!f || typeof f !== "object" || !goodPath(f.path)) continue;
      const on = f.on ?? null;
      if (on !== null && (typeof on !== "string" || !on || on.length > MAX_ON)) continue;
      const root = goodPath(f.root) && (f.path === f.root || f.path.startsWith(f.root.endsWith("/") ? f.root : `${f.root}/`)) ? f.root : f.path.slice(0, f.path.lastIndexOf("/")) || "/";
      const file = { path: f.path, root, on };
      if (seen.some((s) => sameFile(s, file))) continue;
      const pinned = t.pinned === true;
      const isPreview = t.preview === true && !pinned && !preview;
      preview ||= isPreview;
      seen.push(file);
      ids.add(t.id);
      tabs.push({ id: t.id, file, preview: isPreview, pinned, view: viewOf(t.view) ?? {} });
    }
    // Pinned ones first, as they were kept.
    tabs.sort((a, b) => Number(b.pinned) - Number(a.pinned));
    const active = tabs.some((t) => t.id === side.active) ? side.active : tabs[0]?.id ?? null;
    sides.push({ tabs, active });
  }
  // Over the limit, the active and pinned tabs stay and the rest go from the end.
  let count = sides.reduce((n, s) => n + s.tabs.length, 0);
  for (let s = sides.length - 1; s >= 0 && count > MAX_TABS; s--) {
    const side = sides[s];
    for (let i = side.tabs.length - 1; i >= 0 && count > MAX_TABS; i--) {
      if (side.tabs[i].pinned || side.tabs[i].id === side.active) continue;
      side.tabs.splice(i, 1);
      count--;
    }
  }
  for (let s = sides.length - 1; s >= 0 && count > MAX_TABS; s--) {
    const side = sides[s];
    for (let i = side.tabs.length - 1; i >= 0 && count > MAX_TABS; i--) {
      if (side.tabs[i].id === side.active) continue;
      side.tabs.splice(i, 1);
      count--;
    }
  }
  const used = sides.filter((s) => s.tabs.length);
  if (!used.length) return null;
  const split = used.length === 2 && (raw.split === "right" || raw.split === "down") ? raw.split : null;
  const kept = split ? used : [used[0]];
  const focus = split && raw.focus === 1 ? 1 : 0;
  return { sides: kept, split, focus };
}

// The store: { [viewer id]: { at, space, layout } }, at most MAX_SAVED viewers and
// MAX_STORE characters, the least recently used going first.
export const MAX_SAVED = 48;
export const MAX_STORE = 200000;

export function readStore(text) {
  let raw;
  try {
    raw = JSON.parse(text ?? "{}");
  } catch {
    return {};
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out = {};
  for (const [id, entry] of Object.entries(raw).slice(0, MAX_SAVED * 2)) {
    if (!/^v[a-z0-9]{1,40}$/.test(id) || !entry || typeof entry !== "object") continue;
    const layout = validateLayout(entry.layout);
    if (!layout) continue;
    out[id] = { at: Number.isFinite(entry.at) ? entry.at : 0, space: typeof entry.space === "string" ? entry.space.slice(0, 256) : null, layout: serializeLayout(layout) };
  }
  return out;
}

export function writeStore(store, id, space, layout, now = Date.now()) {
  const next = { ...store };
  if (layout && allTabs(layout).length) next[id] = { at: now, space: space ?? null, layout: serializeLayout(layout) };
  else delete next[id];
  let ids = Object.keys(next).sort((a, b) => next[b].at - next[a].at);
  for (const old of ids.slice(MAX_SAVED)) delete next[old];
  ids = ids.slice(0, MAX_SAVED);
  let text = JSON.stringify(next);
  while (text.length > MAX_STORE && ids.length > 1) {
    const old = ids.pop();
    if (old === id) {
      ids.unshift(old);
      if (ids.length < 2) break;
      continue;
    }
    delete next[old];
    text = JSON.stringify(next);
  }
  // One layout alone too big: its tabs go from the end, the active and pinned ones last.
  const own = next[id]?.layout;
  if (own && text.length > MAX_STORE) {
    const order = [];
    for (const pass of [(t, s) => !t.pinned && t.id !== s.active, (t, s) => t.id !== s.active])
      for (const s of [...own.sides].reverse())
        for (const t of [...s.tabs].reverse()) if (pass(t, s) && !order.includes(t)) order.push(t);
    for (const t of order) {
      if (text.length <= MAX_STORE) break;
      for (const s of own.sides) s.tabs = s.tabs.filter((x) => x !== t);
      text = JSON.stringify(next);
    }
    if (text.length > MAX_STORE) {
      delete next[id];
      text = JSON.stringify(next);
    }
  }
  return { store: next, text };
}
