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
import { appHome, exec, readTextFile, settings, theme, writeTextFile } from "herdr";
import { compareLines, headLines, markAt } from "../editor/marks.js";
import { drafts } from "../editor/drafts.js";
import { mkdir, readFile, unlink, writeFile } from "fs/promises";
import { RemoteConflict, remoteHash, remoteWrite, sha256 } from "../files/remote.js";
import { EditorCore } from "../editor/core.js";
import { applyFormat } from "../editor/format.js";
import { colAtVisual, expandTabs, visualCol } from "../editor/doc.js";
import { LineMap, countChars, docBytes, docEol, formatBytes, hiddenRuns, lineIndents } from "../editor/display.js";
import { Syntax, commentStyle, foldRange, languageOf, languageTraits, parserFor } from "../editor/language.js";
import { syntaxColors } from "../syntax.js";
import { GUTTER_COLORS, Icon, RADIUS, TEXT, TextButton, TextField, activeFill, codeFont, codeSize, fieldBorder } from "./ui.js";
import { LIVE_TOP } from "./live.js";

const TAB_SIZE = 4;
const PAD = 6;
const BAR = 3;
const SCROLLBAR = 10;
const PARSE_SCREEN_MS = 30;
const PARSE_STEP_MS = 10;
const PARSE_PAUSE_MS = 12;
// How long typing has to stop before a heavy text is parsed again.
const TYPING_PAUSE_MS = 400;
const DRAFT_MS = 1000;
const STATUS = 22;
// The fold chevrons' column in the gutter, in code font sizes.
const FOLD_COL = 1;
const FOLD_PAD = 0.4;
// More selections than this are drawn, but only the main cursor's line is highlighted.
const LINE_MARKS = 5000;
const DRAFTS = () => `${appHome()}/data/myazin-files-drafts`;
// Where a save to another machine stages its text (files/remote.js), private to this user.
const REMOTE_STAGE = () => `${appHome()}/data/myazin-files-remote`;

const rowHeight = () => Math.round(codeSize() * 1.6);

// Herdr reports pointer positions and measured sizes in window pixels, which the window's
// zoom has scaled; lengths written in the view are not. Everything here works in the latter.
const zoom = () => settings().zoom || 1;
const unzoom = (p) => ({ x: p.x / zoom(), y: p.y / zoom() });

// What a draft is kept under: the path, and for a file on another machine its machine too,
// so the same path on two machines never shares a draft. A local key stays the bare path,
// as drafts were named before.
export const draftKey = (file) => (typeof file === "string" ? file : file?.on ? `${file.on}\n${file.path}` : file?.path ?? "");
const sameDraft = (draft, file) => draft?.path === file.path && (draft.on ?? null) === (file.on ?? null);

// A short stable name for a path, for its draft's file.
const draftName = (path) => {
  let hash = 2166136261;
  for (let i = 0; i < path.length; i++) hash = Math.imul(hash ^ path.charCodeAt(i), 16777619);
  return `${(hash >>> 0).toString(16)}.json`;
};

// The keystroke without Shift, the modifiers in a fixed order (ctrl, cmd, alt), as the keys
// below are spelled: `cmd-left`, `alt-backspace`, `cmd-alt-f`, `cmd-alt-up`.
export const chord = (event) => {
  const m = event.modifiers ?? {};
  return `${m.control ? "ctrl-" : ""}${m.platform ? "cmd-" : ""}${m.alt ? "alt-" : ""}${event.key}`;
};

const READ_KEYS = new Set(["cmd-a", "cmd-c", "cmd-f", "cmd-g", "escape"]);

