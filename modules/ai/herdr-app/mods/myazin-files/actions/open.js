// Opening a file in the centre: one shared tab per space for browsing, and tabs you keep.
// Every viewer has an ID in a shared registry, because a copy of a mod can't name its own
// tab: it records the tab it was opened in, and the sidebar and menus act through that.
import { diffTabIn } from "../changes/tabs.js";
import { panes, run, shared, setShared, spaces } from "herdr";
import { baseName } from "../files/model.js";

// Selects or makes a tab for something the panel opened, and says so in shared state, so
// Myazin Tabs gives that tab the panel as it is now (myazin-tabs syncPanel) rather than the
// tab's own remembered state.
export const OPENED = "myazin-files.opened";
export function panelRun(command, args) {
  setShared(OPENED, Date.now());
  return run(command, args);
}


const VIEWERS = "myazin-files.viewers";
// A line to scroll to, set by link.js just before it opens the file: { path, line, at }.
export const JUMP = "myazin-files.jump";

// The same file: the same path on the same machine. A path alone matches a local file and
// one with that path on another machine.
const sameFile = (a, b) => Boolean(a) && a.path === b.path && (a.on ?? null) === (b.on ?? null);
const OPENING_MS = 1500;
const PRUNE_AFTER_MS = 15000;

export const viewerEntries = () => shared(VIEWERS) ?? {};

// Asks kept on a viewer's entry: enough for a quick run of clicks before it looks.
const MAX_ASKS = 8;

// Which viewer of a space takes a file: one holding it, the one on screen, the one used last.
// `viewers` are [id, entry] pairs (liveViewers).
export function pickViewer(viewers, file, shownTab) {
  const holds = (entry) => (Array.isArray(entry.files) ? entry.files : entry.file ? [entry.file] : []).some((f) => sameFile(f, file));
  return (
    viewers.find(([, entry]) => holds(entry)) ??
    viewers.find(([, entry]) => entry.tab && entry.tab === shownTab) ??
    [...viewers].sort(([, a], [, b]) => (b.usedAt ?? b.at ?? 0) - (a.usedAt ?? a.at ?? 0))[0] ??
    null
  );
}

export const openMethods = {
  setViewer(id, change) {
    // A doc's own state goes on its tab in the host (views/workbench.js docChanged).
    if (this.embedded && id === this.viewerId) return this.docChanged(change);
    const entries = viewerEntries();
    setShared(VIEWERS, { ...entries, [id]: { ...entries[id], ...change } });
  },

  tabIsLive(tab) {
    return panes().some((p) => p.tab === tab && p.mod === "myazin-files");
  },

  viewerIsLive(entry) {
    return entry.tab ? this.tabIsLive(entry.tab) : Date.now() - (entry.at ?? 0) < OPENING_MS;
  },

  // Which space each tab is in, from one look at the spaces.
  tabSpaces() {
    return new Map(spaces().flatMap((s) => (s.tabs ?? []).map((t) => [t.id, s.id])));
  },

  // Whether a viewer's recorded tab is listed in another space. Focus can sit in another
  // space while a viewer opens, and a click selecting that tab would make Herdr switch
  // spaces, so it isn't the viewer's: the viewer looks for its own, and that tab's own viewer
  // can claim it. Only a tab listed elsewhere counts: one not listed yet, as while tabs come
  // back after a restart, is left alone.
  wrongTab(entry, where = this.tabSpaces()) {
    return Boolean(entry.tab) && (where.get(entry.tab) ?? entry.space) !== entry.space;
  },

  liveViewers(space) {
    const where = this.tabSpaces();
    return Object.entries(viewerEntries()).filter(
      ([, entry]) => entry.space === space && this.viewerIsLive(entry) && !this.wrongTab(entry, where),
    );
  },

  // Tabs that have closed take their entries with them. Not at first: after a restart the
  // tabs come back a moment after this runs, and would lose their place in the registry,
  // so a click would open a file again that's already open.
  pruneViewers() {
    if (Date.now() - this.startedAt < PRUNE_AFTER_MS) return;
    const entries = viewerEntries();
    const live = Object.entries(entries).filter(([, entry]) => this.viewerIsLive(entry));
    if (live.length !== Object.keys(entries).length) setShared(VIEWERS, Object.fromEntries(live));
  },

  newViewer(file, space, preview) {
    const id = `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    // Tabs that aren't this one, so it can tell its own when it opens.
    const others = panes()
      .filter((p) => p.mod === "myazin-files")
      .map((p) => p.tab);
    this.setViewer(id, { space, file, preview, tab: null, others, at: Date.now() });
    panelRun("tab.new", {
      space,
      name: baseName(file.path),
      mod: "myazin-files",
      props: { mode: "viewer", viewer: id, space, file },
    });
    return id;
  },

  // A click: the file opens as a file tab of a viewer in this space (views/workbench.js),
  // previewed unless `keep`. A viewer already holding it shows it; else the viewer on screen,
  // else the one used last; with none, a new viewer tab. The viewer hears it through `asks` on
  // its registry entry.
  openFile(file, cx, keep = false) {
    if (this.embedded) {
      this.docOpen(file, keep);
      return cx?.notify();
    }
    const space = spaces().find((s) => s.active)?.id;
    if (!space) return;
    const target = pickViewer(this.liveViewers(space), file, spaces().find((s) => s.id === space)?.tabs?.find((t) => t.active)?.id);
    if (target) {
      const [id, entry] = target;
      const asks = Array.isArray(entry.asks) ? entry.asks.slice(-(MAX_ASKS - 1)) : [];
      const at = Math.max(Date.now(), (asks[asks.length - 1]?.at ?? 0) + 1);
      this.setViewer(id, { asks: [...asks, { at, file: { path: file.path, root: file.root, on: file.on ?? null }, keep }] });
      if (entry.tab) panelRun("tab.select", { id: entry.tab });
    } else this.newViewer(file, space, !keep);
    cx?.notify();
  },

  // A double-click: the file's tab becomes one you keep. A double-click has already been a
  // click, so the ask follows that one's and never makes a second tab.
  keepFile(file, cx) {
    this.openFile(file, cx, true);
  },

  // From the menu: a file tab you keep.
  openInNewTab(file, cx) {
    this.openFile(file, cx, true);
  },

  // Hands a changed file to Myazin Git, the way its own list does. `top` is the Git
  // root, which is what it knows a file by.
  showDiff(target, cx) {
    const space = spaces().find((s) => s.active);
    if (!space || !target.top) return;
    const source = { cwd: target.top, on: target.on ?? null };
    const selection = {
      context: JSON.stringify(source),
      root: target.top,
      on: target.on ?? null,
      path: target.relative,
      scope: target.staged ? "staged" : "unstaged",
      at: Date.now(),
    };
    const entries = shared("myazin-git.diff-tabs") ?? {};
    const tab = diffTabIn(space);
    const name = baseName(target.path);
    setShared("myazin-git.selection", selection);
    setShared("myazin-git.diff-tabs", {
      ...entries,
      [space.id]: { source, selection, pending: tab ? null : Date.now() },
    });
    if (tab) {
      run("tab.rename", { id: tab, name });
      panelRun("tab.select", { id: tab });
    } else
      panelRun("tab.new", {
        space: space.id,
        name,
        mod: "myazin-files",
        props: { mode: "diff", space: space.id, source, selection },
      });
    cx?.notify();
  },
};
