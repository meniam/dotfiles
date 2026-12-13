import { patchParts, patches } from "../git/patch.js";
import { oid } from "../git/snapshot.js";
import { pictures, releasePictures, isPicture } from "../git/pictures.js";
// The diff: opening a file in the centre tab, reading it, and drawing it.
import { diffTabIn } from "../tabs.js";
import { div } from "gpui-kit";
import { h_flex, Scrollbar, v_virtual_list } from "gpui-base";
import { spaces, panes, readTextFile, theme, shared, setShared, run, layout } from "herdr";
import { COMMIT_SCOPES, conflictRows } from "../git/model.js";
import { WHOLE_FILE_LINES, languageOf, syntaxColors, tokenizeLine } from "../syntax.js";
import { TEXT, SIZE, codeFont, codeSize, FileIcon, Panel, PaneBar, DiffStat, Message, TextButton } from "./ui.js";
import { Loading, GIT_COLORS, fieldBorder } from "../../views/ui.js";
import { fileIcon, isLight } from "../file-icons.js";
import { panelRun } from "../../actions/open.js";

// `runs` ({ text, kind }) cut at the edges of `marks` ([from, to) character ranges), each
// piece flagged `marked` when it lies inside one.
function cutRuns(runs, marks) {
  const pieces = [];
  let at = 0;
  for (const run of runs) {
    const end = at + run.text.length;
    let from = at;
    for (const [mFrom, mTo] of marks) {
      if (mTo <= from || mFrom >= end) continue;
      if (mFrom > from) pieces.push({ ...run, text: run.text.slice(from - at, mFrom - at), marked: false });
      const to = Math.min(mTo, end);
      pieces.push({ ...run, text: run.text.slice(Math.max(mFrom, from) - at, to - at), marked: true });
      from = to;
    }
    if (from < end) pieces.push({ ...run, text: run.text.slice(from - at), marked: false });
    at = end;
  }
  return pieces;
}

// Added and removed rows on a dark theme: row fill, text colour (sign, line number), changed
// words. Read off Claude Code's diff in a terminal, the look this follows.
const DARK_DIFF = {
  "+": { color: "#58d858", background: "#022800", word: "#044700" },
  "-": { color: "#ec6363", background: "#3c0000", word: "#690000" },
};

const TAB_OPEN_TIMEOUT_MS = 1500;
const NO_PATCH = "No text diff: GitHub leaves out binary and very large files.";
// In widths of the code font's size, so a diff looks the same at any terminal size.
const CHAR_WIDTH = 0.62;
const GUTTERS = 10;
const rowHeight = () => Math.round(codeSize() * 1.5);
// How long one frame may spend colouring diff rows, in ms.
const HIGHLIGHT_MS = 8;
// A loop, not Math.max(...lengths): QuickJS takes at most 65534 arguments, and a big conflict
// has more rows than that.
const scrollWidth = (lengths) => {
  let longest = 0;
  for (const length of lengths) if (length > longest) longest = length;
  return Math.max(300, (longest * CHAR_WIDTH + GUTTERS) * codeSize());
};

