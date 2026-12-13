// The order of the spaces list, mixed into Spaces (views/spaces.js): worktrees under their
// main checkout, Herdr's own order kept to match (from the tick only), and the sorts.
import { spaces, panes, machines, run, shared, window } from "herdr";
import { checkoutKey } from "../git/checkouts.js";

// How the spaces list is ordered, picked from the menu beside New space and kept in shared
// state like the agents' sort. Manual is Herdr's own order, the one dragging changes.
export const SPACE_SORTS = [
  { id: "manual", label: "Manual", icon: "grip-vertical" },
  { id: "recent", label: "Recent", icon: "clock" },
  { id: "name", label: "Name", icon: "arrow-down-a-z" },
];
export const spaceSortOf = () => {
  const id = shared("spaces.sort");
  return SPACE_SORTS.find((s) => s.id === id) ?? SPACE_SORTS[0];
};

export const orderMethods = {
  // Spaces in order, each worktree space moved under its main checkout's. Read-only towards
  // Herdr: moving Herdr's own spaces to match is reorder()'s, on the tick.
  ordered() {
    const { sp, out } = this.arrange();
    this.track(sp, Date.now());
    return this.matching(this.sorted(out.filter((r) => this.shown.has(r.w.id))));
  },

  // Rows whose name, branch or repository holds every word of the filter.
  matching(rows) {
    const words = (this.filterText?.() ?? "").split(/\s+/).filter(Boolean);
    if (!words.length) return rows;
    return rows.filter((r) => {
      const hay = `${r.w.name} ${r.g?.branch ?? ""} ${r.g?.name ?? ""}`.toLowerCase();
      return words.every((word) => hay.includes(word));
    });
  },

  // Herdr's own order nests the worktrees too, so the model and the list agree and the
  // number keys pick the space the row shows. Runs from the tick, never from a render.
  // Folders group their spaces in Herdr's order too (a folder's spaces together, folders in
  // their order, then the spaces in none), so the number keys follow the list.
  // The tick has no render frame, so it makes one: folderIndex must place each space by its
  // checkout, as the list does, not by the folder Herdr made it in. Otherwise a space that
  // works elsewhere than it started is put in another folder here and in the list, and each
  // Git refresh undoes a drag inside the list's folder.
  reorder() {
    if (!window()?.active) return;
    const go = () => {
      const { sp, out } = this.arrange();
      const at = this.folderIndex?.(out);
      const filed = at && [...at.values()].some(Boolean);
      if (!this.settings.nest_worktrees && !filed) return;
      this.nest(sp, filed ? this.byFolder(out, at) : out);
    };
    if (this.renderFrame || !this.withFrame) go();
    else this.withFrame(go);
  },

  // Rows grouped by folder within each machine, keeping their order otherwise. A machine's
  // groups go where its first space was, so machines keep their places among each other.
  byFolder(rows, at) {
    const all = shared("myazin-sidebar.folders") ?? {};
    const rank = (r) => {
      const list = all[r.w.machine ?? ""]?.list ?? [];
      const i = list.findIndex((f) => f.id === at.get(r.w.id));
      return i === -1 ? list.length : i;
    };
    const byMachine = new Map();
    for (const r of rows) {
      const m = r.w.machine ?? null;
      if (!byMachine.has(m)) byMachine.set(m, []);
      byMachine.get(m).push(r);
    }
    const sorted = new Map(
      [...byMachine].map(([m, list]) => [
        m,
        list
          .map((r, n) => ({ r, n, k: rank(r) }))
          .sort((a, b) => a.k - b.k || a.n - b.n)
          .map((x) => x.r),
      ]),
    );
    return rows.map((r) => sorted.get(r.w.machine ?? null).shift());
  },

  // The rows before sorting: every space, each worktree under its main checkout's.
  arrange() {
    const f = this.renderFrame;
    const sp = f?.sp ?? spaces();
    const ps = f?.ps ?? panes();
    const keyOf = (w) => f?.checkoutKeyBySpace.get(w.id) ?? checkoutKey(w, ps);
    const ready = (w) =>
      this.shown.has(w.id) ||
      keyOf(w) in this.git ||
      Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => ({ w, i, g: this.git[keyOf(w)] ?? null }));
    // Keep the first main row as the parent even when its worktrees come first.
    const mains = new Set();
    const children = new Map();
    if (this.settings.nest_worktrees) {
      for (const { g } of list) if (g && !g.linked) mains.add(g.repo);
      for (const r of list) {
        if (!r.g?.linked || !mains.has(r.g.repo)) continue;
        if (!children.has(r.g.repo)) children.set(r.g.repo, []);
        children.get(r.g.repo).push(r);
      }
    }
    const out = [];
    for (const r of list) {
      if (r.g?.linked && mains.has(r.g.repo)) continue;
      const kids = r.g && children.get(r.g.repo);
      out.push({ ...r, tree: null, kids: kids?.length ?? 0 });
      if (!kids) continue;
      children.delete(r.g.repo);
      kids.forEach((k, n) => out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    return { sp, out };
  },

  // Move Herdr's spaces so each worktree sits under its main checkout, as
  // Herdr's own sidebar does. The batch is simulated, so later indexes include
  // the earlier moves. A write that lost a race is tried again once the
  // machines answer.
  nest(sp, out) {
    const order = sp.map((w) => w.id);
    const target = out.map((r) => r.w.id);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
      return;
    }
    const ms = this.renderFrame?.ms ?? machines();
    const key = JSON.stringify([order, target, ms]);
    if (this.ordering?.key === key && !this.orderingDue(Date.now(), ms)) return;
    const moved = new Set();
    this.ordering = { key, at: Date.now(), machines: [] };
    for (let i = 0; i < out.length; i++) {
      const from = order.indexOf(out[i].w.id);
      if (from === i) continue;
      run("space.move", { id: out[i].w.id, index: i + 1 });
      moved.add(out[i].w.machine ?? null);
      order.splice(i, 0, order.splice(from, 1)[0]);
    }
    this.ordering.machines = [...moved];
  },

  // The last batch is tried again when the machines that hold the spaces can
  // answer, and not before: a write that Herdr dropped must not be repeated
  // on every redraw.
  orderingDue(now, ms = this.renderFrame?.ms ?? machines()) {
    return (
      this.ordering &&
      now - this.ordering.at >= 1000 &&
      this.ordering.machines.every((name) =>
        ms.some((m) => m.name === name && m.layout === "ready"),
      )
    );
  },

  // Stamps tabs whose state changed. Done and idle count as one: looking at a space whose
  // agent finished turns done into idle, and looking isn't anything happening in it. A tab
  // seen for the first time starts at Herdr's own stamp (0 when nothing has changed since
  // Herdr started).
  track(sp, now) {
    let dirty = false;
    const listed = new Set();
    for (const w of sp)
      for (const tab of w.tabs ?? []) {
        listed.add(tab.id);
        const s = tab.status === "done" ? "idle" : (tab.status ?? null);
        const was = this.changed[tab.id];
        if (was && was.s === s) continue;
        const at = was ? now : Math.max(0, tab.changed_at ?? 0, tab.working_since ?? 0);
        this.changed[tab.id] = { s, at };
        dirty = true;
      }
    if (!dirty) return;
    // Gone and old: the list alone is empty right after a start.
    for (const [k, c] of Object.entries(this.changed))
      if (!listed.has(k) && (!Number.isFinite(c?.at) || now - c.at > 30 * 86400000)) delete this.changed[k];
    try {
      localStorage.setItem("spaces.changed", JSON.stringify(this.changed));
    } catch {}
  },

  // When something in a space last changed state, or 0 when nothing is known.
  since(w) {
    return Math.max(0, ...(w.tabs ?? []).map((tab) => this.changed[tab.id]?.at ?? 0));
  },

  // The rows in the picked order. A main space and its worktrees move together, the worktrees
  // still under it in the same order; for Recent the group goes by its latest change. Ties
  // keep Herdr's order. While a row is pressed the order holds still, so the row under the
  // pointer stays the one pressed.
  sorted(rows) {
    const sort = (this.renderFrame?.sort ?? spaceSortOf()).id;
    if (sort === "manual") {
      this.frozen = null;
      return rows;
    }
    const groups = [];
    for (const r of rows) {
      if (!r.tree) groups.push([]);
      groups.at(-1).push(r);
    }
    const head = (g) => g[0].w.id;
    let keyed;
    if (this.pressed !== null && this.frozen) {
      const at = new Map(this.frozen.map((id, n) => [id, n]));
      keyed = groups.map((g) => ({ g, k: at.get(head(g)) ?? at.size }));
      keyed.sort((a, b) => a.k - b.k);
    } else if (sort === "name") {
      keyed = groups.map((g) => ({ g, k: g[0].w.name }));
      keyed.sort((a, b) => a.k.localeCompare(b.k, undefined, { sensitivity: "base" }));
    } else {
      keyed = groups.map((g) => ({ g, k: Math.max(...g.map((r) => this.since(r.w))) }));
      keyed.sort((a, b) => b.k - a.k);
    }
    this.frozen = keyed.map(({ g }) => head(g));
    return keyed.flatMap(({ g }) => g);
  },
};