// Chords Herdr's own keymap takes everywhere (cmd-d splits the pane, cmd-/ opens help) come
// to the editor as actions instead, bound in a key context only editable code mode declares
// (editorView): a deeper context wins over a global binding, so elsewhere they keep their
// meaning. Fold and unfold have chords of their own, as cmd-alt-[ and ] switch spaces.
const CODE_CONTEXT = "MyazinCode";
// Editable Markdown, in code mode and live: a context on a box around the editor, so code
// mode's own context stays as it is inside it.
const MARKDOWN_CONTEXT = "MyazinMarkdown";
const ACTIONS = {
  next: "myazin_files_editor_add_next_occurrence",
  comment: "myazin_files_editor_toggle_comment",
  fold: "myazin_files_editor_fold",
  unfold: "myazin_files_editor_unfold",
};
// Markdown formatting (editor/format.js). Cmd-B, Cmd-Shift-9 and others are Herdr's own
// elsewhere; only editable Markdown declares this context.
const FORMAT_KEYS = {
  bold: "cmd-b",
  italic: "cmd-i",
  code: "cmd-e",
  strike: "cmd-shift-x",
  link: "cmd-k",
  bullet: "cmd-shift-8",
  numbered: "cmd-shift-7",
  task: "cmd-shift-9",
};
const formatAction = (name) => `myazin_files_markdown_${name}`;
let keysBound = false;
function bindEditorKeys(cx) {
  if (keysBound) return;
  keysBound = true;
  try {
    cx.bind_keys([
      { keystroke: "cmd-d", action: ACTIONS.next, context: CODE_CONTEXT },
      { keystroke: "cmd-/", action: ACTIONS.comment, context: CODE_CONTEXT },
      { keystroke: "ctrl-shift-[", action: ACTIONS.fold, context: CODE_CONTEXT },
      { keystroke: "ctrl-shift-]", action: ACTIONS.unfold, context: CODE_CONTEXT },
      ...Object.entries(FORMAT_KEYS).map(([name, keystroke]) => ({ keystroke, action: formatAction(name), context: MARKDOWN_CONTEXT })),
    ]);
  } catch (e) {
    console.warn(`myazin-files editor: keys not bound: ${e?.message ?? e}`);
  }
}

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
  initEditor() {
    this.edQuery = null;
    this.edReplace = null;
    this.edCharW = codeSize() * 0.6;
    this.edSize = { width: 0, height: 0 };
    this.edScrollTop = 0;
    this.edScrollX = 0;
    this.edFind = { open: false, replace: false, caseSensitive: false, regex: false, wholeWord: false, index: -1 };
    // Soft wrap in code mode, for this viewer's files.
    this.edWrap = false;
    this.edMap = null;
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

  // The preview becomes the editor in place: same text, same scroll.
  editFromReading(cx) {
    if (!this.ed || !this.edReadOnly) return;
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
    this.edMarks = null;
    this.ed = null;
    this.edSyntax = null;
    this.edReadOnly = false;
    this.edFind.open = false;
  },

  openEditor(file, raw, cx, readOnly = false) {
    bindEditorKeys(cx);
    const language = languageOf(file.path);
    this.edReadOnly = readOnly;
    const traits = languageTraits(language);
    this.edLanguage = language;
    this.edLive = null;
    this.edGoal = null;
    this.edMarks = null;
    this.ed = new EditorCore(raw, { tabSize: TAB_SIZE, ...traits });
    this.edSyntax = new Syntax(parserFor(language));
    this.edSyntax.edit([], this.ed.doc.input());
    this.edBase = raw;
    this.edConflict = null;
    this.edDraft = null;
    this.edDraftVersion = null;
    this.edSaveAgain = false;
    this.edSaving = null;
    this.edScrollTop = 0;
    this.edScrollX = 0;
    // A terminal link's line and column, or the line the viewer was marking.
    const line = this.jumpLine ?? this.markedLine;
    const column = (this.jumpLine ? this.jumpColumn : this.markedColumn) ?? 1;
    if (line) this.ed.setSelection(this.ed.doc.posOf(line - 1, column - 1));
    this.jumpColumn = null;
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
    if (!this.ed || this.ed.dirty || this.edSaving) return;
    // Markdown goes back to its preview, which is this editor with the edits turned off.
    if (this.edLanguage === "markdown" && this.markdownView() === "preview") {
      this.edReadOnly = true;
      this.edLive = null;
      this.edFind.open = false;
      this.setViewer(this.viewerId, { editing: false });
      this.dropDraft(this.file);
      cx.notify();
      return;
    }
    this.edMarks = null;
    this.ed = null;
    this.edSyntax = null;
    this.edConflict = null;
    this.edFind.open = false;
    this.setViewer(this.viewerId, { editing: false });
    this.dropDraft(this.file);
    this.readFile(cx);
    cx.notify();
  },

  // The tab is switching to another file: unsaved edits are kept as a draft.
  leaveEditor() {
    const ed = this.ed;
    if (!ed) return;
    if (ed.dirty) this.writeDraft(ed, this.file, this.edBase).catch((e) => console.warn(`myazin-files: draft not kept: ${e?.message ?? e}`));
    this.edMarks = null;
    this.ed = null;
    this.edSyntax = null;
    this.edConflict = null;
    this.edDraft = null;
    this.edReadOnly = false;
    this.edFind.open = false;
    this.setViewer(this.viewerId, { editing: false });
  },

  revert(cx) {
    if (!this.ed || this.edSaving) return;
    this.edMarks = null;
    this.ed.reset(this.edBase);
    this.edSyntax.edit(this.ed.takeChanges(), this.ed.doc.input());
    this.edConflict = null;
    this.dropDraft(this.file);
    this.parseLater(cx);
    cx.notify();
  },

  // ---- saving ----

  save(cx, { overwrite = false } = {}) {
    const ed = this.ed;
    const file = this.file;
    if (!ed || !file) return;
    // A save asked for while one is writing runs after it: two task ticks in the preview
    // in a row both reach the disk.
    if (this.edSaving) {
      this.edSaveAgain = true;
      return;
    }
    const text = ed.text();
    const id = ed.stateId();
    // A new keystroke must not merge into the undo step being saved.
    ed.sealed = true;
    const base = this.edBase;
    this.edSaving = ed;
    cx.spawn(async (cx) => {
      try {
        if (file.on) {
          // Another machine: a conditional write there, checked by hash (files/remote.js).
          // "Save mine over it" is conditional too, on the version the conflict showed.
          // A conflict seen by the viewer's reread has the text, not the hash: that text's hash
          // is what it showed. Only with neither is the current hash asked for.
          const conflict = this.edConflict;
          const expected = !overwrite ? sha256(base)
            : conflict?.hash ?? (typeof conflict?.disk === "string" ? sha256(conflict.disk) : await remoteHash(exec, file.on, file.path));
          await remoteWrite({ exec, writeFile, unlink, stageDir: REMOTE_STAGE() }, { on: file.on, path: file.path, text, expected });
        } else {
          let expected = base;
          if (overwrite) expected = await readTextFile(file.path);
          await writeTextFile(file.path, text, expected);
        }
        if (this.ed !== ed || this.closed) return;
        this.edBase = text;
        this.edConflict = null;
        if (ed.stateId() === id) ed.markSaved();
        else ed.savedId = id;
        if (ed.dirty) this.keepDraft(cx, true);
        else this.dropDraft(file);
        this.flash("Saved", cx);
        this.readHunks(cx, text);
        this.scheduleMarks(cx);
      } catch (e) {
        if (this.ed !== ed) return;
        // Rejected because the file isn't what was loaded: someone else changed it. A file on
        // another machine is read from there, never from a path of the same name here.
        const disk = await readTextFile(file.path, { on: file.on ?? null }).catch(() => null);
        if (this.ed !== ed || this.closed) return;
        if (e instanceof RemoteConflict) this.edConflict = { disk: disk ?? this.edBase, hash: e.hash };
        else if (disk !== null && disk !== this.edBase && !file.on) this.edConflict = { disk };
        else this.flash(`Couldn't save: ${e?.message ?? e}`, cx, true);
      } finally {
        if (this.edSaving !== ed || this.closed) return;
        this.edSaving = null;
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
    this.edMarks = null;
    this.edBase = disk;
    this.ed.reset(disk);
    this.edSyntax.edit(this.ed.takeChanges(), this.ed.doc.input());
    this.edConflict = null;
    this.dropDraft(this.file);
    this.parseLater(cx);
    cx.notify();
  },

  // ---- drafts ----

  async writeDraft(ed = this.ed, file = this.file, base = this.edBase) {
    if (!ed || !file || !ed.dirty) return;
    const path = file.path, on = file.on ?? null, version = ed.version;
    const name = `${DRAFTS()}/${draftName(draftKey(file))}`;
    const content = JSON.stringify({ path, ...(on ? { on } : {}), base, text: ed.text(), at: Date.now() });
    await drafts.run(name, async () => {
      await mkdir(DRAFTS(), { recursive: true });
      const previous = await readFile(name, "utf8").catch(() => null);
      if (previous && !sameDraft(JSON.parse(previous), file)) throw Error("Draft path mismatch.");
      // writeTextFile rejects text over 1 MiB. A UTF-16 code unit needs
      // at most three UTF-8 bytes. Larger drafts use a same-directory rename.
      if (Math.max(content.length, previous?.length ?? 0) <= 349525) {
        await writeTextFile(name, content, previous);
      } else {
        const temp = name + "." + Date.now() + "-" + Math.random().toString(36).slice(2) + ".part";
        try {
          await writeFile(temp, content);
          const result = await exec("mv", ["-f", temp, name], { timeout: 5000 });
          if (result.code !== 0) throw Error("Could not publish the draft.");
        } finally {
          await unlink(temp).catch(() => {});
        }
      }
    });
    if (this.ed === ed && ed.version === version && this.edBase === base) this.edDraftVersion = version;
  },

  keepDraft(cx, force = false) {
    const ed = this.ed;
    if (!ed || !ed.dirty || this.edDraft) return;
    if (!force && (ed.version === this.edDraftVersion || this.drafting === ed)) return;
    this.drafting = ed;
    const pending = this.writeDraft();
    cx.spawn(async (cx) => {
      try {
        await pending;
      } catch (e) {
        if (this.ed === ed && !this.closed) this.flash("Could not keep draft. Save the file.", cx, true);
        console.warn(`myazin-files: draft not kept: ${e?.message ?? e}`);
      } finally {
        if (this.drafting === ed) this.drafting = null;
      }
    });
  },

  // `file`: the file, or a local path.
  dropDraft(file) {
    const target = typeof file === "string" ? { path: file, on: null } : file;
    if (!target?.path) return;
    this.edDraftVersion = null;
    const name = `${DRAFTS()}/${draftName(draftKey(target))}`;
    return drafts.run(name, async () => {
      const current = await readFile(name, "utf8").catch(() => null);
      if (current && sameDraft(JSON.parse(current), target)) await unlink(name);
    }).catch(e => console.warn(`myazin-files: draft not removed: ${e?.message ?? e}`));
  },

  // A draft left for this file comes back as one undoable step. One made against a different
  // version of the file waits for a choice in the header.
  async offerDraft(file, raw, cx) {
    const ed = this.ed;
    const name = `${DRAFTS()}/${draftName(draftKey(file))}`;
    let draft = null;
    try {
      draft = JSON.parse(await drafts.run(name, () => readFile(name, "utf8")));
    } catch {
      return;
    }
    if (!draft || !sameDraft(draft, file) || typeof draft.text !== "string" || !ed || this.ed !== ed || this.file !== file) return;
    if (draft.text === raw) return this.dropDraft(file);
    if (draft.base === raw && !ed.dirty && this.edBase === raw) this.restoreDraft(draft, cx);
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
    this.scheduleMarks(cx);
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

  // ---- geometry ----

  gutterWidth() {
    // Live markdown has no line numbers: the bar for changes and a margin.
    if (this.liveOn()) return BAR + 12;
    const digits = String(this.ed?.doc.lineCount ?? 1).length;
    return BAR + Math.max(3, digits + 1) * this.edCharW + codeSize() * (1 + FOLD_COL);
  },

  // Editable code mode: where cmd-d, cmd-/ and the fold chords mean the editor's commands.
  codeMode() {
    return Boolean(this.ed) && !this.edReadOnly && !this.liveOn();
  },

  // How many screen columns a wrapped row holds.
  wrapCols() {
    return Math.max(8, Math.floor((this.textWidth() - PAD * 2) / this.edCharW));
  },

  // Rows from lines once soft wrap or folds are on (editor/display.js), else null: a row is
  // a line. Kept until the text, the width or the folds change.
  lineMap() {
    const ed = this.ed;
    if (!ed) return null;
    if (this.liveOn()) {
      // Live markdown lays out its own rows; code mode's folds don't carry over.
      ed.display = null;
      if (ed.folds.length) ed.folds = [];
      return null;
    }
    const cols = this.edWrap && this.edSize.width ? this.wrapCols() : 0;
    if (!cols && !ed.folds.length) {
      ed.display = null;
      return null;
    }
    const key = `${ed.version}:${cols}:${ed.folds.map((f) => `${f.from}-${f.to}`).join(",")}`;
    if (this.edMap?.key !== key || this.edMap.ed !== ed || this.edMap.doc !== ed.doc) {
      const map = new LineMap(ed.doc, { cols, tabSize: TAB_SIZE, hidden: hiddenRuns(ed.doc, ed.folds) });
      this.edMap = { key, ed, doc: ed.doc, map };
    }
    // Up and Down go by rows only when lines wrap; folds alone the core steps over itself.
    ed.display = cols ? this.edMap.map : null;
    return this.edMap.map;
  },

  // The block a header line folds, by Lezer's tree (indentation without a parser), kept
  // per text and tree.
  foldInfo(line) {
    const ed = this.ed;
    const syntax = this.edSyntax;
    const cache = this.edFoldCache;
    if (!cache || cache.ed !== ed || cache.version !== ed.version || cache.tree !== syntax?.tree) this.edFoldCache = { ed, version: ed.version, tree: syntax?.tree, lines: new Map() };
    const lines = this.edFoldCache.lines;
    if (!lines.has(line)) lines.set(line, foldRange(syntax, ed.doc, line, TAB_SIZE));
    return lines.get(line);
  },

  toggleFoldLine(line, cx) {
    const ed = this.ed;
    if (!ed || this.liveOn()) return;
    if (ed.unfold(line)) return this.afterFold(cx);
    const range = this.foldInfo(line);
    if (range && ed.fold(range.header, range.last)) this.afterFold(cx);
  },

  // Fold or unfold the innermost block around the main cursor.
  foldAtCursor(fold, cx) {
    const ed = this.ed;
    if (!ed || this.liveOn()) return;
    const here = ed.doc.lineAt(ed.head);
    if (!fold) {
      if (ed.unfold(here)) this.afterFold(cx);
      return;
    }
    for (let line = here, n = 0; line >= 0 && n < 2000; line--, n++) {
      if (ed.foldAt(line)) continue;
      const range = this.foldInfo(line);
      if (range && range.last >= here && (line < here || range.header === here)) {
        if (ed.fold(range.header, range.last)) this.afterFold(cx);
        return;
      }
    }
  },

  afterFold(cx) {
    this.lineMap();
    this.revealCursor();
    cx.notify();
  },

  // Alt-Z: soft wrap on or off, the text at the top of the screen staying there.
  toggleWrap(cx) {
    const ed = this.ed;
    if (!ed || this.liveOn()) return;
    const row = rowHeight();
    const before = this.lineMap();
    const topRow = Math.floor(this.edScrollTop / row);
    const offset = this.edScrollTop - topRow * row;
    let top;
    if (before) {
      const at = before.lineAt(topRow);
      top = ed.doc.lineStart(at.line) + before.row(at.line, at.sub).from;
    } else top = ed.doc.lineStart(Math.min(ed.doc.lineCount - 1, topRow));
    this.edWrap = !this.edWrap;
    this.edScrollX = 0;
    const after = this.lineMap();
    const rowNow = after ? after.rowOfPos(top) : ed.doc.lineAt(top);
    this.scrollTo(rowNow * row + offset, 0);
    cx.notify();
  },

  textWidth() {
    return Math.max(0, this.edSize.width - this.gutterWidth() - SCROLLBAR);
  },

  // The text position under a point in the editor's box.
  posAt(point) {
    if (this.liveOn()) return this.livePosAt(point);
    const ed = this.ed;
    const row = rowHeight();
    const map = this.lineMap();
    if (map) {
      if (point.y + this.edScrollTop < 0) return 0;
      const r = Math.floor((point.y + this.edScrollTop) / row);
      if (r >= map.total) return ed.doc.length;
      const at = map.lineAt(r);
      const x = (point.x - this.gutterWidth() - PAD + this.edScrollX) / this.edCharW;
      return ed.doc.lineStart(at.line) + map.colAt(at.line, at.sub, x);
    }
    const line = Math.max(0, Math.min(ed.doc.lineCount - 1, Math.floor((point.y + this.edScrollTop) / row)));
    if (point.y + this.edScrollTop < 0) return 0;
    if (Math.floor((point.y + this.edScrollTop) / row) >= ed.doc.lineCount) return ed.doc.length;
    const x = point.x - this.gutterWidth() - PAD + this.edScrollX;
    const col = colAtVisual(ed.doc.line(line), x / this.edCharW, TAB_SIZE);
    return ed.doc.lineStart(line) + col;
  },

  maxScrollTop() {
    const map = this.liveOn() ? null : this.lineMap();
    const content = this.liveOn() ? LIVE_TOP + this.liveLayout().height : (map ? map.total : this.ed?.doc.lineCount ?? 0) * rowHeight();
    // The last line can scroll up to the middle, so it never has to be read at the bottom edge.
    return Math.max(0, content - this.edSize.height / 2);
  },

  widestLine() {
    return this.ed.doc.widestLine();
  },

  maxScrollX() {
    if (this.liveOn() || this.edWrap) return 0;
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
    ed.revealFolds();
    const row = rowHeight();
    const { line, col } = ed.doc.lineCol(ed.head);
    const map = this.lineMap();
    const y = (map ? map.rowOfPos(ed.head) : line) * row;
    let top = this.edScrollTop;
    if (center) top = y - this.edSize.height / 2;
    else if (y < top) top = y;
    else if (y + row > top + this.edSize.height) top = y + row - this.edSize.height;
    if (this.edWrap) return this.scrollTo(top, 0);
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
    // Up and Down by wrapped rows need the current rows.
    this.lineMap();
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
        // A cursor more on the line above or below, the way VS Code adds one.
        case "cmd-alt-up":
        case "cmd-alt-down":
          if (this.liveOn() || shift) handled = false;
          else ed.addCursorVertical(key === "cmd-alt-up" ? -1 : 1);
          break;
        case "alt-z":
          if (this.liveOn()) handled = false;
          else {
            this.toggleWrap(cx);
            reveal = false;
          }
          break;
        case "escape":
          if (this.edFind.open) this.closeFind(cx);
          else if (ed.multi) ed.singleSelection();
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

  // The actions editable code mode binds (bindEditorKeys). A find field inside the editor
  // shares its key context; there they do nothing.
  editorAction(name, cx) {
    const ed = this.ed;
    if (!ed || !this.codeMode() || !this.edFocus.is_focused()) return;
    cx.stop_propagation();
    if (name === "next") {
      if (ed.addNextOccurrence({ caseSensitive: this.edFind.caseSensitive })) this.afterEdit(cx);
      return;
    }
    if (name === "comment") {
      const path = this.file?.path ?? "";
      ed.toggleComment((line) => commentStyle(this.edSyntax, ed.doc, line, this.edLanguage, path));
      return this.afterEdit(cx);
    }
    if (name === "fold") return this.foldAtCursor(true, cx);
    if (name === "unfold") return this.foldAtCursor(false, cx);
  },

  // Editable Markdown, code mode or live: where the formatting keys work.
  markdownEditing() {
    return Boolean(this.ed) && !this.edReadOnly && this.edLanguage === "markdown";
  },

  // A formatting key (FORMAT_KEYS): one undoable step over every selection. Not from the
  // find fields, which share the editor's box.
  markdownFormat(name, cx) {
    const ed = this.ed;
    if (!this.markdownEditing() || !this.edFocus.is_focused()) return;
    cx.stop_propagation();
    if (applyFormat(ed, name)) this.afterEdit(cx);
  },

  // After any command: colours follow the text, and the view follows the cursor.
  afterEdit(cx, reveal = true) {
    const ed = this.ed;
    if (!ed) return;
    // A cursor that went into a folded block opens it.
    ed.revealFolds();
    const changes = ed.takeChanges();
    if (changes.length) {
      this.edSyntax.edit(changes, ed.doc.input());
      if (!ed.dirty && !this.edDraft) this.dropDraft(this.file);
      this.scheduleMarks(cx);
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
    // A task ticks and saves, on this machine or another (files/remote.js).
    const task = this.liveOn() && event.click_count === 1 && !event.modifiers?.shift ? this.liveTaskAt(point) : null;
    if (task) return this.toggleTask(task, cx);
    const fold = this.liveOn() && event.click_count === 1 && !event.modifiers?.shift ? this.liveFoldAt(point) : -1;
    if (fold >= 0) return this.toggleFold(fold, cx);
    // A link opens on a click in the preview, on Cmd-click while editing.
    if (this.liveOn() && event.click_count === 1 && !event.modifiers?.shift && (this.edReadOnly || event.modifiers?.platform)) {
      const url = this.edSyntax?.linkAt(ed.doc, pos);
      if (url) return this.liveFollow(url, cx) || this.followLink(url, cx);
    }
    const m = event.modifiers ?? {};
    if (!this.liveOn() && event.click_count === 1) {
      // The fold column: a chevron folds or unfolds its block.
      const gutter = this.gutterWidth();
      const line = this.lineAtPoint(point);
      if (point.x < gutter && point.x >= gutter - codeSize() * (FOLD_COL + FOLD_PAD) && line !== null) {
        if (ed.foldAt(line) || this.foldInfo(line)) this.toggleFoldLine(line, cx);
        return;
      }
      // The … after a folded header unfolds it.
      if (line !== null && ed.foldAt(line) && pos === ed.doc.lineEnd(line) && !m.alt && !m.shift && this.pastLineEnd(point, line)) {
        ed.unfold(line);
        ed.setSelection(pos);
        return this.afterFold(cx);
      }
      // Alt-Shift-drag selects a column; Alt-click adds or removes a cursor.
      if (m.alt && m.shift && !this.edReadOnly) {
        const v = this.columnAt(point);
        this.edDrag = { mode: "column", line: ed.doc.lineAt(pos), v };
        ed.setColumnSelection(this.edDrag.line, v, this.edDrag.line, v, (l) => ed.isHidden(l));
        return cx.notify();
      }
      if (m.alt && !this.edReadOnly) {
        ed.toggleCursor(pos);
        this.edDrag = null;
        return cx.notify();
      }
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
    if (drag.mode === "column") ed.setColumnSelection(drag.line, drag.v, ed.doc.lineAt(pos), this.columnAt(point), (l) => ed.isHidden(l));
    else if (drag.mode === "char") ed.setSelection(ed.anchor, pos);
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

  // The line on the screen row under a point, or null past the text.
  lineAtPoint(point) {
    const ed = this.ed;
    const r = Math.floor((point.y + this.edScrollTop) / rowHeight());
    if (r < 0) return null;
    const map = this.lineMap();
    if (map) return r < map.total ? map.lineAt(r).line : null;
    return r < ed.doc.lineCount ? r : null;
  },

  // Whether a point is right of a line's text (on its last row).
  pastLineEnd(point, line) {
    const ed = this.ed;
    const map = this.lineMap();
    const text = ed.doc.line(line);
    const x = (point.x - this.gutterWidth() - PAD + this.edScrollX) / this.edCharW;
    if (!map) return x > visualCol(text, text.length, TAB_SIZE);
    const end = map.xOf(line, text.length);
    return x > end.x;
  },

  // The screen column under a point, for a column selection: past a line's end too. With
  // wrap, the column within the line of the position under it.
  columnAt(point) {
    const ed = this.ed;
    if (this.edWrap) {
      const pos = this.posAt(point);
      const { line, col } = ed.doc.lineCol(pos);
      return visualCol(ed.doc.line(line), col, TAB_SIZE);
    }
    return Math.max(0, Math.round((point.x - this.gutterWidth() - PAD + this.edScrollX) / this.edCharW));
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
        .when(this.edFind[option], (el) => el.bg(activeFill(t)))
        .hover((el) => el.bg(this.edFind[option] ? activeFill(t) : t.hover))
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

  editingActions() {
    const ed = this.ed;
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
    // The rendered page, table or picture beside the text, following unsaved edits
    // (views/viewer.js sideOn, views/previews.js).
    if (this.sideCapable()) {
      const side = this.sideOn();
      out.push(TextButton({ id: "ed-side", label: "Side preview", active: side, onClick: (cx) => {
        this.setViewer(this.viewerId, { side: !side });
        cx.notify();
      } }));
    }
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
            this.dropDraft(this.file);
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
    // Code mode draws screen rows: a line, or with soft wrap and folds a part of one
    // (editor/display.js).
    const map = live ? null : this.lineMap();
    const wrap = Boolean(map?.cols);
    const rowCount = map ? map.total : lineCount;
    const firstRow = live ? 0 : Math.max(0, Math.min(rowCount - 1, Math.floor(this.edScrollTop / row)));
    const lastRow = live ? -1 : Math.min(rowCount - 1, firstRow + Math.ceil((this.edSize.height || 800) / row));
    const startAt = map ? map.lineAt(firstRow) : { line: firstRow, sub: 0 };
    const first = startAt.line;
    const last = live ? -1 : map ? map.lineAt(lastRow).line : lastRow;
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
      link: fieldBorder(t, true),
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
    // The screen rows in order: { line, sub }, folded lines skipped.
    const order = [];
    if (!live) {
      let at = startAt;
      for (let r = firstRow; r <= lastRow && at.line < lineCount; r++) {
        order.push(at);
        if (map && at.sub + 1 < map.rowsOf(at.line)) at = { line: at.line, sub: at.sub + 1 };
        else {
          let next = at.line + 1;
          while (map && next < lineCount && map.isHidden(next)) next++;
          at = { line: next, sub: 0 };
        }
      }
    }
    // Colours by runs of lines in sight: lines folded away between them aren't coloured.
    // With wrap, a long line is coloured across the screen columns its rows in sight span.
    const runsAt = new Map();
    if (!live && order.length) {
      let window = { from: vFirst, to: vLast, tab: TAB_SIZE };
      if (wrap) {
        let lo = Infinity;
        let hi = 0;
        for (const at of order) {
          const seg = map.row(at.line, at.sub);
          lo = Math.min(lo, seg.vFrom);
          hi = Math.max(hi, seg.vTo);
        }
        window = { from: lo, to: hi, tab: TAB_SIZE };
      }
      const spans = [];
      for (const at of order) {
        const span = spans[spans.length - 1];
        if (span && at.line <= span[1] + 1) span[1] = at.line;
        else spans.push([at.line, at.line]);
      }
      for (const [a, b] of spans) {
        const runs = runsFor(a, b, window);
        for (let i = a; i <= b; i++) runsAt.set(i, runs[i - a]);
      }
    }
    // Every selection in text order; the lines with a cursor get the current line's tint.
    const ranges = ed.multi ? ed.sortedRanges() : [{ from: ed.from, to: ed.to, anchor: ed.anchor, head: ed.head, primary: true }];
    const cursorLines = new Set();
    if (ranges.length <= LINE_MARKS) for (const r of ranges) if (r.from === r.to) cursorLines.add(ed.doc.lineAt(r.head));
    const headLine = ed.doc.lineAt(ed.head);
    const selection = t.selection ?? t.selected;
    // Where a range of a row sits, as a box in the row's text area. `screen` turns a line
    // column into a screen column (lineScreen); `origin` places screen column 0.
    const box = (screen, origin, fromCol, toCol, color, id, extra = 0) => {
      const x0 = screen(fromCol) * charW;
      const x1 = screen(toCol) * charW + extra;
      return div()
        .id(id)
        .absolute()
        .top(0)
        .h_full()
        .left(PAD + x0 + origin)
        .w(Math.max(1, x1 - x0))
        .bg(color);
    };
    const unit = Math.max(1, ed.indentUnit === "\t" ? TAB_SIZE : ed.indentUnit.length);
    const indents = new Map();
    const indentOf = (line) => {
      if (!indents.has(line)) indents.set(line, lineIndents(ed.doc, line, line, TAB_SIZE)[0]);
      return indents.get(line);
    };
    // Each line's screen columns and tab-expanded text, once a frame: a wrapped line shows
    // as many rows, and each walking a long line again was slow.
    const shapes = new Map();
    const shapeOf = (line, text) => {
      let shape = shapes.get(line);
      if (!shape) {
        let shown = null;
        shape = { screen: lineScreen(text), get shown() { return (shown ??= expandTabs(text, TAB_SIZE)); } };
        shapes.set(line, shape);
      }
      return shape;
    };
    const rows = [];
    let rowsTop = firstRow * row - this.edScrollTop;
    if (live) {
      // Live markdown wraps and hides markup, so its rows come from views/live.js.
      const out = this.liveRows({ t, ed, row, runsFor, colors, focused, matches, bracket, hunks, charW, gutter, selection, size });
      for (const r of out.rows) rows.push(r);
      rowsTop = out.top;
    }
    for (const { line: i, sub } of order) {
      const text = ed.doc.line(i);
      const start = ed.doc.lineStart(i);
      const end = start + text.length;
      const seg = map ? map.row(i, sub) : { from: 0, to: text.length, vFrom: 0, vTo: Infinity, x: 0, last: true };
      // Screen column 0 of the line, from the text area's left (before PAD).
      const origin = (seg.x - seg.vFrom) * charW - this.edScrollX;
      const rowFrom = start + seg.from;
      const rowTo = start + seg.to;
      const vA = wrap ? seg.vFrom : vFirst;
      const vB = wrap ? seg.vTo : vLast;
      const layers = [];
      const shape = shapeOf(i, text);
      const screen = shape.screen;
      // A box wholly left or right of the screen isn't drawn: a long line can hold thousands
      // of matches. A screen column is never less than its line column.
      const offscreen = (a, b) => a > vB || screen(b) < vA;
      const key = `${i}-${sub}`;
      // Indent guides: a hairline at each indent step left of where the text starts.
      const indent = indentOf(i);
      const guideEnd = sub > 0 ? Math.min(indent, seg.x) : indent;
      for (let k = 0; k * unit < guideEnd; k++) {
        const x = PAD + k * unit * charW - (wrap ? 0 : this.edScrollX);
        if (x < 0 || x > textW) continue;
        layers.push(div().id(`ed-guide-${key}-${k}`).absolute().top(0).h_full().left(x).w(1).bg(t.border));
      }
      // The selections, past the row's end by a space when they run on to the next line.
      for (let k = lowerBoundTo(ranges, rowFrom); k < ranges.length && ranges[k].from <= rowTo; k++) {
        const r = ranges[k];
        if (r.from === r.to || (r.to === rowFrom && r.from < rowFrom && sub === 0)) continue;
        const a = Math.max(r.from, rowFrom) - start;
        const b = Math.min(r.to, rowTo) - start;
        if (b < a || (b === a && !(seg.last && r.to > end))) continue;
        if (!offscreen(a, b)) layers.push(box(screen, origin, a, b, selection, `ed-sel-${key}-${k}`, seg.last && r.to > end ? charW * 0.6 : 0));
      }
      for (let k = matches.length ? lowerBound(matches, rowFrom) : 0; k < matches.length && matches[k].from <= rowTo; k++) {
        const m = matches[k];
        if (m.to < rowFrom) continue;
        const a = Math.max(m.from, rowFrom) - start;
        const b = Math.min(m.to, rowTo) - start;
        const isCurrent = m.from === ed.from && m.to === ed.to;
        if (!offscreen(a, b)) layers.push(box(screen, origin, a, b, isCurrent ? `${t.ansi3?.slice(0, 7)}66` : `${t.ansi3?.slice(0, 7)}33`, `ed-match-${key}-${k}`));
      }
      const inRow = (at) => at >= rowFrom && at < rowTo;
      if (bracket && bracket.to !== null)
        for (const at of [bracket.from, bracket.to])
          if (inRow(at) && at < end) layers.push(box(screen, origin, at - start, at - start + 1, t.hover ?? selection, `ed-bracket-${key}-${at}`));
      if (bracket && bracket.to === null && inRow(bracket.from) && bracket.from < end)
        layers.push(box(screen, origin, bracket.from - start, bracket.from - start + 1, `${t.ansi1?.slice(0, 7)}44`, `ed-bracket-${key}-bad`));
      const segments = visibleSegments(text, runsAt.get(i), vA, vB, shape);
      // The cursors on this row: a position at a wrap goes to the row it starts.
      const carets = [];
      for (let k = lowerBoundTo(ranges, rowFrom); k < ranges.length && ranges[k].from <= rowTo; k++) {
        const h = ranges[k].head;
        if (h >= rowFrom && (h < rowTo || (seg.last && h === rowTo))) carets.push({ at: h - start, primary: ranges[k].primary });
      }
      const folded = sub === 0 && ed.foldAt(i);
      // The fold column: a chevron where a block starts, pointing right while it's folded.
      const foldable = sub === 0 && (folded || this.foldInfo(i));
      if (folded && seg.last) {
        // … after the header's text stands for the hidden lines; a click opens them.
        const x = PAD + screen(text.length) * charW + origin + charW * 0.5;
        layers.push(
          div()
            .id(`ed-folded-${i}`)
            .cursor_pointer()
            .absolute()
            .top(row * 0.15)
            .h(row * 0.7)
            .left(x)
            .px(4)
            .flex()
            .items_center()
            .rounded(RADIUS.small)
            .bg(t.hover ?? selection)
            .text_color(t.dim)
            .child("…"),
        );
      }
      const mark = hunks(i);
      const lineTint = cursorLines.has(i) && (ranges.length > LINE_MARKS ? i === headLine : true);
      rows.push(
        h_flex()
          .id(`ed-row-${key}`)
          .h(row)
          .w_full()
          .flex_none()
          .when(lineTint, (el) => el.bg(t.hover ?? t.surface))
          .child(
            div()
              .w(BAR)
              .h_full()
              .flex_none()
              .when(Boolean(mark), (el) => el.bg(mark)),
          )
          .child(
            div()
              .w(gutter - BAR - size * (FOLD_COL + FOLD_PAD))
              .flex_none()
              .text_right()
              .text_color(i === headLine ? t.foreground : t.dim)
              .child(sub === 0 ? String(i + 1) : ""),
          )
          .child(
            div()
              .id(`ed-fold-${key}`)
              .w(size * (FOLD_COL + FOLD_PAD))
              .pl(size * FOLD_PAD)
              .h_full()
              .flex_none()
              .flex()
              .items_center()
              .justify_center()
              .text_color(folded ? t.foreground : t.dim)
              .when(!foldable, (el) => el.cursor_default())
              .when(Boolean(foldable), (el) => el.cursor_pointer().child(Icon(folded ? "chevron-right" : "chevron-down", 12))),
          )
          .child(
            div()
              .id(`ed-text-${key}`)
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
                  .left(PAD + vA * charW + origin)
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
              .children(
                carets.map((c, k) =>
                  div()
                    .id(`ed-caret-${key}-${k}`)
                    .absolute()
                    .top(row * 0.12)
                    .h(row * 0.76)
                    .w(2)
                    .left(PAD + screen(c.at) * charW + origin - 1)
                    .bg(focused ? t.foreground : t.dim),
                ),
              ),
          ),
      );
    }
    const { thumb, top: thumbTop } = this.thumbGeometry();
    const notice = this.editorNotice();
    const view = v_flex()
      .id("ed-root")
      .flex_1()
      .min_h(0)
      .min_w(0)
      .track_focus(this.edFocus)
      // Editable code mode has a context of its own: cmd-d, cmd-/ and the fold chords are
      // bound only there (bindEditorKeys).
      .key_context(this.codeMode() ? CODE_CONTEXT : "MyazinEditor")
      .on_action(ACTIONS.next, (_e, cx) => this.editorAction("next", cx))
      .on_action(ACTIONS.comment, (_e, cx) => this.editorAction("comment", cx))
      .on_action(ACTIONS.fold, (_e, cx) => this.editorAction("fold", cx))
      .on_action(ACTIONS.unfold, (_e, cx) => this.editorAction("unfold", cx))
      .when(this.markdownEditing(), (el) =>
        Object.keys(FORMAT_KEYS).reduce((box, name) => box.on_action(formatAction(name), (_e, cx) => this.markdownFormat(name, cx)), el))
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
      )
      .when(!this.edReadOnly, (el) => el.child(this.statusBar()));
    if (!this.markdownEditing()) return view;
    return v_flex().id("ed-markdown").flex_1().min_h(0).min_w(0).key_context(MARKDOWN_CONTEXT).child(view);
  },

  // ---- status bar ----

  // What the status bar says, worked out again only when the text or a selection moved.
  editorStatus() {
    const ed = this.ed;
    let sum = 0;
    for (const r of ed.others) sum += r.anchor * 3 + r.head;
    const key = `${ed.version}:${ed.anchor}:${ed.head}:${ed.others.length}:${sum}:${ed.folds.length}`;
    if (this.edStatus?.key === key && this.edStatus.ed === ed) return this.edStatus;
    const { line, col } = ed.doc.lineCol(ed.head);
    const column = visualCol(ed.doc.line(line), col, TAB_SIZE) + 1;
    let chars = 0;
    let lines = 0;
    const ranges = ed.multi ? ed.sortedRanges() : [{ from: ed.from, to: ed.to }];
    for (const r of ranges) {
      if (r.to === r.from) continue;
      chars += countChars(ed.doc.slice(r.from, r.to));
      lines += ed.doc.lineAt(r.to) - ed.doc.lineAt(r.from) + 1;
    }
    const parts = [`Ln ${line + 1}, Col ${column}`];
    if (ranges.length > 1) parts.push(`${ranges.length} selections${chars ? ` (${chars} selected)` : ""}`);
    else if (chars) parts.push(lines > 1 ? `${lines} lines, ${chars} selected` : `${chars} selected`);
    if (ed.folds.length) parts.push(ed.folds.length === 1 ? "1 folded" : `${ed.folds.length} folded`);
    if (this.edSizeCache?.version !== ed.version || this.edSizeCache.ed !== ed) this.edSizeCache = { ed, version: ed.version, bytes: docBytes(ed.doc) };
    const bom = ed.doc.line(0).charCodeAt(0) === 0xfeff;
    this.edStatus = {
      key,
      ed,
      where: parts.join("   "),
      size: formatBytes(this.edSizeCache.bytes),
      encoding: bom ? "UTF-8 with BOM" : "UTF-8",
      indent: ed.indentUnit === "\t" ? `Tab Size: ${TAB_SIZE}` : `Spaces: ${ed.indentUnit.length}`,
      eol: docEol(ed.doc),
    };
    return this.edStatus;
  },

  // A line under the text: where the cursor is and what's selected, and the file's size,
  // encoding, indentation and line ends. Wrap turns soft wrap on and off (Alt-Z).
  statusBar() {
    const t = theme();
    const s = this.editorStatus();
    const item = (id, text, tip = null) =>
      div()
        .id(id)
        .flex_none()
        .whitespace_nowrap()
        .when(Boolean(tip), (el) => el.tooltip(tip))
        .child(text);
    return h_flex()
      .id("ed-status")
      .flex_none()
      .h(STATUS)
      .px(10)
      .gap(14)
      .items_center()
      .overflow_hidden()
      .border_t(1)
      .border_color(t.border)
      .bg(t.chrome ?? t.background)
      .text_size(TEXT.caption)
      .text_color(t.dim)
      .child(item("ed-status-where", s.where))
      .child(div().flex_1().min_w(0))
      .when(!this.liveOn(), (el) =>
        el.child(
          div()
            .id("ed-status-wrap")
            .flex_none()
            .px(5)
            .h(18)
            .flex()
            .items_center()
            .rounded(RADIUS.small)
            .cursor_pointer()
            .text_color(this.edWrap ? t.foreground : t.dim)
            .when(this.edWrap, (el) => el.bg(activeFill(t)))
            .hover((el) => el.bg(this.edWrap ? activeFill(t) : t.hover))
            .tooltip("Soft wrap (Alt-Z)")
            .on_click((_e, cx) => this.toggleWrap(cx))
            .child("Wrap"),
        ),
      )
      .child(item("ed-status-indent", s.indent, "Indentation"))
      .child(item("ed-status-size", s.size, "Size on disk once saved"))
      .child(item("ed-status-encoding", s.encoding, "Encoding"))
      .child(item("ed-status-eol", s.eol, "Line endings"));
  },

  scheduleMarks(cx) {
    const ed = this.ed, file = this.file;
    if (!ed?.dirty || !this.gutterOn || file?.on) { this.edMarks = null; return; }
    const state = this.edMarks ??= { hunks: this.hunks ?? [], delay: 160 };
    if (state.pending) return;
    state.pending = true;
    const active = () => this.edMarks === state && this.ed === ed && this.file === file && !this.closed;
    cx.timer.after(state.delay, (cx) => {
      if (!active()) return;
      cx.spawn(async (cx) => {
        const version = ed.version, check = this.gutterCheck;
        const current = () => active() && ed.version === version && check === this.gutterCheck;
        try {
          if (!state.checked || state.check !== check) {
            const cwd = file.path.slice(0, file.path.lastIndexOf("/")) || "/";
            const git = args => exec("git", ["--no-optional-locks", ...args], { cwd, timeout: 10000 });
            state.head = await headLines(file, git, state.head);
            state.checked = true;
            state.check = check;
          }
          if (!current()) return;
          const began = Date.now();
          const hunks = state.head ? await compareLines(state.head.lines, ed.doc.lines, async () => {
            await cx.sleep(0);
            if (!current()) throw Error("Superseded");
          }) : this.hunks?.[0]?.count === Infinity ? this.hunks : [];
          if (!current()) return;
          state.delay = Math.min(1200, Math.max(160, (Date.now() - began) * 6));
          state.hunks = hunks;
          cx.notify();
        } catch {
          // A stale task exits here. A missing Git command must not interrupt typing.
        } finally {
          state.pending = false;
          if (active() && !current()) this.scheduleMarks(cx);
        }
      });
    });
  },

  lineMarks() {
    const hunks = (this.ed?.dirty ? this.edMarks?.hunks : this.hunks) ?? [];
    const count = this.ed?.doc.lineCount ?? 0;
    return (index) => {
      const kind = markAt(hunks, index, count);
      return kind === "added" ? GUTTER_COLORS.added : kind === "changed" ? GUTTER_COLORS.modified
        : kind === "removed" ? GUTTER_COLORS.deleted : null;
    };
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

// `shape` ({ screen, shown }, a frame's per line) saves the walk and the expansion for each
// of a wrapped line's rows.
function visibleSegments(text, runs, vFirst, vLast, shape = null) {
  const shown = shape ? shape.shown : expandTabs(text, TAB_SIZE);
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
    if (shape) return shape.screen(c);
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

// The first range in text order whose end is at or past `pos`.
function lowerBoundTo(ranges, pos) {
  let lo = 0;
  let hi = ranges.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ranges[mid].to < pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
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
