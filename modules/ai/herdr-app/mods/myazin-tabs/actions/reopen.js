// Reopening closed tabs (cmd-shift-t, "myazin-tabs.reopen"; "list:closed" lists them).
// The bar keeps a snapshot of every local tab: its split tree from the core's layout document
// (doc "herdr-app": rows, columns, weights, terminal and mod leaves), each terminal's folder,
// shell, foreground program and pane name, an agent's session, and the side panel the tab had.
// When a tab is gone, its last snapshot goes first on the list of closed tabs (localStorage
// "closed", reopen.keep of them). Reopening builds the tree again with tab.new and pane.split
// through `herdr-app do` (it answers with the new ids), writes the old weights back into the
// document and starts each agent again on its session: Claude Code (--resume, the id from
// ~/.claude/sessions/<pid>.json), Codex (resume <id>) and pi (--session <id>), the last two
// found as the newest session file for that folder written since the agent started. Other
// programs aren't run again: an editor or a server could do harm twice. Their pane gets a shell.
// The pure part (shapes, argv, the list) is actions/closed.js.
import { exec, readTextFile, home, notify, spaces, panes, terminals, shared, setShared, run, checking } from "herdr";
import { agentKind, shapeTree, blockIds, firstLeaf, copyWeights, resumeArgv, launchArgv, loadClosed, pushClosed, CLOSED_KEY } from "./closed.js";

// How often a running agent's session is looked up again (/clear, /new start a new one).
const SESSION_MS = 15000;
// The layout document is read again this often, and soon after the tabs or panes change.
const DOC_MS = 10000;

// ── Talking to Herdr ─────────────────────────────────────────────────────────

const HELLO = '{"jsonrpc":"2.0","id":1,"method":"hello","params":{}}';

/** One request to the core (`hc connect`). */
async function core(method, params) {
  const req = JSON.stringify({ jsonrpc: "2.0", id: 2, method, params });
  const r = await exec("/bin/sh", ["-c", 'printf "%s\\n" "$1" "$2" | hc connect', "sh", HELLO, req], { timeout: 5000 });
  for (const line of r.stdout.split("\n")) {
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg?.id !== 2) continue;
    if (msg.error) throw new Error(msg.error.data?.kind ?? msg.error.message);
    return msg.result;
  }
  throw new Error(r.stderr.trim() || `hc connect gave no answer to ${method}`);
}

/** A window command that answers with what it made (tab, pane, terminal). */
async function app(command, args) {
  const r = await exec("herdr-app", ["do", command, JSON.stringify(args)], { timeout: 10000 });
  let out = null;
  try { out = JSON.parse(r.stdout); } catch { /* reported below */ }
  if (r.code !== 0 || !out || out.error) throw new Error(out?.error ?? (r.stderr.trim() || `${command} failed`));
  return out;
}

// Codex and pi write a session file once the first message is sent: the newest one for the
// folder written since the agent started is its session. macOS tools by path: GNU ones on the
// PATH read other flags.
const FIND_SESSION = `
kind=$1 pid=$2 cwd=$3
start=$(LC_ALL=C /bin/ps -o lstart= -p "$pid" | /usr/bin/sed "s/ *$//") && [ -n "$start" ] || exit 0
since=$(LC_ALL=C /bin/date -j -f "%a %b %e %T %Y" "$start" +%s 2>/dev/null) || exit 0
case $kind in codex) dir=$HOME/.codex/sessions ;; pi) dir=$HOME/.pi/agent/sessions ;; *) exit 0 ;; esac
[ -d "$dir" ] || exit 0
/usr/bin/find "$dir" -name '*.jsonl' -mtime -3 -exec /usr/bin/stat -f '%m %N' {} + 2>/dev/null | /usr/bin/sort -rn | while read -r m f; do
  [ "$m" -ge "$since" ] || break
  /usr/bin/head -n 1 "$f" | /usr/bin/grep -qF "\\"cwd\\":\\"$cwd\\"" || continue
  b=$(/usr/bin/basename "$f" .jsonl)
  case $kind in codex) echo "$b" | /usr/bin/grep -oE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' ;; pi) echo "\${b#*_}" ;; esac
  break
done`;

async function findSession(kind, pid, cwd) {
  if (kind === "claude") {
    const text = await readTextFile(`${home()}/.claude/sessions/${pid}.json`);
    const info = text ? JSON.parse(text) : null;
    const id = info?.sessionId;
    if (typeof id !== "string" || !id || !info.cwd) return null;
    // A session nobody wrote to yet has no transcript, and --resume would fail on it.
    const transcript = `${home()}/.claude/projects/${info.cwd.replace(/[^A-Za-z0-9]/g, "-")}/${id}.jsonl`;
    const r = await exec("/bin/test", ["-s", transcript], { timeout: 5000 });
    return r.code === 0 ? id : null;
  }
  if (!cwd) return null;
  const r = await exec("/bin/sh", ["-c", FIND_SESSION, "sh", kind, String(pid), cwd], { timeout: 10000 });
  const id = r.stdout.trim().split("\n")[0];
  return id || null;
}

