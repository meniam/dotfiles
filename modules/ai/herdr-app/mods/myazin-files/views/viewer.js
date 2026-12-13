// A file in the centre pane, read-only, following the file as it changes on disk. Editing
// belongs in the code editor it can open.
import { checkGutter } from "../files/gutter.js";
import { diffTabs } from "../changes/tabs.js";
import { div, image } from "gpui-kit";
import { h_flex, v_flex, Editor, EditorState, Scrollbar, v_virtual_list } from "gpui-base";
import { appHome, exec, focused, home, layout, panes, readTextFile, settings, setShared, shared, theme, window } from "herdr";
import {
  baseName,
  buildRows,
  fileLinesOf,
  hunkKey,
  isMarkdown,
  LIVE_MAX_CHARS,
  headingAnchor,
  headingLine,
  REFERENCE,
  languageOf,
  markdownBlocks,
  markdownImages,
  parentOf,
  parseHunks,
  resolvePath,
  viewable,
} from "../files/model.js";
import { WHOLE_FILE_LINES, fenceLanguage, languageOf as lexerLanguage, syntaxColors, tokenizeLine } from "../syntax.js";
import { JUMP, viewerEntries } from "../actions/open.js";
import { BUSY, pickCopyImage, pickRm } from "../files/shell.js";
import { appIcons, editorId, foundEditors, foundMicro } from "../actions/outside.js";
import { fileIcon, isLight } from "../files/file-icons.js";
import { DRAWN, isPdf, isRaster, kindOf } from "../files/kinds.js";
import { EmptyState, GUTTER_COLORS, TEXT, FileIcon, IconButton, Loading, Markdown, Message, MenuButton, PaneBar, RAM, TextButton, activeFill, codeFont, codeSize } from "./ui.js";

const CHAR_WIDTH = 0.62; // Of the code font's size, to size the sideways scroll.
const LINE_COLUMNS = 6; // The number column and a margin, in the same units.
// A jump older than this is from before the viewer opened (a restart), not for it.
const JUMP_FRESH_MS = 5000;
const rowHeight = () => Math.round(codeSize() * 1.6);
const REMOVED_ROW = 8;
const COLOR_CHARS = 4000;
// How often the preview beside the editor takes the text again while typing.
const SIDE_MS = 150;
const COLOR_TICK_MS = 16;

// Copies go in a hidden folder: saving any other file in a mod's folder makes Herdr reload
// the mod, which threw the tree away on every picture opened. The copy itself, and how it's
// named, is in files/shell.js.
const CACHE = "mods/myazin-files/.cache";
const extension = (path) => path.split(".").pop().toLowerCase();
const absolute = (copy) => (copy ? `${appHome()}/${copy}` : "");
const COPIED_MS = 1500;
const zoom = () => settings().zoom || 1;
const chord = (event) => {
  const m = event.modifiers ?? {};
  return `${m.control ? "ctrl-" : ""}${m.alt ? "alt-" : ""}${m.platform ? "cmd-" : ""}${event.key}`;
};
const WORD = /[\p{L}\p{N}_]/u;

function selectedColumns(line, from, to) {
  if (!line.includes("\t")) return line.slice(from, to);
  let result = "", col = 0;
  for (const char of line) {
    const width = char === "\t" ? 4 - (col % 4) : char.length;
    const overlap = Math.min(to, col + width) - Math.max(from, col);
    if (overlap > 0) result += overlap === width ? char : " ".repeat(overlap);
    col += width;
    if (col >= to) break;
  }
  return result;
}

async function readGutter(file, previous) {
  const git = (args) => exec("git", ["--no-optional-locks", "--literal-pathspecs", ...args],
    { cwd: file.root, on: file.on }).catch(() => null);
  const status = await git(["status", "--porcelain=v1", "--", file.path]);
  if (!status) return null;
  if (status.code !== 0 || !status.stdout.trim()) return { hunks: [] };
  if (status.stdout.startsWith("??"))
    return { hunks: [{ line: 0, count: Infinity, kind: "added", oldStart: 0, old: [] }] };
  const diff = await git(["diff", "--no-color", "--no-ext-diff", "--no-textconv", "-U0", "HEAD", "--", file.path]);
  if (diff?.code !== 0) return null;
  if (previous?.diff === diff.stdout) return previous;
  return { hunks: parseHunks(diff.stdout), diff: diff.stdout };
}

