// A viewer tab of Herdr's as a row of file tabs of its own, split right or down into two
// sides. This copy (the host) holds the layout (files/tabs.js) and draws the tabs; each open
// file is a nested copy of the same class (a doc, cx.new), so its text, selections, undo,
// scroll and unsaved state stay its own while other tabs show.
//
// The host and its docs talk through the two maps below. A view's context notifies only that
// view, so neither calls the other's methods with its own cx: the host asks a doc through
// `queueDoc` and redraws it, and looks at its docs on a short timer.
//
// The sidebar and the menus open files here through the viewer registry
// (actions/open.js): `asks` on the host's entry, each { at, file, keep }.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { run, setShared, shared, spaces, theme } from "herdr";
import { baseName } from "../files/model.js";
import { viewerEntries } from "../actions/open.js";
import {
  MAX_TABS, activate, activeTab, allTabs, closeTab, emptyLayout, findTab, focusSide, keepTab, moveTab, openTab,
  pinTab, readStore, serializeLayout, splitLayout, unsplit, updateTab, validateLayout, writeStore,
} from "../files/tabs.js";
import { Button, EmptyState, FileIcon, Icon, IconButton, Loading, RAM, RADIUS, TEXT, activeFill, fieldBorder, hairline } from "./ui.js";

// `${host id}:${tab id}` → the doc's view, and host id → the host's.
export const DOCS = new Map();
export const HOSTS = new Map();
// { [doc id]: host id }: the docs' picture copies are theirs while the host lives (main.js).
export const DOC_OWNERS = "myazin-files.doc-owners";
// Asks the panel's tree to show a file: { at, path, on } (fileops.js followReveal).
export const REVEAL = "myazin-files.reveal";
export const STORE = "myazin-files.workbench";

const SYNC_MS = 150;
const SAVE_MS = 1000;
const NOTICE_MS = 5000;
const DRAG_PX = 5;
const ASK_FRESH_MS = 5000;
const CONTEXT = "MyazinTabs";
const ACTIONS = {
  close: "myazin_files_tabs_close",
  splitRight: "myazin_files_tabs_split_right",
  splitDown: "myazin_files_tabs_split_down",
  next: "myazin_files_tabs_next",
  previous: "myazin_files_tabs_previous",
  side1: "myazin_files_tabs_side_1",
  side2: "myazin_files_tabs_side_2",
};

// Chords Herdr's keymap takes everywhere (cmd-w closes its tab) mean the file tabs' commands
// only inside a viewer, in a key context of its own.
let keysBound = false;
function bindTabKeys(cx) {
  if (keysBound) return;
  keysBound = true;
  try {
    cx.bind_keys([
      { keystroke: "cmd-w", action: ACTIONS.close, context: CONTEXT },
      { keystroke: "cmd-\\", action: ACTIONS.splitRight, context: CONTEXT },
      { keystroke: "cmd-shift-\\", action: ACTIONS.splitDown, context: CONTEXT },
      { keystroke: "ctrl-tab", action: ACTIONS.next, context: CONTEXT },
      { keystroke: "ctrl-shift-tab", action: ACTIONS.previous, context: CONTEXT },
      { keystroke: "ctrl-1", action: ACTIONS.side1, context: CONTEXT },
      { keystroke: "ctrl-2", action: ACTIONS.side2, context: CONTEXT },
    ]);
  } catch (e) {
    console.warn(`myazin-files tabs: keys not bound: ${e?.message ?? e}`);
  }
}

const goodFile = (file) => Boolean(file) && typeof file.path === "string" && file.path.startsWith("/") && file.path.length <= 4096 &&
  (file.on == null || typeof file.on === "string");

// What closing a tab, or giving its place to another file, would put at risk: "saving" (a
// save is writing), "dirty" (unsaved edits), "draft" (a draft from an earlier session waits for
// Restore or Discard), "starting" (the editor is opening and may yet restore a draft) or
// "unrestored" (a tab that was editing, whose doc isn't made since the restart). Else null.
export function tabRisk(doc, tab) {
  if (!doc) return tab?.view?.editing ? "unrestored" : null;
  if (doc.edSaving) return "saving";
  if (doc.ed?.dirty) return "dirty";
  if (doc.edDraft) return "draft";
  if (doc.edStarting && (doc.viewerEntry?.()?.editing ?? tab?.view?.editing)) return "starting";
  return null;
}
export const docBusy = (doc, tab) => Boolean(tabRisk(doc, tab));

// The parent tree is told to show a file (Files' sidebar, views/tree.js).
export function askReveal(file) {
  if (!file?.path) return;
  setShared(REVEAL, { at: Date.now(), path: file.path, on: file.on ?? null });
  // Shows the panel on Files and hands it the command (myazin-tabs.focus:files:<command>);
  // a panel already shown takes the ask on its next look either way.
  run("myazin-tabs.focus:files:reveal");
}