const wait = (cx, ms) => new Promise((done) => cx.timer.after(ms, done));

export const reopenMethods = {
  /** Every second: notes which tabs are gone since the last look and keeps the snapshot inputs
   *  fresh. Gone means gone from a local space; another machine's tabs only go offline. */
  watchTabs(cx) {
    if (checking()) return;
    const all = spaces();
    if (!all.length) return; // Starting or restoring: nothing is decided then.
    const alive = new Map();
    for (const space of all) {
      if (space.machine) continue;
      for (const tab of space.tabs ?? []) alive.set(tab.id, { tab, space: space.id });
    }
    if (this.alive) for (const [id, was] of this.alive) if (!alive.has(id)) this.rememberClosed(id, was);
    this.alive = alive;
    const byTab = new Map();
    for (const pane of panes()) {
      if (!alive.has(pane.tab)) continue;
      if (!byTab.has(pane.tab)) byTab.set(pane.tab, []);
      byTab.get(pane.tab).push(pane);
    }
    this.alivePanes = byTab;
    const shape = [...byTab].map(([tab, list]) => `${tab}:${list.map((p) => p.pane).join(",")}`).join(";");
    if (shape !== this.aliveShape) { this.aliveShape = shape; this.docDue = 0; }
    if (Date.now() >= (this.docDue ?? 0)) this.refreshSnapshots(cx);
  },

  /** Reads the layout document, the terminals' programs and the agents' sessions. */
  async refreshSnapshots(_cx) {
    if (this.refreshing) return;
    this.refreshing = true;
    this.docDue = Date.now() + DOC_MS;
    try {
      const { value } = await core("doc.get", { name: "herdr-app" });
      const trees = new Map();
      for (const space of value?.spaces ?? []) for (const tab of space.tabs ?? []) trees.set(tab.id, tab.root);
      this.trees = trees;
      this.terms ??= new Map();
      const live = new Map(terminals().filter((t) => t.state === "live").map((t) => [t.address, t]));
      for (const address of this.terms.keys()) if (!live.has(address)) this.terms.delete(address);
      this.sessions ??= new Map();
      const agentPanes = [...(this.alivePanes?.values() ?? [])].flat().filter((p) => p.terminal && p.program?.agent);
      for (const [address, t] of live) {
        const known = this.terms.get(address) ?? {};
        this.terms.set(address, { ...known, argv: t.argv ?? known.argv, foreground: t.foreground ?? known.foreground });
      }
      for (const pane of agentPanes) {
        let info = this.terms.get(pane.terminal) ?? {};
        // `hc ls` leaves out what runs in front; `hc get` has it.
        if (!live.get(pane.terminal)?.foreground) {
          const r = await exec("hc", ["get", pane.terminal, "--json"], { timeout: 5000 });
          try {
            const got = JSON.parse(r.stdout);
            info = { argv: got.argv, foreground: got.foreground };
            this.terms.set(pane.terminal, info);
          } catch { /* left as it was */ }
        }
        const fg = info.foreground;
        const kind = agentKind(fg?.argv);
        if (!fg?.pid || !kind) continue;
        const seen = this.sessions.get(fg.pid);
        if (seen && Date.now() - seen.at < SESSION_MS) continue;
        const id = await findSession(kind, fg.pid, fg.cwd ?? pane.cwd).catch(() => null);
        this.sessions.set(fg.pid, { id: id ?? seen?.id ?? null, at: Date.now() });
      }
      const pids = new Set([...this.terms.values()].map((t) => t.foreground?.pid));
      for (const pid of this.sessions.keys()) if (!pids.has(pid)) this.sessions.delete(pid);
    } catch (error) {
      console.warn(`myazin-tabs: couldn't read the layout for reopening: ${error?.message ?? error}`);
    } finally {
      this.refreshing = false;
    }
  },

  /** What a terminal pane was, from the last look. */
  leafOf(pane, address) {
    const term = this.terms?.get(address) ?? {};
    const fg = term.foreground;
    const kind = agentKind(fg?.argv) ?? (pane?.program?.agent ? agentKind([pane.program.key]) : null);
    const session = fg?.pid ? this.sessions?.get(fg.pid)?.id ?? null : null;
    const shellArgv = term.argv?.[0] && /(^|\/)(zsh|bash|fish|sh|nu)$/.test(term.argv[0]) ? term.argv[0] : null;
    return {
      cwd: pane?.cwd ?? fg?.cwd ?? null,
      shell: shellArgv,
      name: pane?.name ?? null,
      program: pane?.program?.name ?? null,
      agent: kind,
      session,
      run: kind && fg?.argv ? resumeArgv(fg.argv, this.settings.reopen.resume ? session : null) : null,
    };
  },

  rememberClosed(id, was) {
    const seen = this.alivePanes?.get(id) ?? [];
    if (!seen.length) return;
    const byPane = new Map(seen.map((p) => [p.pane, p]));
    const tree = this.trees?.get(id);
    // A tree read before the last split or close says less than the panes seen: then the
    // panes, side by side.
    const ids = blockIds(tree);
    const fresh = tree && ids.length === seen.length && ids.every((p) => byPane.has(p));
    const leaf = (paneId, address) => {
      const pane = byPane.get(paneId);
      return pane?.mod ? null : this.leafOf(pane, address ?? pane?.terminal);
    };
    const root = fresh
      ? shapeTree(tree, leaf)
      : shapeTree({ type: "row", children: seen.map((p) => ({ type: "block", id: p.pane, content: p.mod ? { mod: p.mod, props: null } : { terminal: p.terminal } })) }, leaf);
    if (!root) return;
    const record = /** @type {any} */ (shared("myazin-tabs.names"))?.[id];
    const keepName = was.tab.named && (this.settings.tabs.naming !== "auto" || record?.manual);
    const entry = {
      id, space: was.space, name: was.tab.name, named: Boolean(keepName),
      closedAt: Date.now(), panel: id in (this.panels ?? {}) ? this.panels[id] : undefined, root,
    };
    setShared(CLOSED_KEY, pushClosed(loadClosed(shared(CLOSED_KEY)), entry, this.settings.reopen.keep));
  },

  /** Opens the closed tab `index` places down the list (0: the last one closed). */
  async reopen(cx, index = 0) {
    if (this.reopening) return;
    const list = loadClosed(shared(CLOSED_KEY));
    const entry = list[index];
    if (!entry) return notify({ title: "No closed tabs", body: "Nothing to reopen.", level: "info", timeout: 3000 });
    this.reopening = true;
    const save = (next) => setShared(CLOSED_KEY, next);
    save(list.filter((_, i) => i !== index));
    try {
      const all = spaces();
      const space = all.find((s) => s.id === entry.space) ?? all.find((s) => s.active && !s.machine);
      // tab.new takes a folder and wraps argv in the login shell itself, which stays after it;
      // pane.split takes neither, so a split gets launchArgv's shell.
      const args = (leaf, tab) => (leaf.mod
        ? { mod: leaf.mod, ...(leaf.props ? { props: leaf.props } : {}) }
        : tab
          ? { ...(leaf.cwd ? { folder: leaf.cwd } : {}), ...(leaf.run?.length ? { argv: leaf.run } : {}) }
          : { argv: launchArgv(leaf) });
      const made = await app("tab.new", { ...(space ? { space: space.id } : {}), ...(entry.named ? { name: entry.name } : {}), ...args(firstLeaf(entry.root), true), focus: true });
      const tab = made.tab;
      let pane = made.pane ?? null;
      for (let i = 0; !pane && i < 20; i++) {
        pane = panes().find((p) => p.tab === tab)?.pane ?? null;
        if (!pane) await wait(cx, 100);
      }
      if (!pane) throw new Error("the new tab has no pane");
      // focus shows the tab in its space, but not that space.
      if (space && !space.active) { run("space.select", { id: space.id }); run("tab.select", { id: tab }); }
      // Siblings first, then each one's own splits: splitting the last sibling the same way
      // keeps them in one row (or column), in order.
      const grow = async (shape, at) => {
        if (!shape.children) {
          if (shape.name) await app("pane.rename", { pane: at, name: shape.name }).catch(() => null);
          return;
        }
        const spots = [at];
        for (let i = 1; i < shape.children.length; i++) {
          const r = await app("pane.split", { pane: spots[i - 1], direction: shape.split, ...args(firstLeaf(shape.children[i]), false) });
          spots.push(r.pane);
        }
        for (let i = 0; i < shape.children.length; i++) await grow(shape.children[i], spots[i]);
      };
      await grow(entry.root, pane);
      await this.restoreWeights(tab, entry.root);
      this.restorePanel(tab, entry.panel);
    } catch (error) {
      save(pushClosed(loadClosed(shared(CLOSED_KEY)), entry, this.settings.reopen.keep));
      notify({ title: "Couldn't reopen the tab", body: String(error?.message ?? error), level: "error", timeout: 6000 });
    } finally {
      this.reopening = false;
    }
  },

  /** The old split sizes, written into the layout document; a newer write wins over ours. */
  async restoreWeights(tab, saved) {
    if (!saved.children) return;
    for (let attempt = 0; attempt < 3; attempt++) {
      const { value, version } = await core("doc.get", { name: "herdr-app" });
      const found = (value?.spaces ?? []).flatMap((s) => s.tabs ?? []).find((t) => t.id === tab);
      if (!found || !copyWeights(found.root, saved)) return;
      try {
        await core("doc.set", { name: "herdr-app", value, version });
        return;
      } catch (error) {
        if (!String(error?.message).includes("conflict")) throw error;
      }
    }
  },

  /** The side panel as the tab had it, when panels are remembered per tab. */
  restorePanel(tab, panel) {
    if (this.settings.panel.remember !== "tab" || panel === undefined) return;
    this.panels[tab] = panel;
    try { localStorage.setItem("panels", JSON.stringify(this.panels)); } catch { /* kept in memory */ }
    this.space = tab;
    this.pending = { want: panel, until: Date.now() + 1000 };
    if (panel) { run("layout.select", { stack: "panel-body", child: panel }); run("layout.show", { id: "panel" }); }
    else run("layout.hide", { id: "panel" });
  },
};