export const viewerMethods = {
  kind() {
    const path = this.file?.path;
    if (this.kindFor !== path) {
      this.kindFor = path;
      this.kindIs = path ? kindOf(path) : "text";
    }
    return this.kindIs;
  },

  // "preview" (the table, the picture, the page) or "source", per tab.
  display() {
    return this.viewerEntry()?.display === "source" ? "source" : "preview";
  },

  showsDrawn() {
    return DRAWN.has(this.kind()) && this.display() === "preview";
  },

  // Markdown, CSV, SVG and HTML can show their unsaved text drawn beside the editor.
  sideCapable() {
    return this.edLanguage === "markdown" || DRAWN.has(this.kind());
  },

  // What this tab shows: the registry, then what it was opened with, after a restart.
  // A doc's entry is its tab in the host (views/workbench.js docEntry).
  viewerEntry() {
    if (this.embedded) return this.docEntry();
    return viewerEntries()[this.viewerId] ?? null;
  },

  // Runs as the tab opens, which is when the focused tab is its own.
  claimTab() {
    if (this.embedded) return;
    const entry = this.viewerEntry();
    const where = this.tabSpaces();
    const holds = (other) => Boolean(other.tab) && !this.wrongTab(other, where);
    // A tab recorded from another space isn't this one, so it keeps looking for its own.
    if (entry && holds(entry)) return;
    const space = entry?.space ?? this.viewerSpace;
    const tab = focused()?.tab;
    if (!tab || !panes().some((p) => p.tab === tab && p.mod === "myazin-files")) return;
    // Since Git joined this mod, the diff tab is one of its tabs too, and isn't a viewer's.
    if (diffTabs().has(tab)) return;
    // Focus can sit in another space while this tab opens; that space's tab isn't this one.
    if ((where.get(tab) ?? space) !== space) return;
    const rest = Object.entries(viewerEntries()).filter(([id]) => id !== this.viewerId).map(([, other]) => other);
    // A tab reopened behind another one must not take that one's place.
    if (rest.some((other) => holds(other) && other.tab === tab)) return;
    if (entry?.others?.includes(tab)) return;
    // Nor may it take the tab of a viewer here asked for after it, which hasn't claimed one yet.
    const unclaimed = (other) => (other.tab ? !holds(other) : this.viewerIsLive(other));
    const newer = (other) => other.space === space && (other.at ?? 0) > (entry?.at ?? 0) && unclaimed(other);
    if (rest.some((other) => newer(other) && other.others && !other.others.includes(tab))) return;
    // A click skips a viewer while its tab is wrong, so the space may have a new shared tab
    // by now; then this one becomes a tab you keep, leaving one shared tab per space.
    const sharedHere = rest.some(
      (other) => other.space === space && other.preview && this.viewerIsLive(other) && !this.wrongTab(other, where),
    );
    this.setViewer(this.viewerId, {
      tab,
      space,
      file: entry?.file ?? this.viewerFile,
      preview: (entry?.preview ?? false) && !sharedHere,
    });
  },

  syncViewer(cx) {
    if (this.docQueue?.length && !this.docDrainQueued) {
      this.docDrainQueued = true;
      cx.timer.after(0, (cx) => this.drainDoc(cx));
    }
    if (!this.embedded) this.retryCleanup(cx);
    this.claimTab();
    const file = this.viewerEntry()?.file ?? this.viewerFile;
    if (!file) return;
    if (file.path !== this.file?.path || file.root !== this.file?.root || file.on !== this.file?.on) {
      this.leaveEditor?.();
      this.editable = undefined;
      this.edStarting = null;
      this.editorError = null;
      this.file = { ...file };
      this.mediaList = this.mediaKeys = null;
      this.mediaStamps?.clear();
      this.markdownShown?.clear();
      this.edDiagrams?.clear();
      this.markedLine = null;
      this.markedColumn = null;
      this.imageSources = this.blocksOf = this.blocksText = this.blocks = null;
      this.imageShown = null;
      this.imageFor = null;
      this.imageSize = null;
      this.raw = undefined;
      this.dropJobs?.();
      this.tableShown = null;
      this.reading = null;
      this.diffing = null;
      this.gutterCheck = this.nextGutter = this.hunksFrom = null;
      this.text = undefined;
      this.problem = null;
      this.code?.release();
      this.code = null;
      this.hunks = [];
      this.openHunks = new Set();
      this.readFile(cx);
      cx.notify();
    }
    this.takeJump(cx);
    if (this.viewerReady) this.resumeEditing(cx);
    this.publishHead();
    this.colorStep(cx);
    if (this.tableShown) this.followTable(cx);
    // The preview beside the editor catches the last keystrokes and their pictures.
    if (this.sideOn()) {
      if (this.sideSnap?.version !== this.ed.version) cx.notify();
      this.readMarkdownImages(cx);
    }
  },

  // A terminal link with a line (and a column) asked for this file, on its machine: scroll
  // there once the lines are drawn, and put the editor's cursor on that column.
  takeJump(cx) {
    const jump = shared(JUMP);
    if (!jump || jump.at === this.jumpAt || jump.path !== this.file?.path) return;
    if ((jump.on ?? null) !== (this.file.on ?? null)) return;
    if (Date.now() - jump.at > JUMP_FRESH_MS) return;
    this.jumpAt = jump.at;
    this.jumpLine = jump.line;
    this.jumpColumn = Number.isInteger(jump.column) && jump.column > 0 ? jump.column : null;
    if (this.ed && jump.line) {
      this.ed.setSelection(this.ed.doc.posOf(jump.line - 1, (this.jumpColumn ?? 1) - 1));
      this.jumpLine = null;
      this.jumpColumn = null;
      this.revealCursor(true);
    }
    cx.notify();
  },

  readHunks(cx, text) {
    const file = this.file;
    if (!file || !this.gutterOn || isRaster(file.path) || isPdf(file.path) || typeof text !== "string") return;
    const event = shared("myazin-git.reload");
    const reload = event?.root && (event.on ?? null) === (file.on ?? null) &&
      (file.root === event.root || file.path.startsWith(event.root + "/")) ? event.at : null;
    checkGutter(this, cx, text, reload, readGutter);
  },

  // Only a real change touches the view, so the place you're reading stays put.
  readFile(cx) {
    if (this.closed) return;
    const file = this.file;
    // Keep parsers, media transfer and zoom code out of the tree and plain text views.
    if (file && !this.queueJobs && !["text", "markdown"].includes(this.kind())) {
      if (this.loadingPreviews) return;
      this.loadingPreviews = true;
      cx.spawn(async (cx) => {
        try {
          const { previewMethods } = await import("./previews.js");
          if (this.closed) return;
          Object.assign(this, previewMethods);
          this.previewError = null;
          this.readFile(cx);
        } catch (error) {
          this.previewError = "Could not load previews: " + error.message;
        } finally {
          this.loadingPreviews = false;
          if (!this.closed) cx.notify();
        }
      });
      return;
    }
    if (file && isRaster(file.path)) return this.readImage(cx);
    if (file && isPdf(file.path)) return this.readPdf(cx);
    if (!file || this.reading) return;
    this.reading = file;
    cx.spawn(async (cx) => {
      let shown;
      let raw = null;
      try {
        raw = await readTextFile(file.path, { on: file.on });
        shown = viewable(raw);
      } catch {
        shown = { problem: "This file can't be shown: it's too large, or can't be read." };
      }
      if (this.reading === file) this.reading = null;
      if (this.closed || this.file !== file) return;
      if (!shown.problem) this.readHunks(cx, raw);
      // Tables, SVG and HTML draw the whole text Herdr read (up to 1 MiB), not the viewer's
      // cut of it; their views bound their own work.
      const whole = !shown.problem && DRAWN.has(this.kind()) ? raw : undefined;
      const changed = (shown.problem ?? null) !== this.problem || shown.text !== this.text || whole !== this.raw;
      this.raw = whole;
      this.editorDisk?.(raw, cx);
      if (shown.problem) {
        this.problem = shown.problem;
        this.text = undefined;
        this.code?.release();
        this.code = null;
        // The preview is the editor read-only: it would go on showing the old text over the
        // message. Edits being made stay, a save brings the file back.
        this.closeReading?.();
      } else if (shown.text !== this.text) {
        this.problem = null;
        this.text = shown.text;
        if (!this.gutterOn) {
          if (this.code) this.code.set_value(shown.text);
          else this.code = this.newCode(file, shown.text);
        }
      }
      this.readMarkdownImages(cx);
      if (changed) {
        if (this.viewerReady) this.resumeEditing(cx, raw);
        cx.notify();
      }
    });
  },

  newCode(file, value) {
    const t = theme();
    return EditorState.new({
      language: languageOf(file.path),
      readonly: true,
      value,
      font_family: codeFont(),
      font_size: codeSize(),
      // The native editor has no separate flow keywords: its keyword is the blue one.
      syntax: (({ keyword, string, comment, function: fn, type, number, constant, literal, variable, escape }) => ({
        keyword, string, comment, function: fn, type, number, constant, variable, boolean: literal,
        operator: t.foreground, punctuation: t.foreground, "string.escape": escape,
      }))(syntaxColors(t)),
    });
  },

  // What the pane's header row says, the same row a diff uses: file, folder, and whether
  // this is the shared tab.
  viewerHead() {
    if (this.isHost) return this.hostHead();
    const file = this.file;
    if (!file) return null;
    const name = baseName(file.path);
    const folder = file.path.slice(file.root.length + 1, -name.length - 1);
    const picture = fileIcon(this.fileIcons, file.path, { light: isLight(theme().background) });
    return {
      title: this.ed?.dirty ? `● ${name}` : name,
      detail: [folder, this.viewerEntry()?.preview ? "Preview" : null].filter(Boolean).join(" · "),
      // color: a full-colour picture, which Myazin Git' pane header draws untinted.
      ...(picture ? { icon: picture, color: true } : { icon: "mods/myazin-files/icons/file.svg" }),
    };
  },

  publishHead() {
    // A doc's host publishes for the pane they share.
    if (this.embedded) return;
    // Never onto a tab in another space: that one has its own viewer.
    const entry = this.viewerEntry();
    const tab = entry && !this.wrongTab(entry) ? entry.tab : null;
    const pane = tab && panes().find((p) => p.mod === "myazin-files" && p.tab === tab)?.pane;
    const head = this.viewerHead();
    if (!pane || !head) return;
    const heads = shared("pane-heads") ?? {};
    if (JSON.stringify(heads[pane]) !== JSON.stringify(head))
      setShared("pane-heads", { ...heads, [pane]: head });
  },

  // Myazin Git' pane header shows a published title. With any other header, the file
  // draws its own row, so there's always exactly one.
  headerShowsTitle() {
    // A doc sits under its host's tab strip and draws its own row for its side's actions.
    if (this.embedded) return false;
    const find = (node) =>
      node?.content?.pane?.header?.content?.mod ?? (node?.children ?? []).map(find).find(Boolean);
    return find(layout()) === "myazin-files";
  },

  // The file as rows, the way Myazin Git draws a diff. Herdr's editor can't mark a line,
  // and marks laid over it slid as it scrolled, but here a line's colour is part of its row.
  // Cache geometry while dragging. Removed-line markers are shorter than text rows.
  lineLayout(lines) {
    const height = rowHeight();
    const cached = this.lineLayoutCache;
    if (cached && cached.lines === lines && cached.hunks === this.hunks &&
        cached.open === this.openHunks && cached.height === height) return cached;
    const rows = buildRows(lines, this.hunks ?? [], this.openHunks);
    let sized = height, ends = null;
    if (rows.some(row => row.type === "removed")) {
      let y = 0;
      sized = rows.map(row => row.type === "removed" ? REMOVED_ROW : height);
      ends = sized.map(h => (y += h));
    }
    const widest = lines.reduce((most, line) => Math.max(most, line.length), 0);
    this.lineSelection = null;
    this.lineDragging = false;
    return this.lineLayoutCache = { lines, hunks: this.hunks, open: this.openHunks, height, rows, sized, ends, widest };
  },

  linePoint(event) {
    const { rows, height, ends } = this.lineLayoutCache;
    const y = event.local_position.y / zoom() + this.linesScroll.offset().y;
    let index = Math.floor(y / height);
    if (ends) {
      let lo = 0, hi = ends.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (ends[mid] <= y) lo = mid + 1;
        else hi = mid;
      }
      index = lo;
    }
    const x = event.local_position.x / zoom() - 3 - codeSize() * 3.5;
    const col = Math.round(x / (this.codeCharW ?? codeSize() * CHAR_WIDTH));
    return { index, col: Math.max(0, Math.min(col, rows[index]?.text?.length ?? 0)) };
  },

  lineDown(event, cx) {
    if (!event.local_position) return;
    this.codeFocus.focus();
    const point = this.linePoint(event);
    this.pressedRow = this.lineLayoutCache.rows[point.index];
    const text = this.lineLayoutCache.rows[point.index]?.text;
    this.lineDragging = false;
    this.lineMoved = false;
    if (text == null) {
      this.lineSelection = null;
    } else {
      const anchor = { ...point }, head = { ...point };
      if (event.click_count >= 3) {
        anchor.col = 0;
        head.col = text.length;
      } else if (event.click_count === 2) {
        while (anchor.col && WORD.test(text[anchor.col - 1])) anchor.col--;
        while (head.col < text.length && WORD.test(text[head.col])) head.col++;
      } else {
        this.lineDragging = true;
        if (event.modifiers?.shift && this.lineSelection) Object.assign(anchor, this.lineSelection.anchor);
      }
      this.lineSelection = { anchor, head };
      this.lineMoved = event.click_count > 1 || Boolean(event.modifiers?.shift);
    }
    cx.notify();
  },

  lineMove(event, cx) {
    if (!this.lineDragging || !event.local_position || event.pressed_button !== "left") return;
    const next = this.linePoint(event);
    const rows = this.lineLayoutCache.rows;
    if (next.index < 0) Object.assign(next, { index: 0, col: 0 });
    if (next.index >= rows.length) Object.assign(next, { index: rows.length - 1, col: rows.at(-1).text?.length ?? 0 });
    const { head } = this.lineSelection;
    if (next.index === head.index && next.col === head.col) return;
    this.lineMoved = true;
    this.lineSelection.head = next;
    cx.notify();
  },

  lineRange() {
    if (!this.lineSelection) return null;
    const { anchor, head } = this.lineSelection;
    const delta = anchor.index - head.index || anchor.col - head.col;
    if (!delta) return null;
    return delta < 0 ? [anchor, head] : [head, anchor];
  },

  lineKey(event, cx) {
    const key = chord(event);
    if (!this.lineLayoutCache) return;
    const { rows } = this.lineLayoutCache;
    if (key === "escape") {
      this.lineSelection = null;
    } else if (key === "cmd-a" || key === "ctrl-a") {
      this.lineSelection = { anchor: { index: 0, col: 0 }, head: { index: rows.length - 1, col: rows.at(-1).text?.length ?? 0 }, all: true };
    } else if (key === "cmd-c" || key === "ctrl-c") {
      if (this.lineSelection?.all) cx.write_to_clipboard(this.text);
      else {
        const range = this.lineRange();
        if (!range) return;
        const [start, end] = range;
        const raw = this.text.includes("\t") ? this.text.split("\n") : null;
        const parts = [];
        for (let i = start.index; i <= end.index; i++) {
          const row = rows[i];
          if (row.type === "removed") continue;
          const line = raw && row.type === "line" ? raw[row.number - 1].replace(/\r$/, "") : row.text;
          const from = i === start.index ? start.col : 0;
          const to = i === end.index ? end.col : row.text.length;
          // Tabs occupy several display cells. Copy the original character when fully selected.
          parts.push(selectedColumns(line, from, to));
        }
        if (parts.length) cx.write_to_clipboard(parts.join("\n"));
      }
    } else return;
    cx.stop_propagation();
    cx.notify();
  },

  linesView() {
    const lines = this.fileLines();
    const runs = this.lineRuns(lines);
    const { rows, sized, widest } = this.lineLayout(lines);
    const listId = `viewer-lines-${this.viewerId}-${this.file.path}`;
    if (this.jumpLine && this.text !== undefined) {
      const index = rows.findIndex((row) => row.type === "line" && row.number === this.jumpLine);
      if (index >= 0) this.linesScroll?.scroll_to_item(index, "center");
      this.markedLine = this.jumpLine;
      // Kept for Edit, which puts the cursor on the link's column.
      this.markedColumn = this.jumpColumn ?? null;
      this.jumpLine = null;
    }
    const list = v_virtual_list(
      listId,
      rows.length,
      sized,
      (i) => rows[i].key,
      (range) => rows.slice(range.start, range.end).map((row, i) => this.fileRow(row, runs, range.start + i)),
    )
      // A handler per list, not per row: Herdr's virtual lists allow no handlers in a row.
      .on_item_click((key, cx) => {
        if (!this.lineMoved && this.pressedRow?.key === key) this.toggleChange(this.pressedRow, cx);
      })
      .when(Boolean(this.linesScroll), (el) => el.track_scroll(this.linesScroll))
      .size_full();
    return div()
      .id("viewer-lines")
      .track_focus(this.codeFocus)
      .on_key_down((event, cx) => this.lineKey(event, cx))
      .flex_1()
      .min_h(0)
      .min_w(0)
      .relative()
      .font_family(codeFont())
      .text_size(codeSize())
      .child(
        div()
          .id("viewer-x")
          .size_full()
          .overflow_x_scrollbar()
          .child(
            div()
              .w_full()
              .min_w(Math.max(300, (widest * CHAR_WIDTH + LINE_COLUMNS) * codeSize()))
              .h_full()
              .id("viewer-line-content")
              .relative()
              .on_mouse_down("left", (event, cx) => this.lineDown(event, cx))
              .on_window_mouse_move((event, cx) => this.lineMove(event, cx))
              .on_window_mouse_up("left", () => (this.lineDragging = false))
              .child(div().id("viewer-line-probe").absolute().invisible().whitespace_nowrap().on_size_change((size, cx) => {
                const width = size.width / zoom() / 100;
                if (width > 0 && Math.abs(width - (this.codeCharW ?? 0)) > 0.001) {
                  this.codeCharW = width;
                  cx.notify();
                }
              }).child("0".repeat(100)))
              .child(list),
          ),
      )
      .child(Scrollbar.vertical(listId).viewport_from_layout().absolute().inset_0());
  },

  // Only a change that replaced something has anything to open.
  toggleChange(row, cx) {
    if (!row?.hunk?.old.length) return;
    const key = hunkKey(row.hunk);
    this.openHunks = new Set(this.openHunks);
    if (!this.openHunks.delete(key)) this.openHunks.add(key);
    cx.notify();
  },

  // Split once per version of the file: rows are drawn on every scroll.
  fileLines() {
    // `!this.lines` too: before the first read `linesOf` and `text` are both undefined, and
    // equal, so nothing was made yet.
    if (this.linesOf !== this.text || !this.lines) {
      this.linesOf = this.text;
      this.lines = fileLinesOf(this.text ?? "");
    }
    return this.lines;
  },

  // Coloured once per version too, top to bottom, so a comment or string opened on one
  // line is still one on the next, in steps by `colorStep`. Until those finish, and for a
  // huge file or one the lexer fails on, there are no runs here: rows are coloured one at a
  // time as they're drawn (`rowRuns`). The runs are kept only once they're complete, so a row
  // never shows another file's text.
  lineRuns(lines) {
    // Keyed on the path too: two files with the same text share `lines`, not a language.
    if (this.runsFor !== lines || this.runsPath !== this.file.path) {
      const path = this.file.path;
      this.runs = null;
      this.runsFor = lines;
      this.runsPath = path;
      if (lines.length <= WHOLE_FILE_LINES)
        this.colorLater(lines, lexerLanguage(path), {
          live: () => this.runsFor === lines && this.runsPath === path,
          done: (runs) => (this.runs = runs),
        });
    }
    return this.runs;
  },

  colorLater(lines, language, { live, done }) {
    (this.colorJobs ??= []).push({ lines, language, live, done, runs: [], state: null });
  },

  colorStep(cx) {
    const jobs = this.colorJobs;
    if (this.colorQueued || !jobs?.length) return;
    let budget = COLOR_CHARS;
    while (budget > 0 && jobs.length) {
      const job = jobs[0];
      if (!job.live()) {
        jobs.shift();
        continue;
      }
      try {
        while (budget > 0 && job.runs.length < job.lines.length) {
          const line = job.lines[job.runs.length];
          const result = tokenizeLine(line, job.language, job.state);
          job.state = result.state;
          job.runs.push(result.runs);
          budget -= line.length + 1;
        }
      } catch {
        jobs.shift();
        continue;
      }
      if (job.runs.length < job.lines.length) break;
      jobs.shift();
      job.done(job.runs);
      cx.notify();
    }
    if (!jobs.length) return;
    this.colorQueued = true;
    cx.timer.after(COLOR_TICK_MS, (cx) => {
      this.colorQueued = false;
      this.colorStep(cx);
    });
  },

  // One row's runs: from the whole-file pass when there is one, else that line on its own.
  rowRuns(row, lineRuns) {
    const runs = lineRuns?.[row.number - 1];
    if (runs) return runs;
    // Kept by language and text: each scroll drew the rows again, and 30 long lines took
    // 95 ms to colour.
    const language = lexerLanguage(this.file.path);
    if (this.rowRunsLanguage !== language || this.rowRunsMemo.size > 2000) {
      this.rowRunsLanguage = language;
      this.rowRunsMemo = new Map();
    }
    let known = this.rowRunsMemo.get(row.text);
    if (!known) {
      try {
        known = tokenizeLine(row.text, language).runs;
      } catch {
        known = [{ text: row.text, kind: null }];
      }
      this.rowRunsMemo.set(row.text, known);
    }
    return known;
  },

  fileRow(row, lineRuns, index) {
    const t = theme();
    if (row.type === "removed")
      return h_flex()
        .id(`viewer-${row.key}`)
        .h(REMOVED_ROW)
        .w_full()
        .items_center()
        .cursor_pointer()
        .child(div().h(2).w_full().bg(GUTTER_COLORS.deleted));
    const old = row.type === "old";
    const open = row.hunk && this.openHunks.has(hunkKey(row.hunk));
    // A line whose old version is showing reads as what replaced it.
    const color = old
      ? GUTTER_COLORS.deleted
      : row.hunk
        ? { added: GUTTER_COLORS.added, changed: open ? GUTTER_COLORS.added : GUTTER_COLORS.modified }[row.hunk.kind]
        : null;
    const SYNTAX = syntaxColors(t);
    const runs = old ? [{ text: row.text, kind: "old" }] : this.rowRuns(row, lineRuns);
    // The line a terminal link pointed at.
    const range = this.lineRange();
    const selected = range && index >= range[0].index && index <= range[1].index && !(old && this.lineSelection.all);
    const charW = this.codeCharW ?? codeSize() * CHAR_WIDTH;
    const marked = !old && row.number === this.markedLine;
    return h_flex()
      .id(`viewer-${row.key}`)
      .h(rowHeight())
      .w_full()
      .items_center()
      .when(Boolean(color), (el) => el.bg(`${color?.slice(0, 7)}26`))
      .when(marked && !color, (el) => el.bg(activeFill(t)))
      .when(Boolean(row.hunk?.old.length), (el) => el.cursor_pointer())
      .child(
        div()
          .id(color && !old ? `viewer-mark-${row.number - 1}` : `viewer-bar-${row.key}`)
          .w(3)
          .h_full()
          .flex_none()
          .when(Boolean(color), (el) => el.bg(color)),
      )
      .child(
        div()
          .w(codeSize() * 3.5)
          .pr(codeSize())
          .flex_none()
          .text_right()
          .text_color(marked ? t.foreground : t.dim)
          .child(String(row.number)),
      )
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .relative()
          .h_full()
          .items_center()
          .cursor_text()
          .when(selected, (el) => {
            const from = index === range[0].index ? range[0].col : 0;
            const to = index === range[1].index ? range[1].col : row.text.length + 0.5;
            return el.child(div().absolute().top(0).h_full().left(from * charW)
              .w(Math.max(0, to - from) * charW).bg(t.selection ?? t.selected));
          })
          .whitespace_nowrap()
          .children(
            runs.map((run) =>
              div()
                .flex_none()
                .whitespace_nowrap()
                .text_color(run.kind === "old" ? GUTTER_COLORS.deleted : (SYNTAX[run.kind] ?? t.foreground))
                .child(run.text || " "),
            ),
          ),
      );
  },

  // Removes copies this tab made, given as paths under Herdr's folder.
  async dropCopies(copies) {
    if (!copies.length) return true;
    let removed = true;
    for (let i = 0; i < copies.length; i += 32) {
      const { program, args } = pickRm(copies.slice(i, i + 32).map(absolute), window()?.platform);
      const result = await exec(program, args, { timeout: 10000 }).catch(() => null);
      if (result?.code !== 0) removed = false;
    }
    return removed;
  },

  // Herdr only loads images from under its own folder, so the file is shown through a copy
  // in this mod's cache, named for what's in it. The copy it replaces goes once it's in.
  readImage(cx) {
    if (this.closed) return;
    const file = this.file;
    if (this.imageReading) return;
    if (file.on) return this.readRemoteImage(cx);
    if (this.imageFor !== file.path) {
      this.imageFor = file.path;
      this.imageShown = null;
    }
    this.imageReading = file;
    cx.spawn(async (cx) => {
      const { program, args } = pickCopyImage(file.path, absolute(CACHE), this.viewerId, extension(file.path), absolute(this.imageCopy), window()?.platform, Boolean(this.imageCopy));
      const result = await exec(program, args, { timeout: 10000 }).catch(() => null);
      const copy = result?.code === 0 ? `${CACHE}/${result.stdout.trim()}` : null;
      if (copy) {
        this.imageCopies ??= new Set();
        this.imageCopies.add(copy);
      }
      if (!this.closed && this.file === file && result?.code !== BUSY) {
        const problem = copy ? null : `This file is no longer available: ${file.path}`;
        if (problem !== this.problem || copy !== this.imageShown) {
          this.problem = problem;
          this.imageShown = copy;
          // Its natural size, for zoom and 1:1.
          if (copy) await this.measureImage(copy);
          cx.notify();
        }
      }
      const obsolete = [...(this.imageCopies ?? [])].filter(path => this.closed || path !== this.imageShown);
      const batch = obsolete.slice(0, 32);
      const deferred = obsolete.slice(32);
      for (const path of batch) {
        const removed = await this.dropCopies([path]);
        this.imageCopies.delete(path);
        if (!removed) {
          if (this.closed) deferred.push(path);
          else this.imageCopies.add(path);
        }
      }
      this.queueCleanup(deferred);
      for (const path of deferred) this.imageCopies.delete(path);
      this.imageCopy = this.imageShown;
      if (this.imageReading === file) this.imageReading = null;
      if (this.closed) this.releaseCacheOwner();
      if (!this.closed && this.file !== file && this.file && isRaster(this.file.path)) this.readImage(cx);
    });
  },

  imageView() {
    if (this.problem) return Message(this.problem);
    if (!this.imageShown) return Loading("viewer-image-loading", "Loading image");
    const size = this.imageSize?.copy === this.imageShown ? this.imageSize.size : null;
    return this.pictureView("viewer-image", this.imageShown, size, `image:${this.file.path}`);
  },

  // Preview, Rich or Code, chosen per tab and kept in the registry, else the setting. Preview is
  // the editor's live mode, read-only (views/live.js); Rich is Herdr's TextView.
  markdownView() {
    return this.viewerEntry()?.markdown ?? this.markdownDefault ?? "preview";
  },

  // TextView: Rich, or Preview for a file the editor can't open (on another machine, binary).
  showsPreview() {
    if (!this.file || !isMarkdown(this.file.path) || this.ed) return false;
    const view = this.markdownView();
    // Too big for the live preview (LIVE_MAX_CHARS): Rich shows it.
    return view === "rich" || (view === "preview" && (this.editable === false || (this.text ?? "").length > LIVE_MAX_CHARS));
  },

  // Preview is opening the file in the editor: nothing to show for a moment.
  previewOpening() {
    return Boolean(this.file && isMarkdown(this.file.path)) && !this.ed && this.markdownView() === "preview" && !this.showsPreview();
  },

  // Markdown being edited with its preview beside it (the tab's `side`): the editor's text,
  // unsaved edits and all.
  // CSV, SVG and HTML (views/previews.js) show theirs the same way.
  sideOn() {
    return Boolean(this.ed) && !this.edReadOnly && (this.sideCapable ? this.sideCapable() : this.edLanguage === "markdown") && Boolean(this.viewerEntry()?.side);
  },

  // What the preview shows: the file as read, or beside the editor the editor's text. That one
  // is taken again at most every SIDE_MS while typing; syncViewer catches the last keystroke.
  // HTML's preview is its page as Markdown (views/previews.js htmlMarkdown).
  previewText() {
    if (this.kind?.() === "html") return this.htmlMarkdown(this.drawnSource()) ?? "";
    if (!this.sideOn()) return this.text;
    return this.previewSnapshot();
  },

  // The editor's text, taken again at most every SIDE_MS while typing.
  previewSnapshot() {
    const ed = this.ed;
    const snap = this.sideSnap;
    if (!snap || snap.ed !== ed || (snap.version !== ed.version && Date.now() - snap.at >= SIDE_MS))
      this.sideSnap = { ed, version: ed.version, at: Date.now(), text: ed.text() };
    return this.sideSnap.text;
  },

  // The drawn view of a CSV, SVG or HTML file: of the file, or beside the editor of its text.
  drawnView() {
    const kind = this.kind();
    const text = this.drawnSource();
    if (kind === "table") return this.tableView(text);
    if (kind === "svg") return this.svgView(text);
    if (this.htmlMarkdown(text) === null) return Loading("viewer-html-loading", "Reading the page");
    return this.previewView();
  },

  // Split once per version of the file, like the code view's lines.
  previewBlocks() {
    const text = this.previewText();
    if (this.blocksOf !== this.file || this.blocksText !== text) {
      this.blocksOf = this.file;
      this.blocksText = text;
      this.blocks = markdownBlocks(text ?? "", parentOf(this.file.path));
      // A selection names a block by its place, which may now hold something else.
      this.codeSel = null;
    }
    return this.blocks;
  },

  // Every picture a Markdown file shows, on its own line or in a row.
  markdownSources() {
    // Edits invalidate the parsed list. The pictures themselves can still
    // change independently and are checked by readMarkdownImages.
    const rich = this.showsPreview() || this.sideOn();
    const text = rich ? this.previewText() : this.text;
    const cached = this.imageSources;
    if (cached?.file === this.file && cached.text === text && cached.rich === rich) return cached.items;
    let items = rich
      ? this.previewBlocks().flatMap((block) =>
          block.type === "image" ? [block] : block.type === "images" ? block.rows.flatMap((row) => row.items) : [])
      : markdownImages(text ?? "", parentOf(this.file.path));
    // Typing that leaves the pictures as they were keeps the same list, so no new media job
    // starts for it (readMarkdownImages compares lists).
    const key = items.map((item) => item.url ?? item.path ?? "").join("\n");
    if (cached?.file === this.file && cached.rich === rich && cached.key === key) items = cached.items;
    this.imageSources = { file: this.file, text, rich, items, key };
    return items;
  },

  // One bounded batch for a local document. Never pass a source path or URL
  // to the image widget. Only a checked copy may be displayed.
  readMarkdownImages(cx) {
    const file = this.file;
    if (this.closed || !this.viewerReady || !file || !isMarkdown(file.path) || this.text === undefined) return;
    const sources = this.markdownSources();
    if (this.mediaJob) {
      if (sources !== this.mediaList) this.mediaList = null;
      return;
    }
    if (this.mediaList === sources && Date.now() - this.mediaAt < 5000) return;
    this.mediaList = sources;
    this.mediaAt = Date.now();
    this.markdownCopies ??= new Map();
    this.markdownShown ??= new Map();
    this.mediaStamps ??= new Map();
    const keys = new Set(), items = [];
    let length = 0;
    for (const { path, url } of sources) {
      if (keys.size >= 32) break;
      const key = url ?? path;
      if (!key || keys.has(key) || key.length > 4096 || length + key.length > 24000) continue;
      if (url) {
        const host = /^https:\/\/([a-z0-9.-]+)(?::443)?(?:[/?#]|$)/i.exec(url)?.[1]?.toLowerCase();
        if (!host || !this.imageHosts.includes(host)) continue;
      }
      keys.add(key);
      length += key.length;
      if (url && this.markdownShown.has(key)) continue;
      items.push({ path, url, slot: keys.size, stamp: this.mediaStamps.get(key) });
    }
    this.mediaKeys = keys;
    if (!items.length || file.on || !this.viewerId) return;
    this.mediaJob = true;
    cx.spawn(async (cx) => {
      const script = appHome() + "/mods/myazin-files/files/media.py";
      const result = await exec("python3", ["-I", "-B", "-S", script, absolute(CACHE), this.viewerId, file.path,
        JSON.stringify({ items, hosts: this.imageHosts })], { timeout: 20000 }).catch(() => null);
      let copies = [];
      try {
        if (result?.code === 0) copies = JSON.parse(result.stdout);
      } catch {
        // If a helper was interrupted, only display its next complete result.
      }
      const retired = [];
      let changed = false;
      const stale = this.closed || file !== this.file || sources !== this.mediaList;
      items.forEach(({ path, url }, i) => {
        const key = url ?? path;
        const [name, stamp] = copies[i] ?? [];
        const old = this.markdownCopies.get(key);
        const copy = name ? CACHE + "/" + name : stamp ? old : null;
        if (stale) {
          if (name && copy !== old) retired.push(copy);
          return;
        }
        if (old && old !== copy) retired.push(old);
        if (copy) this.markdownCopies.set(key, copy);
        else this.markdownCopies.delete(key);
        if (stamp && copy) this.mediaStamps.set(key, stamp);
        else this.mediaStamps.delete(key);
        if (this.markdownShown.get(key) !== Boolean(copy) || copy !== old) changed = true;
        this.markdownShown.set(key, Boolean(copy));
      });
      this.mediaJob = false;
      if (retired.length && !(await this.dropCopies(retired))) this.queueCleanup(retired);
      if (changed && !this.closed) cx.notify();
      if (stale && !this.closed) { this.mediaList = null; this.readMarkdownImages(cx); }
    });
  },

  // A web link opens in the browser, a link to a file here opens it like a click in the tree,
  // and `#anchor` scrolls to the heading it names. Other schemes do nothing.
  followLink(url, cx) {
    if (/^https?:\/\//i.test(url)) return cx.open_url(url);
    // A bare e-mail address, as GitHub's markdown links one.
    if (/^[^\s/@]+@[^\s/@]+\.[a-z]{2,}$/i.test(url)) return cx.open_url(`mailto:${url}`);
    if (url.startsWith("#")) {
      let anchor = url.slice(1);
      try {
        anchor = decodeURIComponent(anchor);
      } catch {}
      const index = this.previewBlocks().findIndex((block) => block.anchor === anchor.toLowerCase());
      if (index >= 0) {
        this.previewScroll?.scroll_to_item(index);
        cx.notify();
      }
      return;
    }
    const file = this.file;
    if (url.startsWith("wiki:")) return this.followWiki(url.slice(5), cx);
    // `~/` is the home folder, as in a CLAUDE.md's `@~/.agents/AGENTS.md`.
    if (url === "~" || url.startsWith("~/")) url = `${home()}${url.slice(1)}`;
    const path = resolvePath(parentOf(file.path), url);
    if (!path || path === file.path) return;
    const root = path.startsWith(`${file.root}/`) ? file.root : parentOf(path);
    this.openFile({ path, root, on: file.on ?? null }, cx);
  },

  // `[[Note]]`, as Obsidian finds it: `Note.md` beside this file, else the first by that name
  // anywhere under the file's root, hidden folders skipped. `#Heading` after it scrolls there.
  followWiki(target, cx) {
    const file = this.file;
    let name = target.split("#")[0].trim();
    const heading = target.includes("#") ? target.slice(target.indexOf("#") + 1).trim() : "";
    // `[[#Heading]]`: a heading in this note.
    if (!name) return heading && this.ed ? this.liveFollow(`#${headingAnchor(heading)}`, cx) : undefined;
    if (!/\.[A-Za-z0-9]+$/.test(name)) name += ".md";
    const near = resolvePath(parentOf(file.path), name);
    const base = name.split("/").pop();
    const script = 'if [ -e "$1" ]; then printf %s "$1"; else find "$2" -path "*/.*" -prune -o -name "$3" -type f -print 2>/dev/null | head -n 1; fi';
    cx.spawn(async (cx) => {
      const found = await exec("/bin/sh", ["-c", script, "wiki", near, file.root, base], { on: file.on }).catch(() => null);
      const path = found?.stdout.trim();
      if (!path) return this.flash(`${target}: no such note.`, cx);
      if (this.file !== file) return;
      if (heading) {
        const text = path === file.path ? null : await readTextFile(path, { on: file.on }).catch(() => null);
        // Another file opened while the note was read: that choice is the later one.
        if (this.file !== file) return;
        if (path === file.path) return this.ed ? this.liveFollow(`#${headingAnchor(heading)}`, cx) : undefined;
        const line = text ? headingLine(text, heading) : 0;
        if (line) setShared(JUMP, { path, line, at: Date.now() });
      }
      this.openFile({ path, root: path.startsWith(`${file.root}/`) ? file.root : parentOf(path), on: file.on ?? null }, cx);
    });
  },

  // One picture. In a row (`small`), one that's loading or missing shows its name in small
  // dim text instead of a message, so a row of badges stays a row.
  previewImage(item, id, small = false) {
    const t = theme();
    const name = item.alt || baseName(item.path ?? item.url);
    const note = (text) => (small ? div().flex_none().text_size(TEXT.caption).text_color(t.dim).child(text) : Message(text));
    if (this.file.on) return note(`${name}: images on another machine can't be shown here.`);
    const key = item.url ?? item.path;
    if (!key?.startsWith("mermaid:") && !this.mediaKeys?.has(key)) return note(small ? name : "Image blocked by preview settings.");
    const shown = this.markdownShown?.get(key);
    if (shown === false) return note(small ? name : `${name} isn't available.`);
    if (!shown) return note(small ? name : "Loading…");
    const picture = image(this.markdownCopies.get(key))
      .flex_none()
      .max_w_full()
      .when(Boolean(item.width), (el) => el.w(Math.min(4096, item.width)))
      .when(Boolean(item.height), (el) => el.h(Math.min(4096, item.height)));
    if (!item.href) return picture;
    return div()
      .id(id)
      .flex_none()
      .cursor_pointer()
      .tooltip(item.href)
      .on_click((_e, cx) => this.followLink(item.href, cx))
      .child(picture);
  },

  // Lines of pictures, a row each: badges side by side, and a bullet where they were a list.
  previewImages(block, i) {
    const t = theme();
    return v_flex()
      .id(`viewer-images-${i}`)
      .w_full()
      .min_w(0)
      .flex_none()
      .gap(6)
      .children(
        block.rows.map((row, r) =>
          h_flex()
            .w_full()
            .min_w(0)
            .flex_wrap()
            .gap(6)
            .items_center()
            .when(row.bullet, (el) => el.child(div().flex_none().w(14).text_color(t.dim).child("•")))
            .children(row.items.map((item, n) => this.previewImage(item, `viewer-image-${i}-${r}-${n}`, true))),
        ),
      );
  },

  // A fenced block, drawn here rather than by TextView: the code font at the terminals' size,
  // the lexer's colours, the language at the top left and a copy button at the top right.
  previewCode(block, i) {
    const t = theme();
    const SYNTAX = syntaxColors(t);
    // The block's lines and width, once: the blocks stay until the text changes.
    const lines = (block.lines ??= block.text.split("\n"));
    block.widest ??= lines.reduce((n, line) => Math.max(n, line.length), 0);
    if (!block.runs && !block.queued) {
      block.queued = true;
      if (lines.length <= WHOLE_FILE_LINES)
        this.colorLater(lines, fenceLanguage(block.lang), {
          live: () => this.blocks?.includes(block),
          done: (runs) => (block.runs = runs),
        });
    }
    // An uncoloured line is one element, not a row holding a run. A block longer than
    // WHOLE_FILE_LINES shows that many: every line is an element on every frame, and 30 000
    // took 70 ms. Copy still takes all of it.
    const shown = Math.min(lines.length, WHOLE_FILE_LINES);
    const widest = block.widest;
    const copied = this.copiedCode === i;
    const charW = this.codeCharW ?? codeSize() * 0.6;
    const marks = this.codeMarks(block, i, lines);
    return v_flex()
      .id(`viewer-code-${i}`)
      .w_full()
      .min_w(0)
      .flex_none()
      .rounded(7)
      .border_1()
      .border_color(t.border)
      .bg(t.raised)
      .child(
        h_flex()
          .h(26)
          .pl(10)
          .pr(2)
          .items_center()
          .justify_between()
          .child(div().text_size(TEXT.caption).text_color(t.dim).child(block.lang || " "))
          .child(
            IconButton({
              id: `viewer-code-copy-${i}`,
              icon: copied ? "check" : "copy",
              label: copied ? "Copied" : "Copy code",
              small: true,
              onClick: (cx) => {
                cx.write_to_clipboard(block.text);
                this.copiedCode = i;
                cx.timer.after(COPIED_MS, (cx) => {
                  if (this.copiedCode !== i) return;
                  this.copiedCode = null;
                  cx.notify();
                });
                cx.notify();
              },
            }),
          ),
      )
      .child(
        div()
          .id(`viewer-code-lines-${i}`)
          .w_full()
          .overflow_x_scrollbar()
          .px(10)
          .pb(8)
          .child(
            v_flex()
              .id(`viewer-code-text-${i}`)
              .relative()
              .min_w(Math.ceil(widest * CHAR_WIDTH * codeSize()))
              .font_family(codeFont())
              .text_size(codeSize())
              .cursor_text()
              .on_mouse_down("left", (event, cx) => this.codeDown(block, i, event, cx))
              .on_window_mouse_move((event, cx) => this.codeMove(block, i, event, cx))
              .on_window_mouse_up("left", () => (this.codeDrag = null))
              .on_mouse_down_out((_e, cx) => {
                if (this.codeSel?.block !== i) return;
                this.codeSel = null;
                cx.notify();
              })
              // The code font's character width, from a hundred zeros nobody sees.
              .child(
                div()
                  .id(`viewer-code-probe-${i}`)
                  .absolute()
                  .top(0)
                  .left(0)
                  .invisible()
                  .whitespace_nowrap()
                  .on_size_change((next, cx) => {
                    const width = next.width / zoom() / 100;
                    if (width > 0 && Math.abs(width - (this.codeCharW ?? 0)) > 0.001) {
                      this.codeCharW = width;
                      cx.notify();
                    }
                  })
                  .child("0".repeat(100)),
              )
              .children(
                lines.slice(0, shown).map((line, n) =>
                  h_flex()
                    .relative()
                    .h(rowHeight())
                    .items_center()
                    .whitespace_nowrap()
                    .when(Boolean(marks[n]), (el) =>
                      el.child(
                        div()
                          .absolute()
                          .top(0)
                          .h_full()
                          .left(marks[n].from * charW)
                          .w(Math.max(1, (marks[n].to - marks[n].from) * charW))
                          .bg(t.selection),
                      ),
                    )
                    .when(!block.runs, (el) => el.text_color(t.foreground).child(line || " "))
                    .when(Boolean(block.runs), (el) =>
                      el.children(
                        block.runs[n].map((run) =>
                          div()
                            .flex_none()
                            .whitespace_nowrap()
                            .text_color(SYNTAX[run.kind] ?? t.foreground)
                            .child(run.text || " "),
                        ),
                      ),
                    ),
                ),
              )
              .when(shown < lines.length, (el) =>
                el.child(
                  div()
                    .h(rowHeight())
                    .text_color(t.dim)
                    .child(`… ${lines.length - shown} more lines: Copy takes them all, Edit shows them`),
                ),
              ),
          ),
      );
  },

  // Selecting in a fenced block. TextView selects only its own text, so blocks drawn here
  // keep their own selection: offsets into block.text, copied with Cmd+C.
  codeOffset(block, event) {
    const lines = (block.lines ??= block.text.split("\n"));
    const charW = this.codeCharW ?? codeSize() * 0.6;
    const y = event.local_position.y / zoom();
    if (y < 0) return 0;
    const line = Math.floor(y / rowHeight());
    // Below the lines shown (previewCode stops at WHOLE_FILE_LINES): the end of the last one,
    // not a line nobody sees.
    const shown = Math.min(lines.length, WHOLE_FILE_LINES);
    if (line >= lines.length && shown === lines.length) return block.text.length;
    if (line >= shown) {
      let end = 0;
      for (let n = 0; n < shown; n++) end += lines[n].length + 1;
      return end - 1;
    }
    const col = Math.max(0, Math.min(lines[line].length, Math.round(event.local_position.x / zoom() / charW)));
    let offset = col;
    for (let n = 0; n < line; n++) offset += lines[n].length + 1;
    return offset;
  },

  codeDown(block, i, event, cx) {
    if (!event.local_position) return;
    this.codeFocus.focus();
    const text = block.text;
    const at = this.codeOffset(block, event);
    let from = at;
    let to = at;
    if (event.click_count === 2) {
      while (from > 0 && WORD.test(text[from - 1])) from--;
      while (to < text.length && WORD.test(text[to])) to++;
    } else if (event.click_count >= 3) {
      from = text.lastIndexOf("\n", at - 1) + 1;
      to = text.indexOf("\n", at);
      if (to < 0) to = text.length;
    }
    const keep = event.modifiers?.shift && this.codeSel?.block === i;
    this.codeSel = { block: i, anchor: keep ? this.codeSel.anchor : from, head: to };
    this.codeDrag = event.click_count === 1 ? i : null;
    cx.notify();
  },

  codeMove(block, i, event, cx) {
    if (this.codeDrag !== i || event.pressed_button !== "left" || this.codeSel?.block !== i) return;
    const head = this.codeOffset(block, event);
    if (head === this.codeSel.head) return;
    this.codeSel = { ...this.codeSel, head };
    cx.notify();
  },

  // Per line of block i, the selected cells: { from, to }, or null.
  codeMarks(block, i, lines) {
    const sel = this.codeSel;
    if (sel?.block !== i || sel.anchor === sel.head) return [];
    const from = Math.min(sel.anchor, sel.head);
    const to = Math.max(sel.anchor, sel.head);
    const out = [];
    let start = 0;
    for (const line of lines) {
      const end = start + line.length;
      // Past the line's end the newline is selected too: half a cell shows it.
      if (from <= end && to > start) out.push({ from: Math.max(from, start) - start, to: Math.min(to, end) - start + (to > end ? 0.6 : 0) });
      else out.push(null);
      start = end + 1;
    }
    return out;
  },

  codeKey(event, cx) {
    const sel = this.codeSel;
    if (!sel) return;
    const key = chord(event);
    const found = this.previewBlocks()[sel.block];
    // Only a code block's text can be selected; anything else at that place drops the selection.
    const block = typeof found?.text === "string" ? found : null;
    if (!this.codeSel) return;
    if (key === "escape") this.codeSel = null;
    else if (key === "cmd-a" && block) this.codeSel = { block: sel.block, anchor: 0, head: block.text.length };
    else if (key === "cmd-c" && block && sel.anchor !== sel.head)
      cx.write_to_clipboard(block.text.slice(Math.min(sel.anchor, sel.head), Math.max(sel.anchor, sel.head)));
    else return;
    cx.stop_propagation();
    cx.notify();
  },

  previewView() {
    // `#anchor` links scroll to their heading's block, a direct child of this list.
    return v_flex()
      .id("viewer-preview")
      .track_focus(this.codeFocus)
      .on_key_down((event, cx) => this.codeKey(event, cx))
      .flex_1()
      .min_h(0)
      .min_w(0)
      .overflow_y_scrollbar()
      .when(Boolean(this.previewScroll), (el) => el.track_scroll(this.previewScroll))
      .px(24)
      .py(16)
      .gap(12)
      .children(
        this.previewBlocks().map((block, i) => {
          if (block.type === "image") return this.previewImage(block, `viewer-image-${i}`);
          if (block.type === "images") return this.previewImages(block, i);
          if (block.type === "code") return this.previewCode(block, i);

          const id = `viewer-md-${this.viewerId}-${i}`;
          // Only our validated image blocks may load pictures. Inline markup
          // falls back to a clickable link or escaped HTML.
          const markdown = (key, text) => Markdown(key, text.replace(/!\[/g, "[").replace(/<(img|picture|svg|source)\b/gi, "&lt;$1")).on_link_click((url, cx) => this.followLink(url, cx));
          // shortcut: style leading ATX headings; use native heading styles when TextView exposes them.
          // Worked out once per block: the blocks stay until the text changes, and a big
          // section's lines went through REFERENCE on every frame.
          block.parts ??= (() => {
            const heading = /^( {0,3}(#{1,6})(?:[ \t]+[^\n]*|(?=\n|$)))(?:\n|$)/.exec(block.text);
            if (!heading) return { heading: null };
            const body = block.text.slice(heading[0].length);
            const lines = body.split("\n").filter((line) => line.trim());
            const references = lines.filter((line) => REFERENCE.test(line));
            return { heading, body, prose: lines.length > references.length, references };
          })();
          const { heading, body, prose, references } = block.parts;
          const section = i > 0 && Boolean(heading);
          if (!heading || heading[2].length > 2) return markdown(id, block.text).when(section, (el) => el.mt(12));

          return v_flex()
            .when(section, (el) => el.mt(12))
            .gap(10)
            .child(
              div().border_b_1().border_color(theme().border).pb(5)
                .child(markdown(id, [heading[1], "", ...references].join("\n"))),
            )
            .when(prose, (el) => el.child(markdown(`${id}-body`, body)));
        }),
      );
  },

  viewerActions() {
    const file = this.file;
    const preview = this.viewerEntry()?.preview;
    // Typora is for markdown only; Micro, a terminal editor, takes any text file.
    const md = Boolean(file && isMarkdown(file.path));
    const text = Boolean(file) && !isRaster(file.path) && !isPdf(file.path);
    const editors = file?.on ? [] : [...foundEditors().filter((e) => !e.markdown || md), ...(text && foundMicro() ? [{ name: "Micro", micro: true }] : [])];
    const markdown = Boolean(file && isMarkdown(file.path)) && (!this.ed || this.edReadOnly);
    const previewing = this.showsPreview();
    const view = this.markdownView();
    const showView = (next) => (cx) => {
      this.setViewer(this.viewerId, { markdown: next });
      if (next !== "preview") this.closeReading?.();
      this.resumeEditing(cx);
      cx.notify();
    };
    // Only changes that replaced something have old lines to show.
    const kind = file ? this.kind() : "text";
    // Table, picture or page, or the source, for CSV, SVG and HTML (views/previews.js).
    const drawn = DRAWN.has(kind) && (!this.ed || this.edReadOnly);
    const display = this.display();
    const showDisplay = (next) => (cx) => {
      this.setViewer(this.viewerId, { display: next });
      cx.notify();
    };
    const picture =
      (kind === "image" || kind === "pdf" || (kind === "svg" && (display === "preview" || this.sideOn()))) && !(this.ed && !this.sideOn())
        ? this.pictureActions()
        : null;
    const pages = kind === "pdf" ? this.pdfActions() : null;
    const openable = this.gutterOn && !previewing && !this.ed && !this.showsDrawn() ? (this.hunks ?? []).filter((hunk) => hunk.old.length).map(hunkKey) : [];
    const allOpen = openable.length > 0 && openable.every((key) => this.openHunks.has(key));
    return h_flex()
      .id("viewer-actions")
      .gap(6)
      .items_center()
      .children(this.editorActions())
      .when(Boolean(pages), (el) => el.child(pages))
      .when(Boolean(picture), (el) => el.child(picture))
      .when(drawn, (el) =>
        el.child(
          h_flex()
            .id("viewer-display")
            .gap(2)
            .child(TextButton({ id: "viewer-display-preview", label: kind === "table" ? "Table" : "Preview", active: display === "preview", onClick: showDisplay("preview") }))
            .child(TextButton({ id: "viewer-display-source", label: "Source", active: display === "source", onClick: showDisplay("source") })),
        ),
      )
      // The page itself, scripts and all, runs only in the browser and only when asked.
      .when(kind === "html" && Boolean(file) && !file.on, (el) =>
        el.child(TextButton({ id: "viewer-browser", label: "Open in browser", onClick: () => this.openHtml(file) })),
      )
      .when(markdown, (el) =>
        el.child(
          h_flex()
            .id("viewer-view")
            .gap(2)
            .child(TextButton({ id: "viewer-view-preview", label: "Preview", active: view === "preview", onClick: showView("preview") }))
            .child(TextButton({ id: "viewer-view-rich", label: "Rich", active: view === "rich", onClick: showView("rich") }))
            .child(TextButton({ id: "viewer-view-code", label: "Code", active: view === "code", onClick: showView("code") })),
        ),
      )
      .when(openable.length > 0, (el) =>
        el.child(
          TextButton({
            id: "viewer-show-old",
            label: "Expand all",
            active: allOpen,
            onClick: (cx) => {
              this.openHunks = new Set(allOpen ? [] : openable);
              cx.notify();
            },
          }),
        ),
      )
      .when(Boolean(preview), (el) =>
        el.child(
          TextButton({
            id: "viewer-keep",
            label: "Keep tab",
            onClick: (cx) => {
              this.setViewer(this.viewerId, { preview: false });
              cx.notify();
            },
          }),
        ),
      )
      .when(editors.length > 0, (el) =>
        el.child(
          this.chooser({
            id: "viewer-open-in",
            accessibilityLabel: "Open in an editor",
            width: 200,
            trigger: MenuButton({ id: "viewer-open-in-trigger", label: "Open in" }),
            // The apps' own icons where read (actions/outside.js readAppIcons), as in the
            // right-click menu; Micro, which runs in a terminal tab, the terminal's.
            choices: editors.map((e) => ({
              id: e.micro ? "micro" : editorId(e),
              icon: e.micro ? "terminal" : "code",
              picture: e.micro ? undefined : appIcons()[e.bundle],
              label: e.name,
            })),
            onChoose: (id) => {
              if (id === "micro") return this.openInMicro(file.path, this.viewerEntry()?.space ?? this.viewerSpace);
              this.openInEditor(editors.find((e) => editorId(e) === id), file.path);
            },
          }),
        ),
      );
  },

  viewerView() {
    if (!this.queueJobs && (this.loadingPreviews || this.previewError)) {
      return this.previewError ? Message(this.previewError) : Loading("viewer-loading", "Loading preview");
    }
    const t = theme();
    const head = this.viewerHead();
    const inHeader = this.headerShowsTitle();
    const root = v_flex()
      .id("myazin-files-viewer")
      .relative()
      .size_full()
      .min_w(0)
      .min_h(0)
      .overflow_hidden()
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(TEXT.body);
    if (!inHeader && head)
      root.child(
        PaneBar()
          .id("viewer-bar")
          // A doc's tab already names the file: its row keeps the folder and the actions.
          .when(!this.embedded, (el) =>
            el
              .child(FileIcon({ icons: this.fileIcons, path: this.file.path, color: t.dim, t }))
              .child(div().flex_none().truncate().max_w(260).font_medium().child(head.title)))
          .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(head.detail))
          .child(this.viewerActions()),
      );
    if (this.editorError) root.child(Message(this.editorError, true));
    if (this.file && isRaster(this.file.path)) root.child(this.imageView());
    else if (this.file && isPdf(this.file.path)) root.child(this.pdfView());
    else if (this.ed && this.sideOn())
      root.child(
        // Stretched, or h_flex centres the editor and the preview to no height.
        h_flex()
          .items_stretch()
          .id("viewer-side")
          .flex_1()
          .min_h(0)
          .min_w(0)
          .child(this.editorView())
          .child(div().w(1).h_full().flex_none().bg(t.border))
          .child(this.edLanguage === "markdown" && !DRAWN.has(this.kind()) ? this.previewView() : v_flex().flex_1().min_w(0).min_h(0).child(this.drawnView())),
      );
    else if (this.ed) root.child(this.editorView());
    else if (this.problem) root.child(Message(this.problem));
    else if (this.text === undefined) root.child(head ? Loading("viewer-loading", "Loading file") : EmptyState({ id: "viewer-empty", art: RAM.looking, title: "This tab has no file" }));
    else if (this.showsDrawn()) root.child(this.drawnView());
    else if (this.showsPreview()) root.child(this.previewView());
    else if (this.previewOpening()) root.child(Loading("viewer-preview-loading", "Loading preview"));
    else if (this.gutterOn) root.child(this.linesView());
    else root.child(v_flex().flex_1().min_h(0).child(Editor.new(this.code).flex_1().min_h(0)));
    // There's no row of its own to sit in, so the actions float over the file's corner.
    // On the file's own colour, nearly opaque, so the text under it fades out without a box.
    if (inHeader)
      root.child(
        div()
          .absolute()
          .top(6)
          .right(18)
          .p(3)
          .rounded(7)
          .bg(`${t.background.slice(0, 7)}E6`)
          .child(this.viewerActions()),
      );
    return root;
  },
};