export const diffMethods = {
  // A reopened tab shows the file it last showed. Never replaces a live entry,
  // which may hold a newer pick.
  restoreDiffSelection(p) {
    if (this.mode !== "diff" || !this.diffSpace) return;
    const entries = shared("myazin-git.diff-tabs") ?? {};
    if (entries[this.diffSpace]) return;
    let selection = p.selection;
    let source = p.source;
    try {
      const saved = JSON.parse(localStorage.getItem("diff.selection"));
      if (typeof saved?.path === "string" && typeof JSON.parse(saved.context)?.cwd === "string") {
        selection = saved;
        source = JSON.parse(saved.context);
      }
    } catch {
      // Missing or malformed saved state is harmless: the props still say what to show.
    }
    setShared("myazin-git.diff-tabs", { ...entries, [this.diffSpace]: { source, selection } });
  },

  // ── Opening a file in the centre ──────────────────────────────────────────

  diffTab(space = this.diffSpace) {
    return diffTabIn(space);
  },

  pick(file, scope, cx) {
    const space = spaces().find((s) => s.active);
    if (!space) return;
    const selected = {
      context: this.context,
      root: this.root,
      on: this.on,
      path: file.path,
      scope,
      at: Date.now(),
    };
    if (scope === "review" || scope === "history") {
      selected.commit = file.range;
      selected.file = file;
    }
    if (scope === "commit") {
      const { hash, short, subject } = this.selectedCommit;
      selected.commit = { hash, short, subject };
      selected.file = file;
    }
    if (scope === "committed") {
      selected.commit = { base: this.committed.base, name: this.committed.name };
      selected.file = file;
    }
    const entries = shared("myazin-git.diff-tabs") ?? {};
    const old = entries[space.id];
    const tab = this.diffTab(space.id);
    const source = JSON.parse(this.context);
    const name = file.path.split("/").pop();
    // Published before the tab opens so its copy sees the latest pick. The
    // pending time keeps rapid clicks from opening two tabs.
    setShared("myazin-git.selection", selected);
    setShared("myazin-git.diff-tabs", {
      ...entries,
      [space.id]: {
        source,
        selection: selected,
        pending: tab ? null : (old?.pending ?? Date.now()),
      },
    });
    if (tab) {
      run("tab.rename", { id: tab, name });
      panelRun("tab.select", { id: tab });
    } else if (!old?.pending || Date.now() - old.pending > TAB_OPEN_TIMEOUT_MS) {
      panelRun("tab.new", {
        space: space.id,
        name,
        mod: "myazin-files",
        props: { mode: "diff", space: space.id, source, selection: selected },
      });
    }
    cx.notify();
  },

  syncSelection(cx) {
    const entry = (shared("myazin-git.diff-tabs") ?? {})[this.diffSpace];
    const selected = entry?.selection;
    if (!selected || selected.context !== this.context) return;
    const id = JSON.stringify(selected);
    if (id === this.selection) return;
    const tab = this.diffTab();
    if (tab && entry.pending)
      setShared("myazin-git.diff-tabs", {
        ...shared("myazin-git.diff-tabs"),
        [this.diffSpace]: { ...entry, pending: null },
      });
    localStorage.setItem("diff.selection", JSON.stringify(selected));
    this.selection = id;
    this.dropPicture();
    this.noteAnchor = this.patchDoc = this.rawDiff = this.rawMode = null;
    this.hunkIndex = 0;
    this.truncated = false;
    this.awaitStatus = false;
    this.freshLines = null;
    this.conflictCount = 0;
    this.path = selected.path;
    this.scope = selected.scope;
    this.commitRef = selected.commit ?? null;
    this.commitFile = selected.file ?? null;
    this.splitOffset = 0;
    this.rows = [];
    this.pairedRows = [];
    this.note = null;
    this.diffToken++;
    this.diffLoading = false;
    // The status was read for another file (statusFor): read it for this one, then the diff.
    // A status of the whole repository (null, read for a commit) may be cut at the file limit.
    if (this.frozen()) this.stopWatching();
    if (this.root && !this.frozen() && (this.statusFor !== this.path || !this.watched)) {
      this.awaitStatus = true;
      this.diffLoading = true;
      this.refresh(cx);
    } else if (this.root) this.loadDiff(cx);
    cx.notify();
  },

  diffFile() {
    if (COMMIT_SCOPES.includes(this.scope)) return this.commitFile;
    const file = this.files.find((f) => f.path === this.path);
    if (!file) return null;
    // Git's counts for a conflict are of the markers, so they would mislead.
    if (file.conflict) return { ...file, add: 0, del: 0 };
    const stats = this.scope === "staged" ? file.stagedStats : file.unstagedStats;
    // Git counts nothing for an untracked file, so its lines come from reading it.
    return {
      ...file,
      ...stats,
      ...(file.fresh && this.freshLines ? { add: this.freshLines } : {}),
    };
  },

  // Whether diffs show the whole file around their changes. The header row toggles it for every diff tab.
  fullFile() {
    return shared("myazin-git.full-file") ?? localStorage.getItem("full-file") === "1";
  },

  toggleFullFile() {
    const full = !this.fullFile();
    localStorage.setItem("full-file", full ? "1" : "0");
    setShared("myazin-git.full-file", full);
  },

  FullFileButton() {
    return TextButton({
      id: "diff-full-file",
      label: "Full file",
      active: this.fullFile(),
      onClick: (cx) => {
        this.toggleFullFile();
        cx.notify();
      },
    });
  },

  dropPicture() {
    const old = this.picture;
    this.picture = null;
    if (old) releasePictures(old).catch(() => {});
  },

  diffArgs() {
    if (this.scope === "history" || this.scope === "review") {
      const ref = this.commitRef;
      const range = this.scope === "history" ? [ref?.parent, ref?.hash] : [ref?.from, ref?.tip];
      if (this.scope === "history" && !ref?.parent && oid(ref?.hash)) return ["show", "--format=", ref.hash];
      if (!range.every(oid)) throw Error("Invalid comparison revisions.");
      return ["diff", ...range];
    }
    if (this.scope === "commit" && !oid(this.commitRef?.hash)) throw Error("Invalid commit.");
    if (this.scope === "committed" && !oid(this.commitRef?.base)) throw Error("Invalid comparison base.");
    if (this.scope === "commit")
      return ["show", "--diff-merges=first-parent", "--format=", this.commitRef.hash];
    if (this.scope === "committed") return ["diff", this.commitRef.base, "HEAD"];
    return ["diff", ...(this.scope === "staged" ? ["--cached"] : [])];
  },

  // What to show for a conflicted file: its marked blocks, or a sentence when
  // there are none, as when one side deleted the file.
  async readConflict(path, root, on) {
    const stages = await this.git(["ls-files", "-u", "-z", "--", path], root, on);
    if (stages.code !== 0) throw Error(stages.stderr || "Cannot read the conflict");
    const present = new Set(
      stages.stdout
        .split("\0")
        .filter(Boolean)
        .map((entry) => entry.split(/\s+/)[2]),
    );
    if (!present.has("2"))
      return { message: "Conflict: deleted on your side, changed on the incoming side." };
    if (!present.has("3"))
      return { message: "Conflict: changed on your side, deleted on the incoming side." };
    const text = await readTextFile(`${root}/${path}`, { on });
    if (text === null)
      return { message: "Conflict: cannot read this file. It may be binary or too large." };
    if (text.includes("\0")) return { message: "Conflict: binary file, no text diff." };
    const rows = conflictRows(text);
    return rows
      ? { rows }
      : { message: "No conflict markers left. Stage the file to mark it resolved." };
  },

  showRows(rows, paired) {
    this.truncated = false;
    this.rows = rows;
    this.pairedRows = paired;
    const lengths = rows.map((row) => row.text.length);
    this.width = scrollWidth(lengths);
  },

  loadDiff(cx) {
    if (this.disposed || !this.root || !this.path) return;
    this.shownFull = this.fullFile();
    const { path, context, root, on, scope } = this;
    const file = this.diffFile();
    const token = ++this.diffToken;
    const stale = () => this.disposed || token !== this.diffToken || !this.isCurrent(context);
    this.note = null;
    if (!file || (scope === "staged" && !file.staged) || (scope === "unstaged" && !file.unstaged)) {
      this.dropPicture();
      this.patchDoc = this.rawDiff = null;
      this.rows = []; this.pairedRows = [];
      this.note = "This file has no changes left here.";
      this.diffLoading = this.truncated = false;
      cx.notify();
      return;
    }
    this.diffLoading = true;
    if (!this.rows.length) cx.notify();
    cx.spawn(async (cx) => {
      let changed = true;
      try {
        if (scope !== "patch" && !file.conflict && isPicture(path)) {
          const doc = await pictures(this, file, this.picture);
          if (stale()) { if (doc !== this.picture) await releasePictures(doc); return; }
          if (doc !== this.picture) { this.dropPicture(); this.picture = doc; }
          else changed = false;
          return;
        }
        let raw, lines, freshLines;
        if (scope === "patch") raw = file.patch ?? NO_PATCH;
        else if (file.fresh) {
          const fresh = await this.readFreshFile(path, root, on);
          lines = fresh.lines; freshLines = fresh.freshLines;
          raw = lines.join("\n");
        } else if (file.conflict) {
          const conflict = await this.readConflict(path, root, on);
          if (stale()) return;
          this.patchDoc = this.rawDiff = null;
          this.conflictCount = conflict.rows?.count ?? 0;
          if (conflict.rows) this.showRows(conflict.rows.inline, conflict.rows.split);
          else { this.rows = []; this.pairedRows = []; this.note = conflict.message; }
          return;
        } else {
          const [cmd,...args] = this.diffArgs();
          const options = patches(args, path, this.shownFull, this.commitRef?.before);
          options[1] = cmd;
          const result = await this.git(options,root,on);
          if (result.code !== 0) throw Error(result.stderr || "Cannot read diff.");
          raw = result.stdout;
        }
        if (stale()) return;
        const mode = JSON.stringify([this.shownFull,this.settings.limits,this.snapshot?.meta?.head,this.snapshot?.meta?.branch]);
        if (this.rawMode === mode && raw === this.rawDiff && this.patchDoc && this.freshLines === (freshLines ?? null)) {
          changed = false;
          return;
        }
        const parts = patchParts(raw);
        if (!lines) {
          const first = parts.starts[0]?.at;
          lines = first != null ? raw.slice(first).replace(/\n$/, "").split("\n",this.settings.limits.diff_lines+1)
            : [scope === "patch" ? raw : file.binary ? "Binary file changed." : "No text diff (mode, rename or submodule change)."];
        }
        const prepared = await this.prepareDiff(lines,cx,stale);
        if (!prepared || stale()) return;
        const { rows, truncated } = prepared;
        this.rawMode = mode;
        this.rawDiff = raw;
        this.freshLines = freshLines ?? null;
        this.conflictCount = 0;
        this.truncated = truncated;
        this.patchDoc = {
          rows, raw, parts, extra:new Map(), count:rows.filter(r=>r.kind==="@").length,
          snapshot:this.snapshot, editable:parts.editable && !truncated && !this.shownFull && !file.fresh && ["staged","unstaged"].includes(scope),
        };
        this.hunkIndex = 0;
        this.visiblePatch();
        this.width = scrollWidth(rows.map(r=>r.text.length));
      } catch (error) {
        if (!stale()) {
          this.rows = []; this.pairedRows = [];
          this.patchDoc = this.rawDiff = null;
          this.note = error.message;
        }
      } finally {
        if (token === this.diffToken && !this.disposed) {
          this.diffLoading = false;
          if (changed) cx.notify();
        }
      }
    });
  },

  // An untracked file has nothing to diff against, so every line is an addition.
  async readFreshFile(path, root, on) {
    const text = await readTextFile(`${root}/${path}`, { on });
    if (text === null)
      return { lines: ["Cannot preview this file: binary, too large, or unreadable."] };
    if (text.includes("\0")) return { lines: ["Binary file · no text diff"] };
    if (!text) return { lines: ["Empty new file"] };
    // Lines counted in one pass, and made only as far as the panel shows (one more marks the
    // cut): a new file of 400 000 lines made them all for 1500 on screen.
    const body = text.endsWith("\n") ? text.slice(0, -1) : text;
    let count = 1;
    for (let at = body.indexOf("\n"); at >= 0; at = body.indexOf("\n", at + 1)) count++;
    const lines = [`@@ -0,0 +1,${count} @@`];
    const keep = (this.settings?.limits?.diff_lines ?? Infinity) + 1;
    for (let from = 0; lines.length < keep && from <= body.length; ) {
      const end = body.indexOf("\n", from);
      lines.push(`+${body.slice(from, end < 0 ? body.length : end)}`);
      if (end < 0) break;
      from = end + 1;
    }
    return { freshLines: count, lines };
  },

  conflictLabel() {
    const count = this.conflictCount;
    return count ? `${count} ${count === 1 ? "conflict" : "conflicts"}` : "Conflict";
  },

  // What this diff is, for the row above it.
  head() {
    const file = this.diffFile();
    const parts = (this.path ?? "").split("/");
    const title = parts.pop() || "No file";
    const scopes = {
      staged: "Staged",
      unstaged: "Unstaged",
      committed: "Committed",
      commit: this.commitRef?.short,
      patch: this.commitRef?.short,
      history: this.commitRef?.short,
      review: this.commitRef?.short,
    };
    const scope = file?.conflict ? this.conflictLabel() : scopes[this.scope];
    const picture = this.path && fileIcon(this.fileIcons, `${this.root}/${this.path}`, { light: isLight(theme().background) });
    return {
      title,
      detail: [parts.join("/"), scope].filter(Boolean).join(" · "),
      // color: a full-colour picture, which the pane header draws untinted.
      ...(picture ? { icon: picture, color: true } : { icon: "mods/myazin-files/icons/file.svg" }),
      add: file?.add ?? 0,
      del: file?.del ?? 0,
    };
  },

  // Shown in the pane's own header when the layout uses ours, so there's one row.
  publishHead() {
    const pane = panes().find((p) => p.mod === "myazin-files" && p.tab === this.diffTab())?.pane;
    if (!pane) return;
    const head = this.head();
    const heads = shared("pane-heads") ?? {};
    if (JSON.stringify(heads[pane]) !== JSON.stringify(head))
      setShared("pane-heads", { ...heads, [pane]: head });
  },

  layoutUsesOurHeader() {
    const find = (node) =>
      node?.content?.pane?.header?.content?.mod ?? (node?.children ?? []).map(find).find(Boolean);
    return find(layout()) === "myazin-files";
  },

  renderDiff() {
    const root = Panel({ id: "myazin-git-diff", framed: false });
    const split = this.diffLayout === "split";
    if (!this.layoutUsesOurHeader()) root.child(this.renderFileRow());
    if (this.path && this.root) root.child(this.patchBar());
    if (this.scope === "review" && this.commitRef?.key) root.child(this.reviewBar());
    if (this.noteAnchor) root.child(this.noteEditor());
    if (this.error || this.note) root.child(Message(this.error || this.note, true));
    if (this.diffLoading && !this.rows.length) root.child(Loading("diff-loading", "Loading diff"));
    if (this.picture) return root.child(this.pictureView());
    if (split) root.child(this.renderColumnTitles());
    root.child(this.renderDiffRows(split));
    if (this.truncated) {
      const limit = this.settings.limits.diff_lines.toLocaleString();
      root.child(Message(`Showing the first ${limit} lines.`));
    }
    return root;
  },

  // For a layout that uses Herdr's own pane header.
  renderFileRow() {
    const t = theme();
    const head = this.head();
    return PaneBar()
      .child(FileIcon({ icons: this.path && this.fileIcons, path: `${this.root}/${this.path}`, color: t.dim, t }))
      .child(div().flex_none().truncate().max_w(260).font_medium().child(head.title))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(head.detail))
      .child(DiffStat(head))
      .child(this.FullFileButton());
  },

  renderColumnTitles() {
    const t = theme();
    const conflict = Boolean(this.diffFile()?.conflict);
    return h_flex()
      .h(SIZE.row)
      .flex_none()
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .text_size(TEXT.caption)
      .text_color(t.muted)
      .child(
        div()
          .flex_1()
          .px(12)
          .child(conflict ? "Yours" : "Before"),
      )
      .child(
        div()
          .flex_1()
          .h_full()
          .flex()
          .items_center()
          .px(12)
          .border_l(1)
          .border_color(t.border)
          .child(conflict ? "Incoming" : "After"),
      );
  },

  renderDiffRows(split) {
    const rows = split ? (this.pairedRows ?? []) : this.rows;
    const listId = `diff-${this.context}-${this.path}-${this.scope}-${this.diffLayout}`;
    const list = v_virtual_list(
      listId,
      rows.length,
      rowHeight(),
      (i) => String(i),
      (range) => {
        // The rows on screen are one frame: they share one colouring budget (frameDeadline).
        this.syntaxSlice = null;
        return rows.slice(range.start, range.end).map((row) => (split ? this.splitRow(row) : this.inlineRow(row)));
      },
    ).track_scroll(this.diffScroll).size_full().on_item_click((key, cx) => {
      if (rows === (split ? this.pairedRows : this.rows)) this.clickDiff(rows[Number(key)],cx);
    });
    return div()
      .flex_1()
      .min_h(0)
      .relative()
      .font_family(codeFont())
      .text_size(codeSize())
      .on_mouse_down("left", e => { this.rightSide = e.local_position?.x > e.bounds?.width / 2; })
      .child(split ? this.scrollsTogether(list) : this.scrollsSideways(list))
      .child(Scrollbar.vertical(listId).viewport_from_layout().absolute().inset_0());
  },

  // Side by side moves both columns with one offset, keeping the line numbers still.
  scrollsTogether(list) {
    return div().size_full().child(list).on_scroll_wheel((e, cx) => {
      const delta = e.delta.x || (e.modifiers?.shift ? e.delta.y : 0);
      if (!delta) return;
      const furthest = Math.max(0, (this.width || 300) - 160);
      this.splitOffset = Math.max(0, Math.min(furthest, this.splitOffset - delta));
      cx.stop_propagation();
      cx.notify();
    });
  },

  scrollsSideways(list) {
    return div()
      .id("diff-x")
      .size_full()
      .overflow_x_scrollbar()
      .child(
        div()
          .w_full()
          .min_w(this.width || 300)
          .h_full()
          .child(list),
      );
  },

  // The text colour and background of a row, by what kind of line it is.
  rowLook(kind) {
    const t = theme();
    const tinted = (color, alpha = "26") => ({ color, background: `${color}${alpha}` });
    // Added and removed: a saturated fill, the same colour for the sign and the line number,
    // and a brighter one under the words that changed (row.marks, markWords in git/model.js).
    // On a dark theme the fills are solid, since the theme's colours at a low alpha went
    // brown and dull on the panel's background; a light theme tints the Git colours instead.
    if (kind === "+" || kind === "-") {
      if (!isLight(t.background)) return DARK_DIFF[kind];
      const base = kind === "+" ? GIT_COLORS.added : GIT_COLORS.deleted;
      return { color: base, background: `${base}33`, word: `${base}66` };
    }
    if (kind === "incoming") return tinted(t.ansi2);
    if (kind === "yours") return tinted(t.accent);
    if (kind === "base") return { color: t.dim, background: null };
    if (kind === "marker") return { color: t.foreground, background: t.raised };
    return { color: t.foreground, background: null };
  },

  inlineRow(row) {
    const t = theme();
    if (row.kind === "@")
      return div().h(rowHeight()).px(12).w_full().bg(t.raised).text_color(fieldBorder(t, true)).child(row.kind === "@" && row.hunk === this.hunkIndex ? "› " + row.text : row.text);
    const { color, background } = this.rowLook(row.kind);
    const gutter = (value) =>
      div()
        .w(codeSize() * 3.5)
        .flex_none()
        .text_right()
        .text_color(row.kind === "+" || row.kind === "-" ? color : t.dim)
        .child(value === undefined ? "" : String(value));
    const sign = row.kind === "+" || row.kind === "-" ? row.kind : "";
    return h_flex()
      .h(rowHeight())
      .w_full()
      .gap(8)
      .items_center()
      .when(Boolean(background), (el) => el.bg(background))
      .when(!this.conflictCount, (el) => el.child(gutter(row.old)))
      .child(gutter(row.next))
      .child(div().w(codeSize()).flex_none().text_color(color).child(sign))
      .child(div().flex_1().min_w(0).whitespace_nowrap().child(this.codeText(row, color)));
  },

  // Worked out once per diff, since rows are drawn on every scroll. The old and new sides
  // each carry their own open comment or string, and a hunk header starts both afresh. A
  // huge diff, or one the lexer fails on, is left to `runsOf`, a row at a time.
  // Starts colouring a new set of rows. The rows are tokenized in order, carrying the lexer's
  // state from line to line, but only as far as the screen needs and a few milliseconds a
  // frame allow (highlightTo): all of five thousand rows at once took a whole frame and more.
  highlightRows() {
    this.syntaxFor = this.rows;
    this.syntaxRuns = new Map();
    // Rows coloured on their own (runsOf), by the row object: weak, so a conflict's paired
    // copies go with the pairs.
    this.syntaxAlone = new WeakMap();
    this.syntaxIndex = new Map();
    this.rows.forEach((row, i) => this.syntaxIndex.set(row, i));
    this.syntaxAt = this.rows.length <= WHOLE_FILE_LINES ? 0 : this.rows.length;
    this.syntaxState = { before: null, after: null };
  },

  highlightTo(index) {
    const language = languageOf(this.path);
    const state = this.syntaxState;
    const deadline = this.frameDeadline();
    try {
      while (this.syntaxAt <= index && this.syntaxAt < this.rows.length) {
        if (Date.now() > deadline) return;
        const row = this.rows[this.syntaxAt++];
        if (row.kind === "@" || row.kind === "marker") {
          state.before = state.after = null;
          continue;
        }
        if (!["+", "-", " ", "yours", "incoming"].includes(row.kind)) continue;
        const result = tokenizeLine(row.text ?? "", language, row.kind === "-" ? state.before : state.after);
        this.syntaxRuns.set(row, result.runs);
        if (row.kind === "-") state.before = result.state;
        else if (row.kind === " ") state.before = state.after = result.state;
        else state.after = result.state;
      }
    } catch {
      this.syntaxRuns.clear();
      this.syntaxAt = this.rows.length;
    }
  },

  // When this frame's colouring has to stop: one budget for all its rows, set by the first
  // that asks (renderDiffRows starts each frame afresh).
  frameDeadline() {
    this.syntaxSlice ??= { deadline: Date.now() + HIGHLIGHT_MS };
    return this.syntaxSlice.deadline;
  },

  // A row the colouring hasn't reached in this frame's time shows plain, and the panel's poll
  // (follow) redraws while it catches up. Rows it never reaches, a conflict's side-by-side
  // copies or a diff too long to colour in order, are coloured alone while the frame has time.
  runsOf(row) {
    if (["@", "marker", "base", ""].includes(row.kind)) return null;
    if (this.syntaxFor !== this.rows) this.highlightRows();
    const index = this.syntaxIndex.get(row);
    if (index !== undefined && index >= this.syntaxAt) this.highlightTo(index);
    const runs = this.syntaxRuns.get(row);
    if (runs) return runs;
    if (index !== undefined && index >= this.syntaxAt && this.syntaxAt < this.rows.length) {
      this.syntaxBehind = true;
      return null;
    }
    // Coloured alone once and kept: a later frame takes up the rows this one had no time for.
    const kept = this.syntaxAlone.get(row);
    if (kept) return kept;
    if (Date.now() > this.frameDeadline()) {
      this.syntaxBehind = true;
      return null;
    }
    let alone;
    try {
      alone = tokenizeLine(row.text ?? "", languageOf(this.path)).runs;
    } catch {
      alone = [{ text: row.text ?? "", kind: null }];
    }
    this.syntaxAlone.set(row, alone);
    return alone;
  },

  // Text that isn't a token takes the theme's own colour on a change: the background and
  // the sign already say it was added or removed.
  codeText(row, color) {
    const runs = row ? this.runsOf(row) : null;
    const marks = row?.marks;
    if (!runs && !marks) return div().text_color(color).child(row?.text || " ");
    const t = theme();
    const colors = syntaxColors(t);
    const word = marks ? this.rowLook(row.kind).word : null;
    const pieces = marks ? cutRuns(runs ?? [{ text: row.text ?? "", kind: null }], marks) : runs;
    return h_flex().children(
      pieces.map((run) =>
        div()
          .flex_none()
          .whitespace_nowrap()
          .text_color(runs ? colors[run.kind] ?? t.foreground : color)
          .when(Boolean(run.marked && word), (el) => el.bg(word))
          .child(run.text || " "),
      ),
    );
  },

  splitRow(row) {
    const t = theme();
    if (row.kind !== "pair")
      return div()
        .h(rowHeight())
        .px(12)
        .w_full()
        .bg(t.raised)
        .text_color(row.kind === "@" ? fieldBorder(t, true) : t.dim)
        .truncate()
        .child(row.kind === "@" && row.hunk === this.hunkIndex ? "› " + row.text : row.text);
    const side = (entry, line, right) => {
      const { color, background } = this.rowLook(entry?.kind);
      const sign = entry?.kind === "+" || entry?.kind === "-" ? entry.kind : "";
      return h_flex()
        .flex_1()
        .min_w(0)
        .h_full()
        .gap(6)
        .items_center()
        .overflow_hidden()
        .when(right, (el) => el.border_l(1).border_color(t.border))
        .when(Boolean(background), (el) => el.bg(background))
        .when(!entry, (el) => el.bg(t.raised))
        .child(
          div()
            .w(codeSize() * 3.5)
            .flex_none()
            .text_right()
            .text_color(sign ? color : t.dim)
            .child(entry ? String(line ?? "") : ""),
        )
        .child(div().w(codeSize()).flex_none().text_color(color).child(sign))
        .child(
          div()
            .flex_1()
            .min_w(0)
            .overflow_hidden()
            .child(
              div()
                .w(this.width || 300)
                .flex_none()
                .ml(-this.splitOffset)
                .whitespace_nowrap()
                .child(this.codeText(entry, color)),
            ),
        );
    };
    return h_flex()
      .h(rowHeight())
      .w_full()
      .child(side(row.left, row.left?.old, false))
      .child(side(row.right, row.right?.next, true));
  },
};
