// The spaces list's background work, mixed into Spaces (views/spaces.js): the 250 ms tick,
// Git reads of each checkout, watches on local repos' .git folders, the machine list, and
// the main-space map the agents block reads. Nothing here draws.
import { spaces, panes, machines, hc, shared, setShared, watchFolder, window } from "herdr";
import { readCheckout, partsOf, keyParts, checkoutSnapshot } from "../git/checkouts.js";
import { duration } from "../settings.js";

// Remote checkouts, and local ones that can't be watched, are read this often (git.poll_every).
const GIT_FALLBACK_MS = 60000;
// Catch missed events between one-shot watches.
const WATCH_VERIFY_MS = 300000;
const WATCH_DEBOUNCE_MS = 300;
// How long an ended watch (taken back by Herdr, or cancelled) waits before it is armed again.
const WATCH_REARM_MS = 2000;
// Places looked at together. All at once, a few hundred spaces run out of the
// app's open files, or past a machine core's 16 running execs.
const AT_ONCE = 6;

// Ignore index and object churn. Unknown paths and the root mean a full refresh.
function affectsRefs(dir, path) {
  const relative = path.startsWith(dir + "/") ? path.slice(dir.length + 1) : path;
  return !/^(?:objects(?:\/|$)|(?:worktrees\/[^/]+\/)?index(?:\.lock)?$)/.test(relative);
}

