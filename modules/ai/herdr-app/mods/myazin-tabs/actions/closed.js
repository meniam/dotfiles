// Closed tabs without Herdr: their shapes, the argv that starts each pane again, the list.
// actions/reopen.js does the Herdr part; this runs under node (tests/reopen.test.mjs).

export const MAX_CLOSED = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ── Shapes ───────────────────────────────────────────────────────────────────

/** The agent an argv starts, by its program's name: "claude", "codex", "pi", or null. */
export function agentKind(argv) {
  const bin = String(argv?.[0] ?? "").split("/").pop();
  return bin === "claude" || bin === "codex" || bin === "pi" ? bin : null;
}

/** A tab's tree from the layout document as the list keeps it: a split
 *  { split: "right" | "down", children, weight? }, a mod { mod, props, weight? }, or a terminal
 *  whatever `leaf(paneId, address)` gives (null drops it). A container left with one child
 *  becomes that child, with the container's weight. */
export function shapeTree(node, leaf) {
  if (!node) return null;
  const weight = node.size?.weight;
  const withWeight = (shape) => (shape && typeof weight === "number" ? { ...shape, weight } : shape);
  if (node.type === "block") {
    const c = node.content ?? {};
    return withWeight(c.mod ? { mod: c.mod, props: c.props ?? null } : leaf(node.id, c.terminal ?? null));
  }
  const children = (node.children ?? []).map((child) => shapeTree(child, leaf)).filter(Boolean);
  if (!children.length) return null;
  if (children.length === 1) {
    const { weight: _inner, ...only } = children[0];
    return withWeight(only);
  }
  return withWeight({ split: node.type === "column" ? "down" : "right", children });
}

/** Pane ids of a document tree's blocks. */
export function blockIds(node, out = []) {
  if (!node) return out;
  if (node.type === "block") out.push(node.id);
  for (const child of node.children ?? []) blockIds(child, out);
  return out;
}

export const firstLeaf = (shape) => (shape?.children ? firstLeaf(shape.children[0]) : shape);
export const leaves = (shape) => (shape?.children ? shape.children.flatMap(leaves) : shape ? [shape] : []);

/** Copies `saved`'s weights onto the document tree `node` where their shapes match. Returns
 *  whether anything changed. Single-child containers fold the way shapeTree folds them. */
export function copyWeights(node, saved) {
  const fold = (n) => {
    let outer = n, inner = n;
    while (inner?.type !== "block" && inner?.children?.length === 1) inner = inner.children[0];
    return { outer, inner };
  };
  const { inner } = fold(node);
  if (!saved?.children || inner?.type === "block") return false;
  const kids = inner.children ?? [];
  if (kids.length !== saved.children.length) return false;
  if ((inner.type === "column" ? "down" : "right") !== saved.split) return false;
  let changed = false;
  kids.forEach((kid, i) => {
    const want = saved.children[i].weight;
    const { outer } = fold(kid);
    if (typeof want === "number" && outer.size?.weight !== want) {
      outer.size = { ...(outer.size ?? {}), weight: want };
      changed = true;
    }
    changed = copyWeights(kid, saved.children[i]) || changed;
  });
  return changed;
}

// ── Commands ─────────────────────────────────────────────────────────────────

// Flags that pick a session, and whether they take a value (true) or may (maybe).
const CLAUDE_FLAGS = { "--resume": "maybe", "-r": "maybe", "--continue": false, "-c": false, "--session-id": true, "--fork-session": false };
const PI_FLAGS = { "--session": true, "--session-id": true, "--fork": true, "--continue": false, "-c": false, "--resume": false, "-r": false };

function dropFlags(args, flags) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const flag = arg.split("=")[0];
    if (!(flag in flags)) { out.push(arg); continue; }
    const next = args[i + 1];
    if (!arg.includes("=") && flags[flag] && next !== undefined && (flags[flag] === true || !next.startsWith("-"))) i++;
  }
  return out;
}

/** The argv that starts an agent again on `session`; without one, the argv it had. */
export function resumeArgv(argv, session) {
  const [bin, ...rest] = (argv ?? []).filter((a) => a !== "");
  if (!bin) return [];
  const kind = agentKind([bin]);
  if (!session || !kind) return [bin, ...rest];
  if (kind === "claude") return [bin, ...dropFlags(rest, CLAUDE_FLAGS), "--resume", session];
  if (kind === "pi") return [bin, ...dropFlags(rest, PI_FLAGS), "--session", session];
  // codex [resume [id | --last]] [options]
  const args = rest[0] === "resume" ? rest.slice(1).filter((a) => a !== "--last" && !UUID.test(a)) : rest;
  return [bin, "resume", session, ...args];
}

/** A pane's argv: its shell, in its folder, running `leaf.run` first when it has one, and the
 *  shell staying after it, as a terminal where the program was typed. */
export function launchArgv(leaf) {
  const shell = leaf.shell || "/bin/zsh";
  const cwd = leaf.cwd ?? "";
  const cmd = leaf.run ?? [];
  if (!cmd.length) return [shell, "-lc", 'cd -- "$1" 2>/dev/null; exec "$0" -l', shell, cwd];
  // Interactive, so the program is found on the PATH .zshrc builds.
  return [shell, "-lic", 'cd -- "$1" 2>/dev/null; shift; "$@"; exec "$0" -l', shell, cwd, ...cmd];
}

// ── The list ─────────────────────────────────────────────────────────────────

/** Where the list lives: shared, so the Recently closed popup (another copy) sees it too. */
export const CLOSED_KEY = "myazin-tabs.closed";

/** The saved list (an array, or its JSON), or an empty one when it is missing or not one. */
export function loadClosed(saved) {
  let list = saved;
  if (typeof saved === "string") {
    try { list = JSON.parse(saved); } catch { return []; }
  }
  return Array.isArray(list) ? list.filter((e) => e && typeof e.id === "string" && e.root) : [];
}

/** `list` with `entry` first, without an older entry for the same tab, at most `keep` long. */
export function pushClosed(list, entry, keep = MAX_CLOSED) {
  return [entry, ...list.filter((e) => e.id !== entry.id)].slice(0, Math.max(1, keep));
}

/** What a row of the list says about the tab: its programs, "Claude Code · zsh". */
export function describe(entry) {
  const names = leaves(entry.root).map((l) => l.mod ?? l.program ?? "shell");
  return [...new Set(names)].join(" · ");
}
