// The right-click menu's file operations (files/ops.js does the names and the commands).
// They run in the menu's own copy (mode "menu"). New, Rename and Delete ask in place of the
// menu: `this.ask` turns the popup into a name field or a question (views/context-menu.js).
// Cut and Copy keep the item in shared state, so a menu opened later can paste it. Expand
// all asks the panel's copy, which has the tree, through shared state (expandAll below).
import { exec, run, setShared, shared, window } from "herdr";
import { InputState } from "gpui-base";
import { commands, freeName, nameError, nameOf, parentOf, pasteProblem, toolProbe, toolsFrom, trashCommand } from "../files/ops.js";
import { panelRun } from "./open.js";
import { foldersTo } from "../files/filter.js";
import { PER_FOLDER } from "../files/model.js";

// A file a viewer asked the tree to show (views/workbench.js askReveal): { at, path, on }.
const REVEAL = "myazin-files.reveal";
const REVEAL_FRESH_MS = 10000;
// How long an ask for a file outside the root waits for the panel to change spaces.
const REVEAL_SETTLE_MS = 1500;
// Pages of PER_FOLDER a reveal reads in one folder at most: 5 000 entries.
const REVEAL_PAGES = 10;

const ERROR = "myazin-files.error";
const CLIPBOARD = "myazin-files.clipboard";
const TOOLS = "myazin-files.file-tools";
export const EXPAND = "myazin-files.expand";
// Expand all opens at most this many folders; .git and node_modules stay shut.
const EXPAND_LIMIT = 100;
const SKIP = new Set([".git", "node_modules"]);

// macOS's disk ignores the case of names; Linux's doesn't.
const blind = () => window()?.platform === "macos";

async function runCommand([program, args]) {
  const r = await exec(program, args, {}).catch((e) => ({ code: 1, stderr: String(e) }));
  return r.code === 0 ? null : r.stderr?.trim() || "it failed";
}

async function namesIn(folder) {
  const r = await exec(...commands.names(folder), {}).catch(() => null);
  return new Set(r?.code === 0 ? r.stdout.split("\n").filter(Boolean) : []);
}

export const clipboardItem = () => shared(CLIPBOARD) ?? null;

// The tree's empty-space menu asks the panel's copy, which has the tree, for Refresh,
// Show/Hide dotfiles or Collapse all (followTreeAsk below).
const TREE_ASK = "myazin-files.tree-ask";
export const askTree = (root, action) => setShared(TREE_ASK, { at: Date.now(), root, action });

// Git work asked from a right-click menu (Stage, Unstage, the Changes list's own options):
// the panel's copy has the repository (its Git half). `top`: the repository, `path` in it.
const GIT_ASK = "myazin-files.git-ask";
export const askGit = (top, action, path, on = null, start = null) => setShared(GIT_ASK, { at: Date.now(), top, action, path, on, start });

