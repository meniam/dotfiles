// The file view's edit mode: Edit in the file's header turns the code into an editor drawn
// here, row by row, from editor/core.js (what an edit does) and editor/language.js (Lezer's
// colours). Herdr gives a mod no text editing primitive it can colour, so this draws the
// text, selection and cursor itself and reads the keyboard and pointer directly. Columns
// are placed by the code font's measured character width, which assumes a monospace font.
//
// Unsaved edits are kept as a draft under Herdr's data folder every few seconds and when the
// tab closes, and come back the next time the file is edited.
import { div } from "gpui-kit";
import { InputState, h_flex, v_flex } from "gpui-base";
import { appHome, readTextFile, settings, theme, writeTextFile } from "herdr";
import { mkdir, readFile, unlink, writeFile } from "fs/promises";
import { EditorCore } from "../editor/core.js";
import { colAtVisual, expandTabs, visualCol } from "../editor/doc.js";
import { Syntax, languageOf, languageTraits, parserFor } from "../editor/language.js";
import { syntaxColors } from "../syntax.js";
import { GUTTER_COLORS, TEXT, TextButton, TextField, codeFont, codeSize } from "./ui.js";
import { isLight } from "../files/file-icons.js";
import { isMarkdown } from "../files/model.js";
import { LIVE_MAX_CHARS, LIVE_TOP } from "./live.js";

const TAB_SIZE = 4;
const PAD = 6;
const BAR = 3;
const SCROLLBAR = 10;
const MAX_EDIT_CHARS = 1000000;
const PARSE_SCREEN_MS = 30;
const PARSE_STEP_MS = 10;
const PARSE_PAUSE_MS = 12;
// How long typing has to stop before a heavy text is parsed again.
const TYPING_PAUSE_MS = 400;
const DRAFT_MS = 3000;
const MESSAGE_MS = 2500;
const DRAFTS = () => `${appHome()}/data/myazin-files-drafts`;

const rowHeight = () => Math.round(codeSize() * 1.6);

// Herdr reports pointer positions and measured sizes in window pixels, which the window's
// zoom has scaled; lengths written in the view are not. Everything here works in the latter.
const zoom = () => settings().zoom || 1;
const unzoom = (p) => ({ x: p.x / zoom(), y: p.y / zoom() });

// A short stable name for a path, for its draft's file.
const draftName = (path) => {
  let hash = 2166136261;
  for (let i = 0; i < path.length; i++) hash = Math.imul(hash ^ path.charCodeAt(i), 16777619);
  return `${(hash >>> 0).toString(16)}.json`;
};

// The keystroke without Shift, the modifiers in a fixed order: `cmd-left`, `alt-backspace`.
const chord = (event) => {
  const m = event.modifiers ?? {};
  return `${m.control ? "ctrl-" : ""}${m.alt ? "alt-" : ""}${m.platform ? "cmd-" : ""}${event.key}`;
};

const READ_KEYS = new Set(["cmd-a", "cmd-c", "cmd-f", "cmd-g", "escape"]);

const MOVES = {
  left: "left",
  right: "right",
  up: "up",
  down: "down",
  "alt-left": "wordLeft",
  "alt-right": "wordRight",
  home: "lineStart",
  end: "lineEnd",
  "cmd-left": "lineStart",
  "cmd-right": "lineEnd",
  "ctrl-a": "lineStart",
  "ctrl-e": "lineEnd",
  "cmd-up": "docStart",
  "cmd-down": "docEnd",
  "cmd-home": "docStart",
  "cmd-end": "docEnd",
  pageup: "pageUp",
  pagedown: "pageDown",
};

