import { layout, run, settings, shared, setShared, window } from "herdr";

// The node with this id in the shown layout's tree.
export function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

// Layout is needed only before the first measurement and when toggling the rail.
export function narrow(view) {
  view.width ??= findNode(layout(), "sidebar")?.size?.px ?? Infinity;
  return view.width < 160;
}

export function resizeSidebar(view, size, cx) {
  const before = narrow(view);
  view.width = size.width / (settings().zoom || 1);
  if (before !== narrow(view)) cx.notify();
}

export function toggleSidebar() {
  const width = findNode(layout(), "sidebar")?.size?.px;
  const collapsed = width < 160;
  if (!collapsed) setShared("sidebar.width", width);
  setShared("sidebar.collapsed", !collapsed);
  run("layout.resize", {
    id: "sidebar",
    px: collapsed ? (shared("sidebar.width") ?? 268) : window()?.platform === "macos" ? 76 : 44,
  });
}