export const fileOpMethods = {
  // File operations run here on this computer, on macOS and Linux.
  fileOpsHere(target) {
    const platform = window()?.platform;
    return !target.on && (platform === "macos" || platform === "linux");
  },

  // Where New and Paste put things: in a folder, or beside a file.
  destOf(target) {
    return target.dir ? target.path : parentOf(target.path);
  },

  // Which optional programs (trash, gio) this computer has, looked for once.
  probeFileTools() {
    if (shared(TOOLS) || this.probingTools) return;
    this.probingTools = true;
    exec(...toolProbe(), {})
      .then((r) => setShared(TOOLS, [...toolsFrom(r.stdout ?? "")]))
      .catch(() => setShared(TOOLS, []));
  },

  trashOf() {
    return trashCommand(window()?.platform, new Set(shared(TOOLS) ?? []));
  },

  async fileOp(command, what) {
    const failed = await runCommand(command);
    setShared(ERROR, failed ? `Could not ${what}: ${failed}` : null);
    return !failed;
  },

  // --- Asking in place of the menu ---

  askName(kind, target, cx) {
    const old = kind === "rename" ? nameOf(target.path) : null;
    const field = InputState.new({ placeholder: kind === "new-folder" ? "Folder name" : "File name" });
    if (old) field.set_value(old);
    field.on("change", (_e, cx) => {
      if (this.ask) this.ask.error = null;
      cx.notify();
    });
    field.on("submit", (_e, cx) => this.submitAsk(cx));
    const folder = kind === "rename" ? parentOf(target.path) : this.destOf(target);
    this.ask = { kind, target, field, folder, old, error: null, taken: new Set() };
    namesIn(folder).then((taken) => {
      if (this.ask?.field === field) this.ask.taken = taken;
    });
    cx.timer.after(16, (cx) => {
      field.focus();
      cx.notify();
    });
    cx.notify();
  },

  askDelete(target, cx) {
    this.ask = { kind: "delete", target, error: null };
    cx.notify();
  },

  async submitAsk(cx) {
    const ask = this.ask;
    if (!ask || ask.busy) return;
    if (ask.kind === "delete") {
      ask.busy = true;
      cx.notify();
      const ok = await this.fileOp(commands.remove(ask.target.path), `delete ${nameOf(ask.target.path)}`);
      return this.finishAsk(ok, cx);
    }
    const name = ask.field.value();
    const error = nameError(name, { old: ask.old, taken: ask.taken, blind: blind() });
    if (error) {
      ask.error = error;
      return cx.notify();
    }
    if (ask.kind === "rename" && name === ask.old) return this.finishAsk(true, cx);
    const path = `${ask.folder === "/" ? "" : ask.folder}/${name}`;
    const command =
      ask.kind === "rename" ? commands.rename(ask.target.path, path)
      : ask.kind === "new-folder" ? commands.newFolder(path)
      : commands.newFile(path);
    ask.busy = true;
    cx.notify();
    const failed = await runCommand(command);
    if (failed) {
      ask.busy = false;
      ask.error = failed;
      return cx.notify();
    }
    setShared(ERROR, null);
    this.finishAsk(true, cx);
  },

  finishAsk(ok, cx) {
    this.ask = null;
    this.closeMenu();
    cx.notify();
    return ok;
  },

  // --- Clipboard ---

  cutOrCopy(target, cut) {
    setShared(CLIPBOARD, { path: target.path, dir: Boolean(target.dir), cut });
  },

  async paste(target) {
    const item = clipboardItem();
    if (!item) return;
    const dest = this.destOf(target);
    const problem = pasteProblem(item, dest, blind());
    if (problem === "here") return;
    if (problem === "inside") return setShared(ERROR, `Could not paste: ${nameOf(item.path)} can't go inside itself`);
    const name = freeName(nameOf(item.path), await namesIn(dest), item.dir, blind());
    const to = `${dest === "/" ? "" : dest}/${name}`;
    const ok = await this.fileOp(item.cut ? commands.move(item.path, to) : commands.copy(item.path, to), `paste ${nameOf(item.path)}`);
    // A cut item is in its new place now: pasting it again would find nothing.
    if (ok && item.cut) setShared(CLIPBOARD, null);
  },

  async duplicate(target) {
    const folder = parentOf(target.path);
    const name = freeName(nameOf(target.path), await namesIn(folder), target.dir, blind());
    return this.fileOp(commands.copy(target.path, `${folder === "/" ? "" : folder}/${name}`), `duplicate ${nameOf(target.path)}`);
  },

  moveToTrash(target) {
    const trash = this.trashOf();
    if (trash) return this.fileOp(trash(target.path), `move ${nameOf(target.path)} to the Trash`);
  },

  // A new terminal tab in the folder (or the file's folder).
  openInTerminal(target, space) {
    const folder = this.destOf(target);
    panelRun("tab.new", { ...(space ? { space } : {}), name: nameOf(folder) || "/", folder });
  },

  askExpand(target) {
    setShared(EXPAND, { at: Date.now(), root: target.root, relative: target.relative, path: target.path });
  },

  // --- In the panel's copy ---

  followTreeAsk(cx) {
    const asked = shared(TREE_ASK);
    if (!asked || asked.at === this.treeAskSeen) return;
    this.treeAskSeen = asked.at;
    if (asked.root !== this.root) return;
    if (asked.action === "refresh") this.refresh(cx);
    else if (asked.action === "dotfiles") this.toggleDotfiles(cx);
    else if (asked.action === "collapse") this.collapseAll(cx);
  },

  followGitAsk(cx) {
    const asked = shared(GIT_ASK);
    if (!asked || asked.at === this.gitAskSeen) return;
    const git = this.git;
    if (!git || git.root !== asked.top || (asked.on ?? null) !== (git.on ?? null) || Date.now() - asked.at > 5000) return;
    this.gitAskSeen = asked.at;
    setShared(GIT_ASK, null);
    const a = asked.action;
    if (a === "history") git.openHistory(asked.path, cx, asked.start ?? "HEAD");
    else if (a === "discard") git.askDiscard(asked.path, cx);
    else if (a === "stage" || a === "unstage") git.indexAction(a, asked.path, cx);
    else if (a.startsWith("view:")) git.setView(a.slice(5), cx);
    else if (a.startsWith("layout:")) git.setDiffLayout(a.slice(7), cx);
    else if (a === "refresh") git.refreshAll(cx);
    else if (a === "stash-all" || a === "stash-staged") git.stashPush(a === "stash-staged", cx);
    else if (a === "fetch") git.syncNow("fetch", cx);
  },

  // A viewer's Reveal in Files (views/workbench.js askReveal): the folders down to the file
  // open, the filter clears, and the file's row takes the keyboard cursor and scrolls into
  // view. Hidden names on the way show for this file alone (revealShown, views/tree.js),
  // dotfiles staying off. A folder whose first page doesn't hold the next name reads more,
  // up to REVEAL_PAGES pages. Whatever stops it, outside this root or past those pages, is
  // said in the panel.
  followReveal(cx) {
    const asked = shared(REVEAL);
    if (!asked || asked.at === this.revealSeen || typeof asked.path !== "string" || Date.now() - asked.at > REVEAL_FRESH_MS) return;
    if (!this.root) return;
    const here = (asked.on ?? null) === (this.on ?? null) && asked.path.startsWith(`${this.root}/`);
    if (!here) {
      // The panel may still be moving to the space the ask came from.
      if (Date.now() - asked.at < REVEAL_SETTLE_MS) return;
      this.revealSeen = asked.at;
      const where = (asked.on ?? null) !== (this.on ?? null) ? "on another machine than" : "outside";
      this.say(`${asked.path} is ${where} ${this.root}, the folder Files shows.`, cx);
      return cx.notify();
    }
    this.revealSeen = asked.at;
    const relative = asked.path.slice(this.root.length + 1);
    const parts = relative.split("/");
    if (!relative || parts.some((part) => !part || part === "." || part === "..")) return;
    if (this.part !== "files") this.showPart?.("files", cx);
    if (this.filterText()) {
      this.filterOpen = false;
      this.clearFilter(cx);
    }
    this.rootClosed = false;
    const paths = parts.map((_, i) => parts.slice(0, i + 1).join("/"));
    this.revealShown = new Set(paths.filter((path) => path.slice(path.lastIndexOf("/") + 1).startsWith(".")));
    for (const folder of foldersTo(relative, false)) this.folders.add(folder);
    this.allocateEntries();
    this.cursor = relative;
    this.scrollTo = relative;
    this.restoreRow = null;
    this.treeFocus.focus();
    this.pageSizes ??= new Map();
    const { context, root, on } = this;
    this.spawnRead(cx, async (cx) => {
      let problem = null;
      try {
        for (let i = 0; i < parts.length && !problem; i++) {
          const parent = parts.slice(0, i).join("/");
          const name = parts[i];
          let list = this.folderLists.get(parent);
          if (!list) {
            await this.loadFolder(parent, root, on, context, cx);
            list = this.folderLists.get(parent);
          }
          for (;;) {
            if (!this.current(context)) return;
            const limit = this.pageSizes.get(parent) ?? PER_FOLDER;
            const at = list ? list.findIndex((entry) => entry.name === name) : -1;
            if (at >= 0 && at < limit) break;
            const folder = parent || "the top folder";
            if (!list || list.length <= limit) {
              problem = `${name} isn't in ${folder} any more.`;
              break;
            }
            if (limit >= REVEAL_PAGES * PER_FOLDER) {
              problem = `${name} is past the first ${limit} entries of ${folder}. Use the filter to find it.`;
              break;
            }
            this.pageSizes.set(parent, limit + PER_FOLDER);
            await this.loadFolder(parent, root, on, context, cx);
            list = this.folderLists.get(parent);
          }
        }
        if (!this.current(context)) return;
        this.allocateEntries();
        if (problem) this.say(problem, cx);
      } catch (e) {
        if (this.current(context)) this.treeError = e.message ?? String(e);
      }
      cx.notify();
    });
    cx.notify();
  },

  // A folder and every folder in it opens, up to EXPAND_LIMIT folders, breadth first.
  followExpand(cx) {
    const asked = shared(EXPAND);
    if (!asked || asked.at === this.expandSeen) return;
    this.expandSeen = asked.at;
    // Only while the panel still shows the folder the menu was opened on.
    if (!this.root || !asked.path.startsWith(`${this.root}/`)) return;
    const start = asked.path.slice(this.root.length + 1);
    const { context } = this;
    this.spawnRead(cx, async (cx) => {
      let queue = [start];
      let left = EXPAND_LIMIT;
      while (queue.length && left && this.current(context)) {
        const level = queue.slice(0, left);
        left -= level.length;
        for (const path of level) this.folders.add(path);
        await this.readFolders(level, context, cx);
        if (!this.current(context)) return;
        queue = [];
        for (const path of level) {
          if (!this.folders.has(path)) continue;
          for (const entry of this.folderLists.get(path) ?? []) {
            if (queue.length >= left) break;
            if (entry.dir && !entry.link && !SKIP.has(entry.name) && (this.dotfiles || !entry.name.startsWith(".")))
              queue.push(path + "/" + entry.name);
          }
        }
      }
      cx.notify();
    });
  },
};