export const editorMethods = {
  // Made once per viewer: the keyboard handle and the find bar's two fields.
  initEditor(cx) {
    this.edFocus = cx.focus_handle();
    this.edQuery = null;
    this.edReplace = null;
    this.edCharW = codeSize() * 0.6;
    this.edSize = { width: 0, height: 0 };
    this.edScrollTop = 0;
    this.edScrollX = 0;
    this.edFind = { open: false, replace: false, caseSensitive: false, regex: false, wholeWord: false, index: -1 };
  },

  // The find bar's fields, made on first use: an input state can't be made while drawing.
  makeFindFields() {
    if (this.edQuery) return;
    this.edQuery = InputState.new({ placeholder: "Find" });
    this.edReplace = InputState.new({ placeholder: "Replace" });
    // Which find field has the keyboard, for its lavender border.
    for (const [state, key] of [[this.edQuery, "edQueryFocused"], [this.edReplace, "edReplaceFocused"]]) {
      state.on("focus", (_e, cx) => {
        this[key] = true;
        cx.notify();
      });
      state.on("blur", (_e, cx) => {
        this[key] = false;
        cx.notify();
      });
    }
    this.edQuery.on("change", (_e, cx) => {
      this.edFind.index = -1;
      this.findFrom(false, cx, { fromStart: true });
    });
    this.edQuery.on("submit", (e, cx) => this.findFrom(Boolean(e?.shift), cx));
    this.edReplace.on("submit", (_e, cx) => this.replaceOne(cx));
  },

  // Edit can't open a file on another machine (Herdr writes only here), a picture, or one cut
  // short for the viewer. Markdown's preview, which only reads, opens either.
  canEdit() {
    const file = this.file;
    return Boolean(file && !file.on && this.text !== undefined && !this.problem && (!this.ed || this.edReadOnly) && this.editable !== false);
  },

  // `readOnly`: markdown's preview, the live mode with no cursor and no edits.
  startEditing(cx, { readOnly = false } = {}) {
    const file = this.file;
    if (this.ed && this.edReadOnly && !readOnly) return this.editFromReading(cx);
    if (!file || (file.on && !readOnly) || this.ed || this.edStarting) return;
    this.edStarting = true;
    cx.spawn(async (cx) => {
      let raw;
      try {
        raw = await readTextFile(file.path, { on: file.on });
      } catch {
        raw = null;
      }
      this.edStarting = false;
      if (this.file !== file || this.ed) return;
      if (raw === null || raw.includes("\0") || raw.length > MAX_EDIT_CHARS) {
        this.editable = false;
        this.flash(raw === null ? "This file can't be read." : "This file can't be edited here: it's binary or too large.", cx);
        return;
      }
      this.openEditor(file, raw, cx, readOnly);
      if (!readOnly) await this.offerDraft(file, raw, cx);
    });
  },

  // The preview becomes the editor in place: same text, same scroll.
  editFromReading(cx) {
    if (!this.ed || !this.edReadOnly || this.file?.on) return;
    this.edReadOnly = false;
    this.edLive = null;
    this.setViewer(this.viewerId, { editing: true, preview: false });
    this.edFocus.focus();
    cx.notify();
    const file = this.file;
    cx.spawn(async (cx) => this.offerDraft(file, this.edBase, cx));
  },

  // Out of the preview, for Code or Rich.
  closeReading() {
    if (!this.ed || !this.edReadOnly) return;
    this.ed = null;
    this.edSyntax = null;
    this.edReadOnly = false;
    this.edFind.open = false;
  },

  openEditor(file, raw, cx, readOnly = false) {
    const language = languageOf(file.path);
    this.edReadOnly = readOnly;
    const traits = languageTraits(language);
    this.edLanguage = language;
    this.edLive = null;
    this.edGoal = null;
    this.ed = new EditorCore(raw, { tabSize: TAB_SIZE, ...traits });
    this.edSyntax = new Syntax(parserFor(language));
    this.edSyntax.edit([], this.ed.doc.input());
    this.edBase = raw;
    this.edConflict = null;
    this.edDraft = null;
    this.edDraftId = 0;
    this.edScrollTop = 0;
    this.edScrollX = 0;
    // A terminal link's line, or the line the viewer was marking.
    const line = this.jumpLine ?? this.markedLine;
    if (line) this.ed.setSelection(this.ed.doc.lineStart(line - 1));
    // An edited file keeps its tab: a click in the tree opens another one beside it.
    if (!readOnly) {
      this.setViewer(this.viewerId, { editing: true, preview: false });
      this.edFocus.focus();
    }
    if (!readOnly || line) this.revealCursor(true);
    this.parseLater(cx);
    if (!this.edDraftTimer) {
      this.edDraftTimer = true;
      cx.timer.every(DRAFT_MS, (cx) => this.keepDraft(cx));
      // Mermaid diagrams the live layout asked for, drawn in the background.
      cx.timer.every(300, (cx) => this.drawDiagrams(cx));
    }
    cx.notify();
  },

  // Done: back to the viewer. Only with nothing unsaved; the header offers Save and Revert.
  stopEditing(cx) {
    if (!this.ed || this.ed.dirty) return;
    // Markdown goes back to its preview, which is this editor with the edits turned off.
    if (this.edLanguage === "markdown" && this.markdownView() === "preview") {
      this.edReadOnly = true;
      this.edLive = null;
      this.edFind.open = false;
      this.setViewer(this.viewerId, { editing: false });
      this.dropDraft(this.file?.path);
      cx.notify();
      return;
    }
    this.ed = null;
    this.edSyntax = null;
    this.edConflict = null;
    this.edFind.open = false;
    this.setViewer(this.viewerId, { editing: false });
    this.dropDraft(this.file?.path);
    this.readFile(cx);
    cx.notify();
  },

  // The tab was editing before the mod reloaded or the window reopened: edit again.
  // A markdown file in Preview opens read-only the same way.
  resumeEditing(cx) {
    const asked = this.viewerEntry()?.editing ?? this.viewerEditing;
    if (this.ed || this.edStarting || this.editable === false) return;
    if (this.text === undefined || this.problem || !this.file) return;
    if (asked && !this.file.on) this.startEditing(cx);
    else if (isMarkdown(this.file.path) && this.markdownView() === "preview" && this.text.length <= LIVE_MAX_CHARS) this.startEditing(cx, { readOnly: true });
  },

  // The tab is switching to another file: unsaved edits are kept as a draft.
  leaveEditor() {
    this.editable = undefined;
    const ed = this.ed;
    if (!ed) return;
    if (ed.dirty) this.writeDraft(ed, this.file, this.edBase).catch((e) => console.warn(`myazin-files: draft not kept: ${e?.message ?? e}`));
    this.ed = null;
    this.edSyntax = null;
    this.edConflict = null;
    this.edDraft = null;
    this.edReadOnly = false;
    this.edFind.open = false;
    this.setViewer(this.viewerId, { editing: false });
  },

  revert(cx) {
    if (!this.ed) return;
    this.ed.reset(this.edBase);
    this.edSyntax.edit(this.ed.takeChanges(), this.ed.doc.input());
    this.edConflict = null;
    this.dropDraft(this.file.path);
    this.parseLater(cx);
    cx.notify();
  },

  // ---- saving ----

  save(cx, { overwrite = false } = {}) {
    const ed = this.ed;
    const file = this.file;
    if (!ed) return;
    // A save asked for while one is writing runs after it: two task ticks in the preview
    // in a row both reach the disk.
    if (this.edSaving) {
      this.edSaveAgain = true;
      return;
    }
    const text = ed.text();
    const id = ed.stateId();
    this.edSaving = true;
    cx.spawn(async (cx) => {
      try {
        let expected = this.edBase;
        if (overwrite) expected = await readTextFile(file.path);
        await writeTextFile(file.path, text, expected);
        if (this.ed !== ed) return;
        this.edBase = text;
        this.edConflict = null;
        if (ed.stateId() === id) ed.markSaved();
        else ed.savedId = id;
        this.dropDraft(file.path);
        this.flash("Saved", cx);
        this.readHunks(cx);
      } catch (e) {
        if (this.ed !== ed) return;
        // Rejected because the file isn't what was loaded: someone else changed it.
        const disk = await readTextFile(file.path).catch(() => null);
        if (disk !== null && disk !== this.edBase) this.edConflict = { disk };
        else this.flash(`Couldn't save: ${e?.message ?? e}`, cx, true);
      } finally {
        this.edSaving = false;
        const again = this.edSaveAgain;
        this.edSaveAgain = false;
        if (again && this.ed === ed && ed.dirty && !this.edConflict) this.save(cx);
        cx.notify();
      }
    });
  },

  // The viewer read the file again. Unchanged edits follow the disk; changed ones stay and the
  // header says the file changed underneath them.
  editorDisk(raw, cx) {
    const ed = this.ed;
    if (!ed || raw === null || raw === this.edBase || this.edSaving) return;
    if (!ed.dirty) {
      this.edBase = raw;
      ed.reset(raw);
      this.edSyntax.edit(ed.takeChanges(), ed.doc.input());
      this.parseLater(cx);
      cx.notify();
    } else if (this.edConflict?.disk !== raw) {
      this.edConflict = { disk: raw };
      cx.notify();
    }
  },

  // Throws away the edits for what's on disk now.
  takeDisk(cx) {
    const disk = this.edConflict?.disk;
    if (!this.ed || disk === undefined) return;
    this.edBase = disk;
    this.ed.reset(disk);
    this.edSyntax.edit(this.ed.takeChanges(), this.ed.doc.input());
    this.edConflict = null;
    this.dropDraft(this.file.path);
    this.parseLater(cx);
    cx.notify();
  },

  // ---- drafts ----

  async writeDraft(ed = this.ed, file = this.file, base = this.edBase) {
    if (!ed || !file || !ed.dirty) return;
    await mkdir(DRAFTS(), { recursive: true }).catch(() => {});
    await writeFile(
      `${DRAFTS()}/${draftName(file.path)}`,
      JSON.stringify({ path: file.path, base, text: ed.text(), at: Date.now() }),
    );
  },

  keepDraft(cx) {
    const ed = this.ed;
    if (!ed || !ed.dirty || ed.stateId() === this.edDraftId) return;
    this.edDraftId = ed.stateId();
    cx.spawn(async () => {
      await this.writeDraft().catch((e) => console.warn(`myazin-files: draft not kept: ${e?.message ?? e}`));
    });
  },

  dropDraft(path) {
    if (!path) return;
    unlink(`${DRAFTS()}/${draftName(path)}`).catch(() => {});
  },

  // A draft left for this file comes back as one undoable step. One made against a different
  // version of the file waits for a choice in the header.
  async offerDraft(file, raw, cx) {
    let draft = null;
    try {
      draft = JSON.parse(await readFile(`${DRAFTS()}/${draftName(file.path)}`, "utf8"));
    } catch {
      return;
    }
    if (!draft || draft.path !== file.path || typeof draft.text !== "string" || !this.ed || this.file !== file) return;
    if (draft.text === raw) return this.dropDraft(file.path);
    if (draft.base === raw) this.restoreDraft(draft, cx);
    else {
      this.edDraft = draft;
      cx.notify();
    }
  },

  restoreDraft(draft, cx) {
    if (!this.ed) return;
    this.ed.reset(draft.text, { undoable: true });
    this.edSyntax.edit(this.ed.takeChanges(), this.ed.doc.input());
    this.edDraft = null;
    this.parseLater(cx);
    this.flash("Restored unsaved edits", cx);
  },

  // ---- colours ----

  // Parses on in the background until the whole file is done, redrawing when it finishes.
  parseLater(cx) {
    if (this.edParsing) return;
    this.edParsing = true;
    const step = (cx) => {
      const syntax = this.edSyntax;
      if (!syntax || this.closed) {
        this.edParsing = false;
        return;
      }
      // A heavy text waits for a pause in typing: each of its steps holds everything up.
      if (syntax.heavy && Date.now() - (syntax.editedAt ?? 0) < TYPING_PAUSE_MS) {
        cx.timer.after(TYPING_PAUSE_MS, step);
        return;
      }
      const before = syntax.tree;
      const done = syntax.continue(PARSE_STEP_MS);
      if (done) {
        this.edParsing = false;
        if (syntax.tree !== before) cx.notify();
        return;
      }
      // The screen wasn't covered when it was drawn: show it as soon as it is.
      if (this.edUncovered && syntax.treeLen >= this.edUncovered) {
        this.edUncovered = 0;
        cx.notify();
      }
      cx.timer.after(PARSE_PAUSE_MS, step);
    };
    cx.timer.after(PARSE_PAUSE_MS, step);
  },

  // ---- messages ----

  flash(text, cx, error = false) {
    const at = Date.now();
    this.edMessage = { text, error, at };
    cx.notify();
    cx.timer.after(MESSAGE_MS, (cx) => {
      if (this.edMessage?.at === at) {
        this.edMessage = null;
        cx.notify();
      }
    });
  },

  // ---- geometry ----

  gutterWidth() {
    // Live markdown has no line numbers: the bar for changes and a margin.
    if (this.liveOn()) return BAR + 12;
    const digits = String(this.ed?.doc.lineCount ?? 1).length;
    return BAR + Math.max(3, digits + 1) * this.edCharW + codeSize();
  },

  textWidth() {
    return Math.max(0, this.edSize.width - this.gutterWidth() - SCROLLBAR);
  },

  // The text position under a point in the editor's box.
  posAt(point) {
    if (this.liveOn()) return this.livePosAt(point);
    const ed = this.ed;
    const row = rowHeight();
    const line = Math.max(0, Math.min(ed.doc.lineCount - 1, Math.floor((point.y + this.edScrollTop) / row)));
    if (point.y + this.edScrollTop < 0) return 0;
    if (Math.floor((point.y + this.edScrollTop) / row) >= ed.doc.lineCount) return ed.doc.length;
    const x = point.x - this.gutterWidth() - PAD + this.edScrollX;
    const col = colAtVisual(ed.doc.line(line), x / this.edCharW, TAB_SIZE);
    return ed.doc.lineStart(line) + col;
  },

  maxScrollTop() {
    const content = this.liveOn() ? LIVE_TOP + this.liveLayout().height : (this.ed?.doc.lineCount ?? 0) * rowHeight();
    // The last line can scroll up to the middle, so it never has to be read at the bottom edge.
    return Math.max(0, content - this.edSize.height / 2);
  },

  widestLine() {
    const ed = this.ed;
    if (this.edWidestFor !== ed.version) {
      this.edWidestFor = ed.version;
      let most = 0;
      for (const line of ed.doc.lines) if (line.length > most) most = line.length;
      this.edWidest = most;
    }
    return this.edWidest;
  },

  maxScrollX() {
    if (this.liveOn()) return 0;
    return Math.max(0, (this.widestLine() + 8) * this.edCharW - this.textWidth());
  },

  scrollTo(top, x) {
    this.edScrollTop = Math.max(0, Math.min(this.maxScrollTop(), top));
    this.edScrollX = Math.max(0, Math.min(this.maxScrollX(), x));
  },

  // Scrolls the least that brings the cursor on screen; `center` puts it in the middle.
  revealCursor(center = false) {
    const ed = this.ed;
    if (!ed || !this.edSize.height) {
      this.edRevealPending = center ? "center" : "near";
      return;
    }
    if (this.liveOn()) return this.liveRevealCursor(center);
    const row = rowHeight();
    const { line, col } = ed.doc.lineCol(ed.head);
    const y = line * row;
    let top = this.edScrollTop;
    if (center) top = y - this.edSize.height / 2;
    else if (y < top) top = y;
    else if (y + row > top + this.edSize.height) top = y + row - this.edSize.height;
    const x = visualCol(ed.doc.line(line), col, TAB_SIZE) * this.edCharW;
    let left = this.edScrollX;
    const width = this.textWidth() - PAD * 2;
    if (x < left) left = Math.max(0, x - width / 3);
    else if (x > left + width) left = x - width + width / 3;
    this.scrollTo(top, left);
  },

  // ---- keyboard ----

  editorKey(event, cx) {
    const ed = this.ed;
    if (!ed) return;
    const key = chord(event);
    const shift = Boolean(event.modifiers?.shift);
    let handled = true;
    let reveal = true;
    const page = Math.max(1, Math.floor(this.edSize.height / rowHeight()) - 1);
    const rows = { up: -1, down: 1, pageup: -page, pagedown: page }[key];
    // The preview only moves, selects, copies and finds.
    if (this.edReadOnly && !rows && !MOVES[key] && !READ_KEYS.has(key)) return;
    if (rows && this.liveOn()) this.liveVertical(rows, shift);
    else if (MOVES[key]) ed.move(MOVES[key], { select: shift, page });
    else
      switch (key) {
        case "backspace":
          ed.backspace();
          break;
        case "alt-backspace":
          ed.backspace({ word: true });
          break;
        case "cmd-backspace":
          ed.backspace({ line: true });
          break;
        case "delete":
          ed.deleteForward();
          break;
        case "alt-delete":
          ed.deleteForward({ word: true });
          break;
        case "enter":
          ed.newline();
          break;
        case "tab":
          if (shift) ed.outdent();
          else ed.indent();
          break;
        case "cmd-z":
          if (shift) ed.redo();
          else ed.undo();
          break;
        case "cmd-y":
          ed.redo();
          break;
        case "cmd-a":
          ed.selectAll();
          reveal = false;
          break;
        case "cmd-c":
          cx.write_to_clipboard(ed.copyText());
          reveal = false;
          break;
        case "cmd-x":
          cx.write_to_clipboard(ed.cut());
          break;
        case "cmd-v": {
          const text = cx.read_from_clipboard();
          if (text) ed.paste(text);
          break;
        }
        case "cmd-s":
          this.save(cx);
          reveal = false;
          break;
        case "cmd-f":
          this.openFind(false, cx);
          reveal = false;
          break;
        case "cmd-alt-f":
          this.openFind(true, cx);
          reveal = false;
          break;
        case "cmd-g":
          this.findFrom(shift, cx);
          reveal = false;
          break;
        case "cmd-l":
          ed.selectLine(ed.doc.lineAt(ed.head));
          break;
        case "alt-up":
        case "alt-down":
          if (shift) ed.duplicateLines();
          else ed.moveLines(key === "alt-up" ? -1 : 1);
          break;
        case "escape":
          if (this.edFind.open) this.closeFind(cx);
          else if (!ed.empty) ed.setSelection(ed.head);
          else handled = false;
          break;
        default: {
          const m = event.modifiers ?? {};
          const ch = event.key_char;
          if (ch && !m.platform && !m.control && ch !== "\r" && ch !== "\n") ed.type(ch);
          else if (event.key === "space" && !m.platform && !m.control) ed.type(" ");
          else handled = false;
        }
      }
    if (!handled) return;
    cx.stop_propagation();
    this.afterEdit(cx, reveal);
  },

  // After any command: colours follow the text, and the view follows the cursor.
  afterEdit(cx, reveal = true) {
    const ed = this.ed;
    if (!ed) return;
    const changes = ed.takeChanges();
    if (changes.length) {
      this.edSyntax.edit(changes, ed.doc.input());
      this.parseLater(cx);
    }
    if (reveal) this.revealCursor();
    cx.notify();
  },

  // ---- pointer ----

  // Cmd held while editing live markdown: links show the hand, as a click would open them.
  trackCmd(modifiers, cx) {
    const cmd = Boolean(modifiers?.platform);
    if (cmd === Boolean(this.edCmd)) return;
    this.edCmd = cmd;
    if (this.liveOn() && !this.edReadOnly) cx.notify();
  },

  editorMouseDown(event, cx) {
    const ed = this.ed;
    if (!ed || !event.local_position) return;
    this.edFocus.focus();
    const point = unzoom(event.local_position);
    const pos = this.posAt(point);
    // A task's box ticks on a click, in the preview and while editing.
    // A file on another machine can't be saved, so its tasks don't tick.
    const task = this.liveOn() && !this.file?.on && event.click_count === 1 && !event.modifiers?.shift ? this.liveTaskAt(point) : null;
    if (task) return this.toggleTask(task, cx);
    const fold = this.liveOn() && event.click_count === 1 && !event.modifiers?.shift ? this.liveFoldAt(point) : -1;
    if (fold >= 0) return this.toggleFold(fold, cx);
    // A link opens on a click in the preview, on Cmd-click while editing.
    if (this.liveOn() && event.click_count === 1 && !event.modifiers?.shift && (this.edReadOnly || event.modifiers?.platform)) {
      const url = this.edSyntax?.linkAt(ed.doc, pos);
      if (url) return this.liveFollow(url, cx) || this.followLink(url, cx);
    }
    if (event.click_count === 2) {
      ed.selectWord(pos);
      this.edDrag = { mode: "word", origin: { from: ed.from, to: ed.to } };
    } else if (event.click_count >= 3) {
      ed.selectLine(ed.doc.lineAt(pos));
      this.edDrag = { mode: "line", origin: { from: ed.from, to: ed.to } };
    } else {
      if (event.modifiers?.shift) ed.setSelection(ed.anchor, pos);
      else ed.setSelection(pos);
      this.edDrag = { mode: "char" };
    }
    cx.notify();
  },

  editorMouseMove(event, cx) {
    const ed = this.ed;
    this.trackCmd(event.modifiers, cx);
    if (this.edThumb) return this.dragThumb(event, cx);
    if (!ed || !this.edDrag || event.pressed_button !== "left") return;
    const point = unzoom(event.local_position);
    const pos = this.posAt(point);
    const drag = this.edDrag;
    if (drag.mode === "char") ed.setSelection(ed.anchor, pos);
    else {
      const unit = drag.mode === "word" ? ed.wordAt(pos) : lineRange(ed, pos);
      if (pos < drag.origin.from) ed.setSelection(drag.origin.to, unit.from);
      else ed.setSelection(drag.origin.from, Math.max(unit.to, drag.origin.to));
    }
    // Held past an edge, the text scrolls toward the pointer.
    const row = rowHeight();
    if (point.y < 0) this.scrollTo(this.edScrollTop - row, this.edScrollX);
    else if (point.y > this.edSize.height) this.scrollTo(this.edScrollTop + row, this.edScrollX);
    else this.revealCursor();
    cx.notify();
  },

  editorMouseUp() {
    this.edDrag = null;
    this.edThumb = null;
  },

  editorWheel(event, cx) {
    if (!this.ed) return;
    const row = rowHeight();
    const dy = event.delta_lines ? event.delta_lines.y * row * 3 : event.delta.y / zoom();
    let dx = event.delta_lines ? event.delta_lines.x * this.edCharW * 3 : event.delta.x / zoom();
    let y = dy;
    // Shift turns a mouse wheel sideways.
    if (event.modifiers?.shift && !dx) {
      dx = dy;
      y = 0;
    }
    // In live markdown a table wider than the column takes the sideways part.
    if (this.liveOn() && event.local_position && this.liveScrollTable(unzoom(event.local_position), dx)) dx = 0;
    this.scrollTo(this.edScrollTop - y, this.edScrollX - dx);
    cx.stop_propagation();
    cx.notify();
  },

  // The scrollbar's thumb, dragged.
  thumbDown(event, cx) {
    this.edThumb = { y: event.position.y / zoom(), top: this.edScrollTop };
    cx.stop_propagation();
  },

  dragThumb(event, cx) {
    if (event.pressed_button !== "left") return (this.edThumb = null);
    const { thumb, track } = this.thumbGeometry();
    const room = track - thumb;
    if (room <= 0) return;
    const moved = event.position.y / zoom() - this.edThumb.y;
    this.scrollTo(this.edThumb.top + (moved / room) * this.maxScrollTop(), this.edScrollX);
    cx.notify();
  },

  thumbGeometry() {
    const track = this.edSize.height;
    const content = this.maxScrollTop() + track;
    const thumb = Math.max(24, (track * track) / Math.max(content, 1));
    const top = this.maxScrollTop() ? (this.edScrollTop / this.maxScrollTop()) * (track - thumb) : 0;
    return { thumb, track, top };
  },

  // ---- find ----

  findOptions() {
    const { caseSensitive, regex, wholeWord } = this.edFind;
    return { caseSensitive, regex, wholeWord };
  },

  openFind(replace, cx) {
    this.makeFindFields();
    const ed = this.ed;
    this.edFind.open = true;
    this.edFind.replace = replace || this.edFind.replace;
    // A selection on one line becomes what's looked for.
    if (ed && !ed.empty && !ed.selectedText().includes("\n")) this.edQuery.set_value(ed.selectedText());
    this.edQuery.focus();
    cx.notify();
  },

  closeFind(cx) {
    this.edFind.open = false;
    this.edFocus.focus();
    cx.notify();
  },

  findFrom(backward, cx, { fromStart = false } = {}) {
    const ed = this.ed;
    const query = this.edQuery?.value() ?? "";
    if (!ed || !query) return cx.notify();
    if (fromStart) ed.setSelection(ed.from);
    this.edFind.index = ed.findNext(query, this.findOptions(), backward);
    this.revealCursor(true);
    cx.notify();
  },

  replaceOne(cx) {
    const ed = this.ed;
    const query = this.edQuery?.value() ?? "";
    if (!ed || !query) return;
    this.edFind.index = ed.replaceOne(query, this.edReplace.value(), this.findOptions());
    this.afterEdit(cx);
    this.revealCursor(true);
  },

  replaceAll(cx) {
    const ed = this.ed;
    const query = this.edQuery?.value() ?? "";
    if (!ed || !query) return;
    const count = ed.replaceAll(query, this.edReplace.value(), this.findOptions());
    this.afterEdit(cx);
    this.flash(count === 1 ? "Replaced 1 match" : `Replaced ${count} matches`, cx);
  },

  toggleFind(option, cx) {
    this.edFind[option] = !this.edFind[option];
    this.edFind.index = -1;
    cx.notify();
  },

  findBar() {
    const t = theme();
    const ed = this.ed;
    const query = this.edQuery.value();
    const { matches, error } = ed.findAll(query, this.findOptions());
    const current = matches.findIndex((m) => m.from === ed.from && m.to === ed.to);
    const count = error ? "Bad pattern" : !query ? "" : matches.length ? `${current + 1 || "?"} of ${matches.length}` : "No results";
    const toggle = (id, label, option, tip) =>
      div()
        .id(id)
        .flex_none()
        .px(5)
        .h(22)
        .rounded(6)
        .items_center()
        .flex()
        .cursor_pointer()
        .text_size(TEXT.caption)
        .font_family(codeFont())
        .text_color(this.edFind[option] ? t.foreground : t.dim)
        .when(this.edFind[option], (el) => el.bg(t.selected))
        .hover((el) => el.bg(t.hover))
        .tooltip(tip)
        .on_click((_e, cx) => this.toggleFind(option, cx))
        .child(label);
    const row = (id) => h_flex().id(id).gap(6).items_center().w_full();
    return v_flex()
      .id("ed-find")
      .flex_none()
      .px(10)
      .py(6)
      .gap(6)
      .border_b(1)
      .border_color(t.border)
      .bg(t.chrome ?? t.background)
      .on_key_down((event, cx) => {
        if (event.keystroke === "escape") this.closeFind(cx);
        else if (event.keystroke === "cmd-g" || event.keystroke === "cmd-shift-g")
          this.findFrom(event.keystroke === "cmd-shift-g", cx);
        else return;
        cx.stop_propagation();
      })
      .child(
        row("ed-find-row")
          .child(
            div()
              .id("ed-find-replace-toggle")
              .flex_none()
              .w(16)
              .cursor_pointer()
              .text_color(t.dim)
              .tooltip("Replace")
              .on_click((_e, cx) => {
                this.edFind.replace = !this.edFind.replace;
                cx.notify();
              })
              .child(this.edFind.replace ? "▾" : "▸"),
          )
          .child(TextField({ id: "ed-find-input", state: this.edQuery, height: 26, focused: Boolean(this.edQueryFocused) }))
          .child(toggle("ed-find-case", "Aa", "caseSensitive", "Match case"))
          .child(toggle("ed-find-word", "ab", "wholeWord", "Whole word"))
          .child(toggle("ed-find-regex", ".*", "regex", "Regular expression"))
          .child(
            div()
              .flex_none()
              .min_w(70)
              .text_size(TEXT.caption)
              .text_color(error ? t.ansi1 : t.dim)
              .child(count),
          )
          .child(TextButton({ id: "ed-find-prev", label: "↑", onClick: (cx) => this.findFrom(true, cx) }))
          .child(TextButton({ id: "ed-find-next", label: "↓", onClick: (cx) => this.findFrom(false, cx) }))
          .child(TextButton({ id: "ed-find-close", label: "✕", onClick: (cx) => this.closeFind(cx) })),
      )
      .when(this.edFind.replace, (el) =>
        el.child(
          row("ed-replace-row")
            .child(div().flex_none().w(16))
            .child(TextField({ id: "ed-replace-input", state: this.edReplace, height: 26, focused: Boolean(this.edReplaceFocused) }))
            .child(TextButton({ id: "ed-replace-one", label: "Replace", onClick: (cx) => this.replaceOne(cx) }))
            .child(TextButton({ id: "ed-replace-all", label: "All", onClick: (cx) => this.replaceAll(cx) })),
        ),
      );
  },

  // ---- header ----

  // Edit, or while editing: Save, Revert and Done. Shown in the file's header row.
  editorActions() {
    const ed = this.ed;
    if (!ed || this.edReadOnly) {
      if (!this.canEdit()) return [];
      return [TextButton({ id: "viewer-edit", label: "Edit", onClick: (cx) => this.startEditing(cx) })];
    }
    const t = theme();
    const out = [];
    if (this.edMessage)
      out.push(
        div()
          .id("ed-message")
          .flex_none()
          .text_size(TEXT.caption)
          .text_color(this.edMessage.error ? t.ansi1 : t.dim)
          .child(this.edMessage.text),
      );
    // Markdown: live (markup hidden away from the cursor) or the plain source.
    if (this.edLanguage === "markdown")
      out.push(TextButton({ id: "ed-live", label: "Live", active: this.liveOn(), onClick: (cx) => this.toggleLive(cx) }));
    if (ed.dirty) {
      out.push(TextButton({ id: "ed-revert", label: "Revert", onClick: (cx) => this.revert(cx) }));
      out.push(TextButton({ id: "ed-save", label: this.edSaving ? "Saving…" : "Save", active: true, onClick: (cx) => this.save(cx) }));
    } else out.push(TextButton({ id: "ed-done", label: "Done", onClick: (cx) => this.stopEditing(cx) }));
    return out;
  },

  // A line across the top when the file changed under unsaved edits, or a draft is waiting.
  editorNotice() {
    const t = theme();
    const bar = (id, text, buttons) =>
      h_flex()
        .id(id)
        .flex_none()
        .px(10)
        .py(4)
        .gap(8)
        .items_center()
        .border_b(1)
        .border_color(t.border)
        .bg(t.surface ?? t.background)
        .text_size(TEXT.small)
        .child(div().flex_1().min_w(0).text_color(t.foreground).child(text))
        .children(buttons);
    if (this.edConflict)
      return bar("ed-conflict", "The file changed on disk since you started editing.", [
        TextButton({ id: "ed-conflict-reload", label: "Use the disk version", onClick: (cx) => this.takeDisk(cx) }),
        TextButton({ id: "ed-conflict-overwrite", label: "Save mine over it", onClick: (cx) => this.save(cx, { overwrite: true }) }),
      ]);
    if (this.edDraft) {
      const when = new Date(this.edDraft.at).toLocaleString();
      return bar("ed-draft", `Unsaved edits from ${when} were made to an older version of this file.`, [
        TextButton({ id: "ed-draft-restore", label: "Restore", onClick: (cx) => this.restoreDraft(this.edDraft, cx) }),
        TextButton({
          id: "ed-draft-discard",
          label: "Discard",
          onClick: (cx) => {
            this.edDraft = null;
            this.dropDraft(this.file.path);
            cx.notify();
          },
        }),
      ]);
    }
    return null;
  },

  // ---- drawing ----

  editorView() {
    const t = theme();
    const ed = this.ed;
    const row = rowHeight();
    const size = codeSize();
    if (this.edRevealPending && this.edSize.height) {
      const center = this.edRevealPending === "center";
      this.edRevealPending = null;
      this.revealCursor(center);
    }
    const lineCount = ed.doc.lineCount;
    const live = this.liveOn();
    const first = live ? 0 : Math.min(lineCount - 1, Math.floor(this.edScrollTop / row));
    const last = live ? -1 : Math.min(lineCount - 1, first + Math.ceil((this.edSize.height || 800) / row));
    // Colours: parse as far as the screen needs, briefly; the background parse does the rest.
    const syntax = this.edSyntax;
    const runsFor = (from, to, cols = null) => {
      const screenEnd = ed.doc.lineEnd(to);
      // One try per moment, as in views/live.js: a try that ran out of time would spend its
      // budget again on the next call in the same frame.
      // A heavy text (Syntax.step) isn't parsed here at all: its steps can't be cut short.
      if (syntax.treeLen < screenEnd && !syntax.heavy && !(Date.now() - (this.edParseTried ?? 0) < 100) && !syntax.ensure(screenEnd, PARSE_SCREEN_MS)) {
        this.edUncovered = screenEnd;
        this.edParseTried = Date.now();
      }
      return syntax.lineRuns(ed.doc, from, to, cols);
    };
    // Bright blue reads on a dark background where plain blue doesn't. The code font's bold
    // doesn't show here, so strong text gets a colour too.
    const colors = {
      ...syntaxColors(t),
      heading: t.ansi12 ?? t.ansi4,
      // Lavender, Catppuccin's: Mocha on a dark background, Latte on a light one.
      link: isLight(t.background) ? "#7287fd" : "#b4befe",
      strong: t.ansi3,
      code: t.ansi2,
      meta: t.dim,
      invalid: t.ansi1,
      strike: t.dim,
    };
    const focused = this.edFocus.is_focused();
    const query = this.edFind.open ? this.edQuery?.value() ?? "" : "";
    const matches = query ? ed.findAll(query, this.findOptions()).matches : [];
    // The bracket pair moves only with the text, the caret or a new tree; frames come from
    // the mouse and timers too, and the walk to a far bracket took 30 ms each.
    const bracketKey = `${ed.version}:${ed.head}:${ed.empty}:${syntax.treeLen}`;
    if (this.edBracket?.key !== bracketKey || this.edBracket.tree !== syntax.tree || this.edBracket.ed !== ed || this.edBracket.syntax !== syntax)
      this.edBracket = { key: bracketKey, tree: syntax.tree, ed, syntax, at: ed.empty ? ed.matchBracket((pos) => syntax.inText(pos)) : null };
    const bracket = this.edBracket.at;
    const hunks = this.lineMarks();
    const charW = this.edCharW;
    const gutter = this.gutterWidth();
    const textW = this.textWidth();
    const vFirst = Math.max(0, Math.floor(this.edScrollX / charW) - 4);
    const vLast = vFirst + Math.ceil(textW / charW) + 8;
    const runs = live ? [] : runsFor(first, last, { from: vFirst, to: vLast, tab: TAB_SIZE });
    const headLine = ed.doc.lineAt(ed.head);
    const selFrom = ed.from;
    const selTo = ed.to;
    const selection = t.selection ?? t.selected;
    // Where a range of a line sits, as a box in the row's text area.
    // `screen` turns a line column into a screen column (lineScreen).
    const box = (screen, fromCol, toCol, color, id, extra = 0) => {
      const x0 = screen(fromCol) * charW;
      const x1 = screen(toCol) * charW + extra;
      return div()
        .id(id)
        .absolute()
        .top(0)
        .h_full()
        .left(PAD + x0 - this.edScrollX)
        .w(Math.max(1, x1 - x0))
        .bg(color);
    };
    let matchAt = matches.length ? lowerBound(matches, ed.doc.lineStart(first)) : 0;
    const rows = [];
    let rowsTop = first * row - this.edScrollTop;
    if (live) {
      // Live markdown wraps and hides markup, so its rows come from views/live.js.
      const out = this.liveRows({ t, ed, row, runsFor, colors, focused, matches, bracket, hunks, charW, gutter, selection, size });
      for (const r of out.rows) rows.push(r);
      rowsTop = out.top;
    }
    for (let i = first; i <= last; i++) {
      const text = ed.doc.line(i);
      const start = ed.doc.lineStart(i);
      const end = start + text.length;
      const layers = [];
      const screen = lineScreen(text);
      // A box wholly left or right of the screen isn't drawn: a long line can hold thousands
      // of matches. A screen column is never less than its line column.
      const offscreen = (a, b) => a > vLast || screen(b) < vFirst;
      // The selection, past the line's end by a space when it runs on to the next line.
      if (selFrom < selTo && selFrom <= end && selTo >= start && !(selTo === start && selFrom < start)) {
        const a = Math.max(selFrom, start) - start;
        const b = Math.min(selTo, end) - start;
        layers.push(box(screen, a, b, selection, `ed-sel-${i}`, selTo > end ? charW * 0.6 : 0));
      }
      while (matchAt < matches.length && matches[matchAt].from <= end) {
        const m = matches[matchAt];
        if (m.to >= start) {
          const a = Math.max(m.from, start) - start;
          const b = Math.min(m.to, end) - start;
          const isCurrent = m.from === selFrom && m.to === selTo;
          if (!offscreen(a, b)) layers.push(box(screen, a, b, isCurrent ? `${t.ansi3?.slice(0, 7)}66` : `${t.ansi3?.slice(0, 7)}33`, `ed-match-${i}-${matchAt}`));
        }
        if (m.to > end) break;
        matchAt++;
      }
      if (bracket && bracket.to !== null)
        for (const at of [bracket.from, bracket.to])
          if (at >= start && at < end) layers.push(box(screen, at - start, at - start + 1, t.hover ?? selection, `ed-bracket-${i}-${at}`));
      if (bracket && bracket.to === null && bracket.from >= start && bracket.from < end)
        layers.push(box(screen, bracket.from - start, bracket.from - start + 1, `${t.ansi1?.slice(0, 7)}44`, `ed-bracket-${i}-bad`));
      const segments = visibleSegments(text, runs[i - first], vFirst, vLast);
      const caret = i === headLine;
      const mark = hunks[i];
      rows.push(
        h_flex()
          .id(`ed-row-${i}`)
          .h(row)
          .w_full()
          .flex_none()
          .when(caret && ed.empty, (el) => el.bg(t.hover ?? t.surface))
          .child(
            div()
              .w(BAR)
              .h_full()
              .flex_none()
              .when(Boolean(mark), (el) => el.bg(mark)),
          )
          .child(
            div()
              .w(gutter - BAR)
              .flex_none()
              .pr(size * 0.8)
              .text_right()
              .text_color(caret ? t.foreground : t.dim)
              .child(String(i + 1)),
          )
          .child(
            div()
              .id(`ed-text-${i}`)
              .relative()
              .flex_1()
              .h_full()
              .min_w(0)
              .overflow_hidden()
              .children(layers)
              .child(
                h_flex()
                  .absolute()
                  .top(0)
                  .h_full()
                  .items_center()
                  .left(PAD + vFirst * charW - this.edScrollX)
                  .whitespace_nowrap()
                  .children(
                    segments.map((s) =>
                      div()
                        .flex_none()
                        .whitespace_nowrap()
                        .text_color(colors[s.kind] ?? t.foreground)
                        .when(s.kind === "strong" || s.kind === "heading", (el) => el.font_bold())
                        .when(s.kind === "emphasis", (el) => el.italic())
                        .when(s.kind === "strike", (el) => el.line_through())
                        .child(s.text),
                    ),
                  ),
              )
              .when(caret, (el) =>
                el.child(
                  div()
                    .id("ed-caret")
                    .absolute()
                    .top(row * 0.12)
                    .h(row * 0.76)
                    .w(2)
                    .left(PAD + visualCol(text, ed.head - start, TAB_SIZE) * charW - this.edScrollX - 1)
                    .bg(focused ? t.foreground : t.dim),
                ),
              ),
          ),
      );
    }
    const { thumb, top: thumbTop } = this.thumbGeometry();
    const notice = this.editorNotice();
    return v_flex()
      .id("ed-root")
      .flex_1()
      .min_h(0)
      .min_w(0)
      .track_focus(this.edFocus)
      .key_context("MyazinEditor")
      .on_key_down((event, cx) => this.editorKey(event, cx))
      .on_modifiers_changed((event, cx) => this.trackCmd(event.modifiers, cx))
      .when(Boolean(notice), (el) => el.child(notice))
      .when(this.edFind.open && Boolean(this.edQuery), (el) => el.child(this.findBar()))
      .child(
        div()
          .id("ed-area")
          .relative()
          .flex_1()
          .min_h(0)
          .w_full()
          .overflow_hidden()
          .cursor_text()
          .font_family(codeFont())
          .text_size(size)
          .on_size_change((next, cx) => {
            const size = { width: next.width / zoom(), height: next.height / zoom() };
            if (size.width === this.edSize.width && size.height === this.edSize.height) return;
            this.edSize = size;
            cx.notify();
          })
          .on_scroll_wheel((event, cx) => this.editorWheel(event, cx))
          .on_mouse_down("left", (event, cx) => this.editorMouseDown(event, cx))
          .on_window_mouse_move((event, cx) => this.editorMouseMove(event, cx))
          .on_window_mouse_up("left", () => this.editorMouseUp())
          // The code font's character width, measured from a hundred zeros nobody sees.
          .child(
            div()
              .id("ed-probe")
              .absolute()
              .top(0)
              .left(0)
              .invisible()
              .whitespace_nowrap()
              .on_size_change((next, cx) => {
                const width = next.width / zoom() / 100;
                if (width > 0 && Math.abs(width - this.edCharW) > 0.001) {
                  this.edCharW = width;
                  cx.notify();
                }
              })
              .child("0".repeat(100)),
          )
          .child(
            v_flex()
              .id("ed-rows")
              .absolute()
              .left(0)
              .right(0)
              .top(rowsTop)
              .children(rows),
          )
          .when(this.maxScrollTop() > 0, (el) =>
            el.child(
              div()
                .id("ed-thumb")
                .absolute()
                .right(2)
                .w(SCROLLBAR - 4)
                .top(thumbTop)
                .h(thumb)
                .rounded(4)
                .bg(t.border)
                .hover((el) => el.bg(t.dim))
                .on_mouse_down("left", (event, cx) => this.thumbDown(event, cx)),
            ),
          ),
      );
  },

  // Git's marks for the editor's gutter, by zero-based line, from the viewer's hunks. They
  // describe the file on disk, so they're only shown while the text matches it.
  lineMarks() {
    const marks = {};
    if (!this.hunks?.length || this.ed?.dirty) return marks;
    for (const hunk of this.hunks) {
      const color = hunk.kind === "added" ? GUTTER_COLORS.added : hunk.kind === "changed" ? GUTTER_COLORS.modified : null;
      if (!color) continue;
      const count = Number.isFinite(hunk.count) ? hunk.count : (this.ed?.doc.lineCount ?? 0);
      for (let i = 0; i < count; i++) marks[hunk.line + i] = color;
    }
    return marks;
  },
};