export const workbenchMethods = {
  // ---- the host ----

  initHost(p, cx) {
    this.isHost = true;
    HOSTS.set(this.viewerId, this);
    this.tabsFocus = cx.focus_handle();
    this.docs = new Map();
    const entry = viewerEntries()[this.viewerId];
    let layout = null;
    try {
      const saved = readStore(localStorage.getItem(STORE))[this.viewerId];
      layout = saved ? validateLayout(saved.layout) : null;
    } catch {}
    // A viewer from before file tabs, or one just asked for: its one file.
    if (!layout) {
      layout = emptyLayout();
      const file = entry?.file ?? p.file;
      if (goodFile(file)) {
        // After a restart the registry is empty: a tab that comes back is one that was kept.
        const opened = openTab(layout, file, { keep: entry ? !entry.preview : !p.preview });
        layout = updateTab(opened.layout, opened.id, {
          view: { markdown: entry?.markdown, editing: Boolean(entry?.editing ?? p.editing), ...(entry?.display ? { display: entry.display } : {}) },
        });
      }
    }
    this.layout = layout;
    this.askSeen = Date.now() - ASK_FRESH_MS;
    bindTabKeys(cx);
    this.hostSync(cx);
    cx.timer.every(SYNC_MS, (cx) => this.hostSync(cx));
  },

  hostSync(cx) {
    if (this.closed) return;
    this.retryCleanup(cx);
    this.claimTab();
    this.takeAsks();
    this.syncDocs(cx);
    this.followDocFocus();
    this.publishHost();
    this.publishHead();
    this.saveLayout();
    this.stepClosing(cx);
    if (this.notice && Date.now() - this.notice.at > NOTICE_MS) {
      this.notice = null;
      this.uiDirty = true;
    }
    const sig = this.tabSignature();
    if (sig !== this.sig || this.uiDirty) {
      this.sig = sig;
      this.uiDirty = false;
      cx.notify();
    }
  },

  setLayout(next) {
    if (next === this.layout) return;
    this.layout = next;
    this.uiDirty = true;
  },

  docOf(tabId) {
    return tabId ? DOCS.get(`${this.viewerId}:${tabId}`) ?? null : null;
  },

  // What the strip shows that the docs change on their own.
  tabSignature() {
    let sig = "";
    for (const tab of allTabs(this.layout)) {
      const doc = this.docOf(tab.id);
      sig += `${tab.id}:${doc?.ed?.dirty ? 1 : 0}${doc?.edSaving ? 1 : 0}${doc?.edConflict ? 1 : 0};`;
    }
    return sig;
  },

  // Whether the host's own Herdr tab is the one on screen.
  hostShown() {
    const tab = this.viewerEntry()?.tab;
    return Boolean(tab) && spaces().some((s) => s.active && s.tabs?.some((t) => t.active && t.id === tab));
  },

  // Whether a doc's tab is on screen in either side.
  shows(tabId) {
    return this.layout.sides.some((s) => s.active === tabId) && this.hostShown();
  },

  takeAsks() {
    const asks = viewerEntries()[this.viewerId]?.asks;
    if (!Array.isArray(asks)) return;
    for (const ask of asks) {
      if (!ask || !(ask.at > this.askSeen) || !goodFile(ask.file)) continue;
      this.askSeen = ask.at;
      this.openInTabs(ask.file, { keep: ask.keep === true });
    }
  },

  // Opens a file here: its tab if open, else the focused side's preview or a new tab.
  openInTabs(file, { keep = false, side } = {}) {
    const result = openTab(this.layout, file, { keep, side, canReplace: (tab) => !docBusy(this.docOf(tab.id), tab) });
    if (result.full) {
      this.showNotice(`${MAX_TABS} files are open here. Close one to open ${baseName(file.path)}.`);
      return null;
    }
    this.setLayout(result.layout);
    if (result.replaced) this.queueDoc(result.replaced, "sync");
    this.focusAfter = result.id;
    return result.id;
  },

  showNotice(text) {
    this.notice = { text, at: Date.now() };
    this.uiDirty = true;
  },

  // A doc for every side's active tab, made the first time it shows and kept until its tab
  // closes; a doc whose tab is gone goes.
  syncDocs(cx) {
    for (const side of this.layout.sides) if (side.active && !this.docs.has(side.active)) this.makeDoc(side.active, cx);
    const open = new Set(allTabs(this.layout).map((t) => t.id));
    for (const id of [...this.docs.keys()]) if (!open.has(id)) this.dropDoc(id);
    if (this.focusAfter && this.docOf(this.focusAfter)) {
      this.queueDoc(this.focusAfter, "focus");
      this.focusAfter = null;
    }
    for (const [id, slot] of this.docs) {
      const doc = this.docOf(id);
      if (doc && doc.fileIcons !== this.fileIcons) doc.fileIcons = this.fileIcons;
      if (!slot.wake) continue;
      slot.wake = false;
      if (this.docOf(id)) cx.notify(slot.entity);
      else slot.wake = true;
    }
  },

  makeDoc(tabId, cx) {
    const found = findTab(this.layout, tabId);
    if (!found) return;
    this.docCount = (this.docCount ?? 0) + 1;
    const docId = `${this.viewerId}d${this.docCount.toString(36)}${Math.random().toString(36).slice(2, 6)}`.replace(/[^a-z0-9]/g, "");
    const key = `${this.viewerId}:${tabId}`;
    // Owners of viewers that are gone (a crash skips their close) are dropped on the way.
    const viewers = viewerEntries();
    const owners = Object.fromEntries(Object.entries(shared(DOC_OWNERS) ?? {}).filter(([, host]) => host in viewers || HOSTS.has(host)));
    setShared(DOC_OWNERS, { ...owners, [docId]: this.viewerId });
    const entity = cx.new(this.constructor, {
      mode: "viewer",
      embedded: this.viewerId,
      tab: tabId,
      docKey: key,
      viewer: docId,
      space: this.viewerSpace,
      file: found.tab.file,
      editing: Boolean(found.tab.view?.editing),
    });
    this.docs.set(tabId, { entity, key, docId, wake: false });
  },

  // A closed tab's doc: its own close (main.js) keeps a draft of anything unsaved, then the
  // view goes.
  dropDoc(tabId) {
    const slot = this.docs.get(tabId);
    if (!slot) return;
    this.docs.delete(tabId);
    const doc = DOCS.get(slot.key);
    DOCS.delete(slot.key);
    const done = () => {
      try { slot.entity.release(); } catch {}
      const owners = { ...(shared(DOC_OWNERS) ?? {}) };
      delete owners[slot.docId];
      setShared(DOC_OWNERS, owners);
    };
    if (!doc) return done();
    Promise.resolve().then(() => doc.close()).catch(() => {}).finally(done);
  },

  // Asks a doc to do something with its own context: "sync" (its file changed), "focus",
  // "save", "discard".
  queueDoc(tabId, action) {
    const slot = this.docs.get(tabId);
    const doc = this.docOf(tabId);
    if (!slot || !doc) return;
    (doc.docQueue ??= []).push(action);
    slot.wake = true;
  },

  // A doc that takes the keyboard makes its side the focused one. Only the moment it takes it:
  // a doc that kept the keyboard while another side was chosen (an empty side after a split)
  // doesn't pull the focus back.
  followDocFocus() {
    let now = null;
    this.layout.sides.forEach((side, i) => {
      const doc = this.docOf(side.active);
      if (doc && (doc.edFocus?.is_focused() || doc.codeFocus?.is_focused())) now = `${i}:${side.active}`;
    });
    if (now === this.docFocus) return;
    this.docFocus = now;
    if (now !== null) this.setLayout(focusSide(this.layout, Number(now.split(":")[0])));
  },

  // The registry hears which files are open here and which one shows, and the Herdr tab is
  // named for it. Written when the layout changes, the entry lost what it had (the registry
  // starts empty after a restart), or the tab comes on screen.
  publishHost() {
    const entry = this.viewerEntry();
    if (!entry) return;
    const shown = this.hostShown();
    const cameOn = shown && !this.wasShown;
    this.wasShown = shown;
    if (this.layout === this.publishedLayout && entry.host && !cameOn) return;
    this.publishedLayout = this.layout;
    const active = activeTab(this.layout);
    const files = allTabs(this.layout).map((t) => ({ path: t.file.path, root: t.file.root, on: t.file.on ?? null }));
    const change = { host: true, preview: false, files, file: active ? { ...active.file } : null };
    // The viewer used last takes the next file opened from Files (actions/open.js).
    if (cameOn || !entry.usedAt) change.usedAt = Date.now();
    const sig = JSON.stringify(change);
    if (sig !== this.publishedSig || cameOn) {
      this.publishedSig = sig;
      this.setViewer(this.viewerId, change);
    }
    const name = active ? baseName(active.file.path) : null;
    if (entry.tab && name && name !== this.tabName) {
      this.tabName = name;
      run("tab.rename", { id: entry.tab, name });
    }
  },

  hostHead() {
    const doc = this.docOf(activeTab(this.layout)?.id);
    return doc?.file ? doc.viewerHead() : null;
  },

  // Kept when the layout changed (a new object; files/tabs.js never edits one), at most every
  // SAVE_MS, and on close.
  saveLayout(force = false) {
    const layout = this.layout;
    if (layout === this.savedLayoutRef) return;
    if (!force && Date.now() - (this.savedAt ?? 0) < SAVE_MS) return;
    this.savedAt = Date.now();
    const text = JSON.stringify(serializeLayout(layout));
    if (text === this.savedLayout) {
      this.savedLayoutRef = layout;
      return;
    }
    try {
      const store = readStore(localStorage.getItem(STORE));
      const out = writeStore(store, this.viewerId, this.viewerSpace ?? null, layout);
      localStorage.setItem(STORE, out.text);
      this.savedLayout = text;
      this.savedLayoutRef = layout;
    } catch (e) {
      console.warn(`myazin-files: tabs not kept: ${e?.message ?? e}`);
    }
  },

  // Herdr closes the host (its tab closed, the app quit): no asking. Every unsaved doc starts
  // its draft at once, the layout is kept, and the docs' copies go after.
  async closeHost() {
    this.saveLayout(true);
    HOSTS.delete(this.viewerId);
    const docs = [...this.docs.values()].map((slot) => DOCS.get(slot.key)).filter(Boolean);
    const closing = docs.map((doc) => Promise.resolve().then(() => doc.close()).catch(() => {}));
    await Promise.allSettled(closing);
    const owners = { ...(shared(DOC_OWNERS) ?? {}) };
    for (const slot of this.docs.values()) {
      DOCS.delete(slot.key);
      delete owners[slot.docId];
    }
    setShared(DOC_OWNERS, owners);
  },

  // ---- tabs ----

  focusTab(tabId, cx) {
    this.setLayout(activate(this.layout, tabId));
    this.focusAfter = tabId;
    this.syncDocs(cx);
    cx.notify();
  },

  // Close, asking first about unsaved edits. Nothing closes a tab with edits but this.
  closeTabAsk(tabId, cx) {
    if (this.closing) return;
    const tab = findTab(this.layout, tabId)?.tab;
    if (!tab) return;
    const doc = this.docOf(tabId);
    const risk = tabRisk(doc, tab);
    if (!risk) this.closeTabNow(tabId);
    else if (risk === "unrestored" || risk === "starting") {
      // Its edits aren't known yet: it shows, and the next close asks about what it finds.
      this.focusTab(tabId, cx);
      this.showNotice(`${baseName(tab.file.path)} is loading its unsaved edits. Close it again once it shows.`);
    } else {
      this.setLayout(activate(this.layout, tabId));
      this.closing = risk === "draft"
        ? { id: tabId, phase: "draft", note: "Edits from an earlier session wait in a draft. Closing keeps the draft for the next time you edit this file." }
        : { id: tabId, phase: "ask", note: null };
      this.tabsFocus.focus();
    }
    cx.notify();
  },

  closeTabNow(tabId) {
    if (this.closing?.id === tabId) this.closing = null;
    this.setLayout(closeTab(this.layout, tabId));
    this.dropDoc(tabId);
  },

  // The close question's answers.
  answerClose(answer, cx) {
    const closing = this.closing;
    if (!closing) return;
    const doc = this.docOf(closing.id);
    if (answer === "cancel") {
      this.closing = null;
      this.focusAfter = closing.id;
    }
    else if (answer === "keep" && closing.phase === "draft") this.closeTabNow(closing.id);
    else if (closing.phase !== "ask" || !doc) return;
    else if (answer === "save" && !closing.conflict) {
      closing.phase = "saving";
      closing.note = null;
      this.queueDoc(closing.id, "save");
      this.syncDocs(cx);
    } else if (answer === "discard") {
      // Not while a save writes: the file would end up as that save leaves it.
      if (doc.edSaving) {
        closing.note = "A save is writing the file. Wait for it, then choose.";
        return cx.notify();
      }
      closing.phase = "discarding";
      this.queueDoc(closing.id, "discard");
      this.syncDocs(cx);
    }
    cx.notify();
  },

  // Follows a save or a discard the close asked for. A save that left edits (typed while it
  // wrote) or met a changed file asks again rather than closing.
  stepClosing() {
    const closing = this.closing;
    if (!closing) return;
    const doc = this.docOf(closing.id);
    if (!findTab(this.layout, closing.id)) {
      this.closing = null;
      this.uiDirty = true;
      return;
    }
    // The doc went (it shouldn't, with edits): nothing to ask about, nothing closed.
    if (!doc) {
      this.closing = null;
      this.uiDirty = true;
      return;
    }
    if (doc.docQueue?.length) return;
    if (closing.phase === "discarding") {
      if (doc.edDiscarded) this.closeTabNow(closing.id);
      return;
    }
    if (closing.phase !== "saving" || doc.edSaving) return;
    if (doc.edConflict) {
      closing.phase = "ask";
      closing.note = "The file changed on disk while you edited it. Resolve it in the editor, or discard your edits.";
      closing.conflict = true;
    } else if (!doc.ed?.dirty) this.closeTabNow(closing.id);
    else {
      closing.phase = "ask";
      closing.note = doc.edMessage?.error ? doc.edMessage.text : "There are new edits since the save started.";
    }
    this.uiDirty = true;
  },

  // Closes the saved tabs among `ids`; those with edits stay, and a notice says so.
  closeSaved(ids, cx) {
    let kept = 0;
    for (const id of ids) {
      if (docBusy(this.docOf(id), findTab(this.layout, id)?.tab)) kept++;
      else this.closeTabNow(id);
    }
    if (kept) this.showNotice(kept === 1 ? "1 tab with unsaved edits stays open." : `${kept} tabs with unsaved edits stay open.`);
    cx.notify();
  },

  splitHere(dir, cx) {
    this.setLayout(splitLayout(this.layout, dir));
    const tab = activeTab(this.layout);
    if (tab) this.focusAfter = tab.id;
    // An empty new side has no doc to take the keyboard: the host takes it, so the editor
    // left on the other side doesn't keep typing.
    else this.tabsFocus.focus();
    this.syncDocs(cx);
    cx.notify();
  },

  joinSides(cx) {
    this.setLayout(unsplit(this.layout));
    cx.notify();
  },

  cycleTab(by, cx) {
    const side = this.layout.sides[this.layout.focus];
    if (!side?.tabs.length) return;
    const at = side.tabs.findIndex((t) => t.id === side.active);
    this.focusTab(side.tabs[(at + by + side.tabs.length) % side.tabs.length].id, cx);
  },

  focusSideAt(i, cx) {
    if (i === this.layout.focus || i >= this.layout.sides.length) return;
    this.setLayout(focusSide(this.layout, i));
    cx.notify();
  },

  tabAction(name, cx) {
    if (this.closing) return;
    if (name === "close") {
      const tab = activeTab(this.layout);
      if (tab) return this.closeTabAsk(tab.id, cx);
      // An empty side closes; an empty viewer leaves Herdr's tab to Herdr's close.
      if (this.layout.sides.length > 1) return this.joinSides(cx);
      const own = this.viewerEntry()?.tab;
      if (own && !allTabs(this.layout).length) run("tab.close", { id: own });
      return;
    }
    if (name === "splitRight") return this.splitHere("right", cx);
    if (name === "splitDown") return this.splitHere("down", cx);
    if (name === "next" || name === "previous") return this.cycleTab(name === "next" ? 1 : -1, cx);
    if (name === "side1" || name === "side2") {
      const i = name === "side1" ? 0 : 1;
      const target = this.layout.sides[i];
      if (!target) return;
      this.focusSideAt(i, cx);
      if (target.active) this.focusTab(target.active, cx);
    }
  },

  // ---- pointer ----

  tabDown(tab, side, event, cx) {
    this.tabMenu = null;
    if (event.click_count === 2) {
      this.setLayout(keepTab(this.layout, tab.id));
      this.tabDrag = null;
      cx.notify();
      return;
    }
    this.tabDrag = { id: tab.id, from: side, x: event.position.x, y: event.position.y, active: false, target: null };
    this.focusTab(tab.id, cx);
  },

  // Over a tab, `index` is its place; over a strip's empty end or a side's body, the end.
  dragOver(side, index, event, cx, halves = true) {
    const drag = this.tabDrag;
    if (!drag || event.pressed_button !== "left") return;
    if (!drag.active && Math.hypot(event.position.x - drag.x, event.position.y - drag.y) < DRAG_PX) return;
    drag.active = true;
    // The side under a tab hears the move too and would take it to the end.
    if (index !== null) cx.stop_propagation();
    let at = index;
    if (halves && event.bounds?.width && index !== null && event.local_position) at = event.local_position.x > event.bounds.width / 2 ? index + 1 : index;
    const target = { side, index: at ?? this.layout.sides[side]?.tabs.length ?? 0 };
    if (drag.target?.side === target.side && drag.target?.index === target.index) return;
    drag.target = target;
    cx.notify();
  },

  dragEnd(cx) {
    const drag = this.tabDrag;
    this.tabDrag = null;
    if (!drag?.active) return;
    if (drag.target) this.setLayout(moveTab(this.layout, drag.id, drag.target.side, drag.target.index));
    cx.notify();
  },

  openTabMenu(tab, side, event, cx) {
    this.tabMenu = { id: tab.id, side, at: null };
    cx.notify();
  },

  // The menu sits where the right click was, in the host's own coordinates.
  placeTabMenu(event) {
    if (this.tabMenu && !this.tabMenu.at && event.local_position) this.tabMenu.at = { ...event.local_position };
  },

  tabMenuItems(tab) {
    const split = this.layout.sides.length > 1;
    const where = findTab(this.layout, tab.id);
    const others = this.layout.sides[where.side].tabs.filter((t) => t.id !== tab.id && !t.pinned).map((t) => t.id);
    const right = this.layout.sides[where.side].tabs.slice(where.index + 1).filter((t) => !t.pinned).map((t) => t.id);
    return [
      [
        ...(tab.preview ? [{ id: "keep", icon: "check", label: "Keep open", run: (cx) => { this.setLayout(keepTab(this.layout, tab.id)); cx.notify(); } }] : []),
        { id: "pin", icon: "pin", label: tab.pinned ? "Unpin" : "Pin", run: (cx) => { this.setLayout(pinTab(this.layout, tab.id, !tab.pinned)); cx.notify(); } },
      ],
      [
        { id: "close", icon: "close", label: "Close", run: (cx) => this.closeTabAsk(tab.id, cx) },
        { id: "close-others", icon: "close", label: "Close other saved tabs", run: (cx) => this.closeSaved(others, cx) },
        { id: "close-right", icon: "close", label: "Close saved tabs to the right", run: (cx) => this.closeSaved(right, cx) },
      ],
      split
        ? [{ id: "move", icon: this.layout.split === "down" ? "split-down" : "split-right", label: "Move to the other side", run: (cx) => {
            const to = 1 - where.side;
            this.setLayout(moveTab(this.layout, tab.id, to, this.layout.sides[to].tabs.length));
            this.focusAfter = tab.id;
            cx.notify();
          } }]
        : [
            { id: "split-right", icon: "split-right", label: "Split right", run: (cx) => { this.setLayout(activate(this.layout, tab.id)); this.splitHere("right", cx); } },
            { id: "split-down", icon: "split-down", label: "Split down", run: (cx) => { this.setLayout(activate(this.layout, tab.id)); this.splitHere("down", cx); } },
          ],
      [
        { id: "reveal", icon: "tree", label: "Reveal in Files", run: () => askReveal(tab.file) },
        { id: "copy-path", icon: "copy", label: "Copy path", run: (cx) => cx.write_to_clipboard(tab.file.path) },
      ],
    ].filter((group) => group.length);
  },

  // ---- drawing ----

  hostView() {
    const t = theme();
    const layout = this.layout;
    const root = div()
      .id("myazin-files-tabs")
      .relative()
      .size_full()
      .flex()
      .flex_col()
      .min_w(0)
      .min_h(0)
      .overflow_hidden()
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(TEXT.body)
      .track_focus(this.tabsFocus)
      .key_context(CONTEXT)
      .on_action(ACTIONS.close, (_e, cx) => this.tabAction("close", cx))
      .on_action(ACTIONS.splitRight, (_e, cx) => this.tabAction("splitRight", cx))
      .on_action(ACTIONS.splitDown, (_e, cx) => this.tabAction("splitDown", cx))
      .on_action(ACTIONS.next, (_e, cx) => this.tabAction("next", cx))
      .on_action(ACTIONS.previous, (_e, cx) => this.tabAction("previous", cx))
      .on_action(ACTIONS.side1, (_e, cx) => this.tabAction("side1", cx))
      .on_action(ACTIONS.side2, (_e, cx) => this.tabAction("side2", cx))
      .on_key_down((event, cx) => {
        if (event.keystroke === "escape" && (this.closing || this.tabMenu)) {
          if (this.closing) this.answerClose("cancel", cx);
          this.tabMenu = null;
          cx.notify();
        } else if (event.keystroke === "enter" && this.closing?.phase === "ask") this.answerClose("save", cx);
        else return;
        cx.stop_propagation();
      })
      .on_mouse_down("right", (event) => this.placeTabMenu(event))
      .on_window_mouse_up("left", (_e, cx) => this.dragEnd(cx));
    if (!allTabs(layout).length && layout.sides.length === 1)
      return root.child(EmptyState({ id: "tabs-empty", art: RAM.looking, title: "No open files", detail: "Click a file in Files to open it here." }));
    const sides = layout.sides.map((_, i) => this.sideView(i, t));
    // Stretched: h_flex centres its children, which left both sides with no height and the
    // code out of sight.
    const area = (layout.split === "down" ? v_flex() : h_flex()).items_stretch().id("tabs-area").flex_1().min_h(0).min_w(0);
    sides.forEach((side, i) => {
      if (i) area.child(div().flex_none().bg(t.border).when(layout.split === "down", (el) => el.h(1).w_full()).when(layout.split !== "down", (el) => el.w(1).h_full()));
      area.child(side);
    });
    root.child(area);
    if (this.closing) root.child(this.closeDialog(t));
    if (this.tabMenu?.at) root.child(this.tabMenuView(t));
    return root;
  },

  sideView(i, t) {
    const side = this.layout.sides[i];
    const slot = side.active ? this.docs.get(side.active) : null;
    const body = slot
      ? div().id(`tabs-body-${i}`).flex_1().min_h(0).min_w(0).flex().flex_col().child(slot.entity)
      : side.tabs.length
        ? Loading(`tabs-loading-${i}`, "Loading file")
        : EmptyState({ id: `tabs-empty-${i}`, art: RAM.looking, title: "No file open", detail: "Click a file in Files to open it here." });
    return v_flex()
      .id(`tabs-side-${i}`)
      .flex_1()
      .min_h(0)
      .min_w(0)
      .on_mouse_down("left", (_e, cx) => this.focusSideAt(i, cx))
      .on_mouse_move((event, cx) => this.dragOver(i, null, event, cx))
      .child(this.tabStrip(i, t))
      .when(Boolean(this.notice) && i === this.layout.focus, (el) =>
        el.child(div().id(`tabs-notice-${i}`).flex_none().px(10).py(4).border_b(1).border_color(t.border).text_size(TEXT.small).text_color(t.muted).child(this.notice.text)))
      .child(body);
  },

  tabStrip(i, t) {
    const side = this.layout.sides[i];
    const focusedSide = this.layout.focus === i && this.layout.sides.length > 1;
    const target = this.tabDrag?.active && this.tabDrag.target?.side === i ? this.tabDrag.target.index : null;
    const split = this.layout.sides.length > 1;
    const tabs = h_flex()
      .id(`tabs-row-${i}`)
      .flex_1()
      .min_w(0)
      .h_full()
      .gap(2)
      .items_center()
      .overflow_x_scrollbar()
      .children(side.tabs.map((tab, n) => this.tabView(tab, i, n, t, target)))
      // Past the last tab: a drop there goes to the end.
      .child(
        div()
          .id(`tabs-end-${i}`)
          .relative()
          .flex_1()
          .min_w(24)
          .h_full()
          .on_mouse_move((event, cx) => this.dragOver(i, side.tabs.length, event, cx, false))
          .when(target === side.tabs.length && side.tabs.length > 0, (el) => el.child(dropLine(t, false))),
      );
    const active = activeTab(this.layout, i);
    return h_flex()
      .id(`tabs-strip-${i}`)
      .h(30)
      .flex_none()
      .pl(6)
      .pr(4)
      .gap(4)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .when(focusedSide, (el) => el.border_color(fieldBorder(t, true)))
      .child(tabs)
      .when(Boolean(active), (el) =>
        el.child(IconButton({ id: `tabs-reveal-${i}`, icon: "tree", label: "Reveal in Files", small: true, onClick: () => askReveal(active.file) })))
      .when(!split, (el) =>
        el
          .child(IconButton({ id: `tabs-split-right-${i}`, icon: "split-right", label: "Split right (Cmd-\\)", small: true, onClick: (cx) => this.splitHere("right", cx) }))
          .child(IconButton({ id: `tabs-split-down-${i}`, icon: "split-down", label: "Split down (Cmd-Shift-\\)", small: true, onClick: (cx) => this.splitHere("down", cx) })))
      .when(split, (el) =>
        el.child(IconButton({ id: `tabs-join-${i}`, icon: "close", label: "Close this side: its tabs join the other", small: true, onClick: (cx) => {
          this.setLayout(focusSide(this.layout, 1 - i));
          this.joinSides(cx);
        } })));
  },

  tabView(tab, side, n, t, target) {
    const doc = this.docOf(tab.id);
    const dirty = Boolean(doc?.ed?.dirty);
    const saving = Boolean(doc?.edSaving);
    const active = this.layout.sides[side].active === tab.id;
    const focusedSide = this.layout.focus === side;
    const marked = this.tabMenu?.id === tab.id;
    const trailing = tab.pinned
      ? IconButton({ id: `tab-pin-${tab.id}`, icon: "pin", label: "Unpin", small: true, onClick: (cx) => { this.setLayout(pinTab(this.layout, tab.id, false)); cx.notify(); } })
      : dirty || saving
        ? div()
            .id(`tab-dirty-${tab.id}`)
            .size(22)
            .flex_none()
            .flex()
            .items_center()
            .justify_center()
            .rounded(RADIUS.control)
            .text_color(saving ? t.dim : t.foreground)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .tooltip(saving ? "Saving…" : "Unsaved edits: close…")
            .on_click((_e, cx) => {
              cx.stop_propagation();
              this.closeTabAsk(tab.id, cx);
            })
            .child("●")
        : IconButton({ id: `tab-close-${tab.id}`, icon: "close", label: "Close (Cmd-W)", small: true, onClick: (cx) => this.closeTabAsk(tab.id, cx) });
    return h_flex()
      .id(`tab-${tab.id}`)
      .relative()
      .h(26)
      .flex_none()
      .max_w(240)
      .pl(8)
      .pr(2)
      .gap(6)
      .items_center()
      .rounded(RADIUS.row)
      .text_size(TEXT.tab)
      .text_color(active ? t.foreground : t.dim)
      .when(active && focusedSide, (el) => el.bg(activeFill(t)))
      .when(active && !focusedSide, (el) => el.bg(t.hover))
      .when(marked, (el) => el.border(hairline()).border_color(fieldBorder(t, true)))
      .when(!active, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .tooltip(tab.file.on ? `${tab.file.on}: ${tab.file.path}` : tab.file.path)
      .on_mouse_down("left", (event, cx) => this.tabDown(tab, side, event, cx))
      .on_mouse_down("middle", (_e, cx) => {
        cx.stop_propagation();
        this.closeTabAsk(tab.id, cx);
      })
      .on_mouse_down("right", (event, cx) => this.openTabMenu(tab, side, event, cx))
      .on_mouse_move((event, cx) => this.dragOver(side, n, event, cx))
      .child(FileIcon({ icons: this.fileIcons, path: tab.file.path, color: t.dim, t }))
      .child(div().min_w(0).truncate().when(tab.preview, (el) => el.italic()).child(baseName(tab.file.path)))
      .child(trailing)
      .when(target === n, (el) => el.child(dropLine(t, false)))
      .when(target === n + 1 && n === this.layout.sides[side].tabs.length - 1, (el) => el.child(dropLine(t, true)));
  },

  tabMenuView(t) {
    const menu = this.tabMenu;
    const found = findTab(this.layout, menu.id);
    if (!found) {
      this.tabMenu = null;
      return div();
    }
    const panel = v_flex()
      .id("tabs-menu")
      .absolute()
      .left(Math.max(4, menu.at.x))
      .top(Math.max(4, menu.at.y))
      .w(240)
      .p(4)
      .rounded(7)
      .border_1()
      .border_color(t.border)
      .bg(t.popover)
      .shadow_lg()
      .text_size(TEXT.tab)
      .on_mouse_down_out((_e, cx) => {
        this.tabMenu = null;
        cx.notify();
      });
    this.tabMenuItems(found.tab).forEach((group, g) => {
      if (g) panel.child(div().h(1).my(4).flex_none().bg(t.border));
      for (const item of group)
        panel.child(
          div()
            .id(`tabs-menu-${item.id}`)
            .flex_none()
            .h(24)
            .px(8)
            .gap(9)
            .flex()
            .items_center()
            .rounded(7)
            .cursor_pointer()
            .hover((s) => s.bg(activeFill(t)))
            .on_click((_e, cx) => {
              this.tabMenu = null;
              item.run(cx);
              cx.notify();
            })
            .child(Icon(item.icon, 14).text_color(t.muted))
            .child(div().flex_1().min_w(0).truncate().child(item.label)),
        );
    });
    return panel;
  },

  closeDialog(t) {
    const closing = this.closing;
    const tab = findTab(this.layout, closing.id)?.tab;
    const name = tab ? baseName(tab.file.path) : "this file";
    const draft = closing.phase === "draft";
    // A save the person started before closing writes too: no Discard over it.
    const writing = Boolean(this.docOf(closing.id)?.edSaving);
    const saving = closing.phase === "saving" || writing;
    const busy = saving || closing.phase === "discarding";
    if (draft)
      return this.dialogFrame(t, `Close ${name}?`, closing.note, [
        Button({ id: "tabs-close-cancel", label: "Cancel", onClick: (cx) => this.answerClose("cancel", cx) }),
        Button({ id: "tabs-close-keep", label: "Close and keep the draft", primary: true, onClick: (cx) => this.answerClose("keep", cx) }),
      ]);
    return this.dialogFrame(t, `Save changes to ${name}?`, saving ? "Saving…" : closing.note ?? "Your edits are lost if you discard them.", [
      Button({ id: "tabs-close-cancel", label: "Cancel", onClick: (cx) => this.answerClose("cancel", cx) }),
      Button({ id: "tabs-close-discard", label: "Discard", disabled: busy, onClick: (cx) => this.answerClose("discard", cx) }),
      Button({ id: "tabs-close-save", label: saving ? "Saving…" : "Save", primary: true, disabled: busy || Boolean(closing.conflict), onClick: (cx) => this.answerClose("save", cx) }),
    ]);
  },

  dialogFrame(t, title, text, buttons) {
    return div()
      .id("tabs-close-backdrop")
      .absolute()
      .inset_0()
      .flex()
      .items_center()
      .justify_center()
      .bg(`${t.background.slice(0, 7)}99`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(
        v_flex()
          .id("tabs-close")
          .w(360)
          .p(14)
          .gap(10)
          .rounded(7)
          .border_1()
          .border_color(t.border)
          .bg(t.popover)
          .shadow_lg()
          .child(div().font_medium().child(title))
          .child(div().text_size(TEXT.small).text_color(t.muted).child(text))
          .child(h_flex().gap(6).justify_end().children(buttons)),
      );
  },

  // ---- a doc, the host's nested copy ----

  hostOf() {
    return this.embedded ? HOSTS.get(this.embedded) ?? null : null;
  },

  // A doc's entry: its tab in the host's layout, in the registry's shape.
  docEntry() {
    const host = this.hostOf();
    const found = host && findTab(host.layout, this.tabId);
    if (!found) return null;
    const view = found.tab.view ?? {};
    return {
      file: found.tab.file,
      preview: found.tab.preview,
      markdown: view.markdown,
      editing: view.editing,
      side: view.side,
      display: view.display,
      space: host.viewerSpace,
      tab: host.viewerEntry()?.tab ?? null,
    };
  },

  // What a doc records about itself (editing, Markdown's view, kept) goes on its tab.
  docChanged(change) {
    const host = this.hostOf();
    if (!host || !findTab(host.layout, this.tabId)) return;
    const view = {};
    for (const key of ["markdown", "editing", "side", "display"]) if (key in change) view[key] = change[key];
    const next = { view };
    if (change.preview === false) next.preview = false;
    host.setLayout(updateTab(host.layout, this.tabId, next));
  },

  // A link followed in a doc opens beside it, in the same host.
  docOpen(file, keep = false) {
    const host = this.hostOf();
    if (!host || !goodFile(file)) return;
    host.openInTabs(file, { keep });
  },

  // The host's asks, run with the doc's own context.
  drainDoc(cx) {
    this.docDrainQueued = false;
    const queue = this.docQueue ?? [];
    this.docQueue = [];
    for (const action of queue) {
      if (action === "sync") this.syncViewer(cx);
      else if (action === "focus") this.focusDoc();
      else if (action === "save") {
        if (this.ed?.dirty && !this.edConflict) this.save(cx);
      } else if (action === "discard") this.discardEdits();
    }
    cx.notify();
  },

  focusDoc() {
    if (this.ed) this.edFocus.focus();
    else if (this.showsPreview?.()) this.codeFocus.focus();
    else this.hostOf()?.tabsFocus?.focus();
  },

  // Close without saving, asked for: the edits and their draft go. A draft still waiting for a
  // choice (offerDraft, made against an older file) isn't these edits and stays.
  discardEdits() {
    const file = this.file;
    const keepDraft = Boolean(this.edDraft);
    this.edDiscarded = true;
    this.ed = null;
    this.edSyntax = null;
    if (file?.path && !keepDraft) this.dropDraft?.(file);
  },
};

function dropLine(t, after) {
  return div()
    .absolute()
    .top(3)
    .bottom(3)
    .w(2)
    .rounded_full()
    .bg(fieldBorder(t, true))
    .when(after, (el) => el.right(-2))
    .when(!after, (el) => el.left(-2));
}