export const gitMethods = {
  checkNew(cx) {
    const now = Date.now();
    if (!window()?.active) {
      if (now < this.nextDiscovery) return;
      this.nextDiscovery = now + 2000;
      return this.discover(cx);
    }
    this.nextDiscovery = 0;
    const sp = spaces();
    const ps = panes();
    const { checkoutKeyBySpace: places, firstPaneBySpace, spaceByTab } = checkoutSnapshot(sp, ps);
    this.prune(places);
    const used = this.used;
    const changes = new Set();
    const counts = new Set();
    const expanded = !this.collapsed();
    // With no remote machines the local list has no header and is always open.
    const folded = this.folded.has(null) && !this.remoteMachines(sp.map((w) => ({ w }))).length
      ? new Set() : this.folded;
    for (const w of sp) {
      if (!this.shown.has(w.id)) this.born[w.id] ??= now;
      const key = places.get(w.id);
      if (expanded && this.showCounts(w.active) && !folded.has(w.machine ?? null)) {
        counts.add(key);
        // Selection can change while a metadata-only read is still running.
        const needsCounts = this.git[key] && this.git[key].ahead === undefined;
        if (!this.countKeys.has(key) && (this.inFlight.has(key) || needsCounts)) changes.add(key);
      }
      const branch = firstPaneBySpace.get(w.id)?.branch;
      if (this.at.has(w.id) && this.at.get(w.id) !== key) changes.add(key);
      if (branch && branch !== this.branches.get(w.id) && this.git[key]?.branch !== branch)
        changes.add(key);
    }
    this.countKeys = counts;
    this.at = places;
    this.branches = new Map(sp.map((w) => [w.id, firstPaneBySpace.get(w.id)?.branch]));
    for (const [repo, watch] of this.watching) {
      if (!watch.due || now < watch.due) continue;
      watch.due = 0;
      for (const key of used) if (this.git[key]?.repo === repo) changes.add(key);
    }
    this.addFinishedWork(changes, ps, spaceByTab, places, used);
    const ms = machines();
    this.addReconnected(changes, used, ms);
    for (const key of changes) {
      if (!used.has(key)) continue;
      if (this.inFlight.has(key)) this.inFlight.set(key, true);
      else this.pending.add(key);
    }

    const every = duration(this.settings.git.poll_every, GIT_FALLBACK_MS);
    for (const key of used) {
      if (this.inFlight.has(key)) continue;
      const info = this.git[key];
      const [machine] = partsOf(key);
      const interval = this.watching.has(info?.repo) ? WATCH_VERIFY_MS : every;
      const due = (info || this.unsure.has(key)) && now - this.checked[key] >= interval;
      if (!(key in this.git) || (due && !folded.has(machine)))
        this.pending.add(key);
    }

    this.updateColors(sp);
    this.adopt(sp);
    this.answerAsk(cx);
    // Parents and Herdr's order depend only on which spaces sit where, what Git said, and the folders.
    const folders = shared("myazin-sidebar.folders") ?? {};
    const sig = `${this.gitVersion}|${this.settings.nest_worktrees}|${[...places].join(";")}|${JSON.stringify(folders)}`;
    const changed = sig !== this.layoutSig;
    if (this.containers && (changed || now >= this.containers.next)) this.containers.update(this, cx, changed);
    if (changed) {
      this.layoutSig = sig;
      this.rememberProjects(sp, folders);
      this.publishParents(sp, places);
      this.reorder();
    } else if (this.orderingDue(now, ms)) {
      this.reorder();
    }
    let redraw = this.machineListChanged;
    this.machineListChanged = false;
    if (!this.refreshing && this.before.size) {
      redraw ||= sp.some((w) => {
        const key = places.get(w.id);
        if (!this.before.has(key) || folded.has(w.machine ?? null)) return false;
        const old = this.before.get(key);
        const next = this.git[key];
        if (old?.repo !== next?.repo || old?.linked !== next?.linked) return true;
        if (this.collapsed()) return false;
        return this.branchLabel(old, w.name) !== this.branchLabel(next, w.name) ||
          (this.showCounts(w.active) && (old?.ahead !== next?.ahead || old?.behind !== next?.behind));
      });
      this.before.clear();
    }
    for (const w of sp) {
      if (this.shown.has(w.id)) continue;
      if (places.get(w.id) in this.git || now - this.born[w.id] > 1500) {
        this.shown.add(w.id);
        redraw = true;
      }
    }
    if (redraw) cx.notify();
    this.refreshGit(cx);
  },

  // A completed command may have changed sibling worktrees' ahead/behind too.
  addFinishedWork(due, paneList, spaceByTab, places, used) {
    const busy = {};
    for (const pane of paneList) {
      if (!pane.terminal || !spaceByTab.has(pane.tab)) continue;
      busy[pane.pane] = pane.status === "working" || !(pane.program?.shell || pane.program?.agent);
      if (this.busy[pane.pane] && !busy[pane.pane]) {
        const key = places.get(spaceByTab.get(pane.tab));
        if (this.watching.has(this.git[key]?.repo)) continue;
        this.sameRepo(key, used).forEach((k) => due.add(k));
      }
    }
    this.busy = busy;
  },

  addReconnected(due, used, ms) {
    const next = {};
    for (const machine of ms) {
      const ready = machine.layout === "ready";
      if (ready && this.ready[machine.name] === false) {
        for (const key of used) if (partsOf(key)[0] === machine.name) due.add(key);
      }
      next[machine.name] = ready;
    }
    this.ready = next;
  },

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  },

  refreshMachines(cx) {
    if (this.loadingMachines || !window()?.active) return;
    this.loadingMachines = true;
    this.lastMachineRead = Date.now();
    cx.spawn(async () => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code !== 0) return;
        const next = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary);
        if (JSON.stringify(this.machines) === JSON.stringify(next)) return;
        this.machines = next;
        this.machineListChanged = true;
      } catch {
        // Keep the last machine list while core is unavailable.
      } finally {
        this.loadingMachines = false;
      }
    });
  },

  // While the window is inactive, only checkouts never read yet are read, once each, so a
  // list started or reloaded in the background (Herdr reloads a mod on every save) still
  // shows its branches. Nothing is polled, and what changed shows once the window is back.
  discover(cx) {
    const { checkoutKeyBySpace: places } = checkoutSnapshot(spaces(), panes());
    this.prune(places);
    this.countKeys.clear();
    if (this.before.size && !this.refreshing) {
      this.before.clear();
      cx.notify();
    }
    for (const key of this.used) if (!(key in this.git) && !this.inFlight.has(key)) this.pending.add(key);
    this.refreshGit(cx, true);
  },

  refreshGit(cx, discovering = false) {
    if (this.refreshing || !this.pending.size) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      try {
        const worker = async () => {
          while (this.pending.size && (discovering || window()?.active)) {
            const key = this.pending.values().next().value;
            this.pending.delete(key);
            this.inFlight.set(key, false);
            try {
              await this.check(key, cx, this.countKeys.has(key));
            } finally {
              const changed = this.inFlight.get(key);
              this.inFlight.delete(key);
              if (changed && this.used.has(key)) this.pending.add(key);
            }
          }
        };
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, this.pending.size) }, worker));
      } finally {
        this.refreshing = false;
      }
    });
  },

  async check(key, cx, withCounts = true) {
    const [on, cwd] = partsOf(key);
    const old = this.git[key];
    try {
      const info = await readCheckout(cwd, on, withCounts);
      if (!this.used.has(key)) return;
      this.git[key] = info;
      this.unsure.delete(key);
      if (info && !on) this.watch(info.repo, cx);
    } catch {
      if (!this.used.has(key)) return;
      this.git[key] ??= null;
      this.unsure.add(key);
    } finally {
      if (this.used.has(key)) {
        this.checked[key] = Date.now();
        if (JSON.stringify(old) !== JSON.stringify(this.git[key])) {
          this.gitVersion++;
          if (!this.before.has(key)) this.before.set(key, old);
        }
      }
    }
  },

  prune(places) {
    const used = new Set([...places.values()].filter((key) => partsOf(key)[1]));
    this.used = used;
    // A checkout can disappear before its first Git read completes.
    for (const key of keyParts.keys()) if (!used.has(key)) keyParts.delete(key);
    for (const id of this.shown) if (!places.has(id)) this.shown.delete(id);
    for (const id of Object.keys(this.born)) if (!places.has(id)) delete this.born[id];
    for (const key of Object.keys(this.git)) {
      if (used.has(key)) continue;
      this.gitVersion++;
      delete this.git[key];
      delete this.checked[key];
      this.unsure.delete(key);
      this.before.delete(key);
    }
    for (const key of this.pending) if (!used.has(key)) this.pending.delete(key);
    const repos = new Set(Object.values(this.git).map((info) => info?.repo));
    for (const [repo, watch] of this.watching) {
      if (repos.has(repo)) continue;
      this.watching.delete(repo);
      watch.pending.cancel();
    }
  },

  // A watch on a local repo's shared .git folder: a relevant change marks the repo
  // due, and the tick reads its checkouts once the batch has settled. An empty batch means
  // Herdr took the watch back (64 are shared by every mod) or cancelled it; the next one is
  // armed after a pause, so a watch that keeps ending at once can't spin, and the repo is
  // read again, since changes made while unwatched would be missed.
  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const [, dir] = JSON.parse(repo);
    const watch = { pending: watchFolder(dir), due: 0 };
    this.watching.set(repo, watch);
    cx.spawn(async (cx) => {
      const pause = (ms) => new Promise((done) => cx.timer.after(ms, done));
      try {
        while (this.watching.get(repo) === watch) {
          const paths = await watch.pending;
          if (this.watching.get(repo) !== watch) return;
          if (!paths?.length) {
            watch.due = Date.now() + WATCH_REARM_MS;
            await pause(WATCH_REARM_MS);
          } else if (paths.some((path) => affectsRefs(dir, path))) {
            watch.due = Date.now() + WATCH_DEBOUNCE_MS;
          }
          if (this.watching.get(repo) !== watch) return;
          watch.pending = watchFolder(dir);
        }
      } catch {
        if (this.watching.get(repo) === watch) this.watching.delete(repo);
      }
    });
  },

  // Tells the agents block, a separate copy, which main space each space belongs
  // to: the repository's open main checkout, else the repository's folder name.
  publishParents(sp, places) {
    const known = sp.map((w) => ({ w, g: this.git[places.get(w.id)] })).filter((r) => r.g);
    const mains = new Map();
    for (const { w, g } of known) if (!g.linked && !mains.has(g.repo)) mains.set(g.repo, w.name);
    const parents = {};
    for (const { w, g } of known) {
      const folder = JSON.parse(g.repo)[1]
        .replace(/\/\.git\/?$/, "")
        .split("/")
        .pop();
      parents[w.id] = { key: g.repo, label: mains.get(g.repo) || folder };
    }
    const text = JSON.stringify(parents);
    if (text === this.parentsText) return;
    this.parentsText = text;
    setShared("myazin-sidebar.space-parents", parents);
  },
};