// The part of a line between two screen columns as runs of text, tabs drawn as spaces.
// A line column to a screen column, for many calls on one line: a line without tabs maps to
// itself with no walk, and a tabbed one walks once and keeps the table.
function lineScreen(text) {
  if (!text.includes("\t")) return (col) => col;
  let table = null;
  return (col) => {
    if (!table) {
      table = new Int32Array(text.length + 1);
      let v = 0;
      for (let i = 0; i < text.length; i++) {
        table[i] = v;
        v = text.charCodeAt(i) === 9 ? v + TAB_SIZE - (v % TAB_SIZE) : v + 1;
      }
      table[text.length] = v;
    }
    return col <= text.length ? table[Math.max(0, col)] : table[text.length] + col - text.length;
  };
}

function visibleSegments(text, runs, vFirst, vLast) {
  const shown = expandTabs(text, TAB_SIZE);
  if (vFirst >= shown.length) return [];
  const kinds = [];
  let col = 0;
  // Each run's columns, moved to screen columns in one walk along the line: runs come in
  // order, and counting from the line's start for each of thousands of runs on a long line
  // (minified JSON) took seconds a frame.
  const tabs = text.includes("\t");
  let at = 0;
  let screen = 0;
  const toScreen = (c) => {
    if (!tabs) return c;
    if (c < at) {
      at = 0;
      screen = 0;
    }
    for (; at < c && at < text.length; at++) screen = text.charCodeAt(at) === 9 ? screen + TAB_SIZE - (screen % TAB_SIZE) : screen + 1;
    return screen + Math.max(0, c - text.length);
  };
  for (const run of runs ?? []) {
    const a = toScreen(run.from);
    if (a >= vLast) break;
    const b = toScreen(run.to);
    if (a > col) kinds.push({ from: col, to: a, kind: null });
    kinds.push({ from: Math.max(a, col), to: b, kind: run.kind });
    col = Math.max(col, b);
  }
  if (col < shown.length) kinds.push({ from: col, to: shown.length, kind: null });
  const out = [];
  for (const k of kinds) {
    const from = Math.max(k.from, vFirst);
    const to = Math.min(k.to, vLast);
    if (to <= from) continue;
    const piece = shown.slice(from, to);
    const prev = out[out.length - 1];
    if (prev && prev.kind === k.kind) prev.text += piece;
    else out.push({ text: piece, kind: k.kind });
  }
  return out;
}

function lowerBound(matches, pos) {
  let lo = 0;
  let hi = matches.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (matches[mid].to < pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function lineRange(ed, pos) {
  const line = ed.doc.lineAt(pos);
  return { from: ed.doc.lineStart(line), to: line + 1 < ed.doc.lineCount ? ed.doc.lineStart(line + 1) : ed.doc.length };
}
