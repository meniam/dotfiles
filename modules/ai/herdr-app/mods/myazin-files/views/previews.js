// What a viewer shows for files that read better drawn than as text:
//   CSV and TSV   a virtual table: sticky header, row numbers, columns that resize by
//                 their header's edge (a double click fits one), a delimiter to choose
//   pictures      zoom and pan: Fit, 1:1, the wheel with Cmd or Ctrl (or a pinch) zooms
//                 at the pointer, the wheel or a drag pans, a double click swaps Fit and 1:1
//   SVG           a sanitized copy (files/svg.js) as a picture, or its source
//   PDF           one page at a time, drawn into the cache by files/pdf.py
//   HTML          static Markdown (files/html.js) in the Markdown preview, or its source;
//                 the page itself opens in the browser only from "Open in browser"
// Beside the editor (the tab's `side`), CSV, SVG and HTML preview the unsaved text, as
// Markdown does. Parsing and sanitizing run in budgeted steps between frames (queueJobs),
// and a result is kept until its input changes.
import { div, image } from "gpui-kit";
import { h_flex, v_flex, Scrollbar, v_virtual_list } from "gpui-base";
import { appHome, exec, settings, theme } from "herdr";
import { remoteMedia } from "../files/remote-media.js";
import { mkdir, readFile, writeFile, unlink } from "fs/promises";
import { createHash } from "crypto";
import { DELIMITER_NAMES, TABLE_STEP, TableParse, cellText, clampWidth, columnWidths, delimiterFor, sniffDelimiter, visibleColumns } from "../files/table.js";
import { SvgSanitize } from "../files/svg.js";
import { HtmlPreview } from "../files/html.js";
import { actualView, clampView, fitView, panBy, percent, rasterSize, zoomAt, STEP } from "../files/picture.js";
import { Loading, Message, TEXT, TextButton, activeFill, codeFont, codeSize } from "./ui.js";

const CACHE = "mods/myazin-files/.cache";
const absolute = (copy) => `${appHome()}/${copy}`;
const zoom = () => settings().zoom || 1;
const rowHeight = () => Math.round(codeSize() * 1.6);
// A job's share of one tick, and the pause between ticks.
const JOB_MS = 8;
const JOB_TICK_MS = 16;
// How far past the visible columns cells are drawn, so a sideways scroll rarely shows a gap
// before the next check (syncViewer, every 300 ms) draws the new ones.
const COLUMN_MARGIN = 800;
// A picture larger than this isn't read just to learn its size: it's shown fitted.
const MEASURE_MAX_BYTES = 32 * 1024 * 1024;
const PDF_WIDTH = 1600;
const PDF_KEEP = 4;
const PDF_MAX_BYTES = 200 * 1024 * 1024;

export const previewMethods = {
  // ---- jobs: parsing in steps between frames ----

  // The job in `slot` for `input` (compared by value), made by `make` when it's new.
  job(slot, input, key, make, onDone) {
    this.jobs ??= {};
    const job = this.jobs[slot];
    if (job && job.input === input && job.key === key) return job;
    const work = make();
    const next = { input, key, work, done: false, onDone };
    this.jobs[slot] = next;
    this.jobsWanted = true;
    return next;
  },

  dropJobs() {
    this.jobs = null;
  },

  // Called after each render (main.js): starts the steps for jobs a render asked for.
  queueJobs(cx) {
    if (!this.jobsWanted || this.jobsQueued) return;
    this.jobsWanted = false;
    if (!Object.values(this.jobs ?? {}).some((job) => !job.done)) return;
    this.jobsQueued = true;
    cx.timer.after(0, (cx) => this.runJobs(cx));
  },

  runJobs(cx) {
    this.jobsQueued = false;
    if (this.closed || !this.jobs) return;
    const until = Date.now() + JOB_MS;
    let stepped = false;
    for (const job of Object.values(this.jobs)) {
      if (job.done) continue;
      if (stepped && Date.now() >= until) break;
      // A table step is a number of characters (TABLE_STEP, about 7 ms in Herdr); the rest
      // take what's left of the tick.
      job.done = job.work instanceof TableParse ? job.work.step(TABLE_STEP) : job.work.step(Math.max(1, until - Date.now()));
      stepped = true;
      if (job.done) job.onDone?.(job, cx);
    }
    if (stepped) cx.notify();
    if (Object.values(this.jobs).some((job) => !job.done)) {
      this.jobsQueued = true;
      cx.timer.after(JOB_TICK_MS, (cx) => this.runJobs(cx));
    }
  },

  // ---- the text a drawn view shows ----

  // The file as read (whole, up to Herdr's 1 MiB), or beside the editor its unsaved text.
  drawnSource() {
    if (this.sideOn()) return this.previewSnapshot();
    return this.raw ?? this.text ?? "";
  },

  // ---- CSV and TSV ----

  tableOptions() {
    const key = `${this.file?.on ?? ""}\n${this.file?.path ?? ""}`;
    if (this.tableKey !== key) {
      this.tableKey = key;
      this.tableOpts = { delimiter: null, header: true, widths: [] };
      this.tableSelected = null;
    }
    return this.tableOpts;
  },

  tableDelimiter(text) {
    const opts = this.tableOptions();
    if (opts.delimiter) return opts.delimiter;
    const given = delimiterFor(this.file.path);
    if (given) return given;
    if (this.sniffText !== text) {
      this.sniffText = text;
      this.sniffed = sniffDelimiter(text);
    }
    return this.sniffed;
  },

  tableParse(text) {
    const delimiter = this.tableDelimiter(text);
    return this.job("table", text, delimiter, () => new TableParse(text, delimiter)).work;
  },

  // Each column's width: chosen ones kept, new columns sized from their first cells.
  tableWidths(parse, charW) {
    const opts = this.tableOptions();
    if (opts.widths.length < parse.columns && parse.rows.length) {
      const guess = columnWidths(parse.rows, parse.columns, charW);
      for (let c = opts.widths.length; c < parse.columns; c++) opts.widths[c] = guess[c];
    }
    return opts.widths.length > parse.columns ? opts.widths.slice(0, parse.columns) : opts.widths;
  },

  // Which columns are drawn now, from the sideways scroll: redrawn when that changes.
  tableColumns(widths, lead) {
    const x = Math.abs(this.tableX?.offset?.().x ?? 0);
    const width = this.tableBox?.width ?? 1600;
    return visibleColumns(widths, lead, x - COLUMN_MARGIN, x + width + COLUMN_MARGIN);
  },

  // syncViewer's check: the sideways scroll moved the drawn columns.
  followTable(cx) {
    const shown = this.tableShown;
    if (!shown) return;
    const { from, to } = this.tableColumns(shown.widths, shown.lead);
    if (from !== shown.from || to !== shown.to) cx.notify();
  },

  tableView(text, id = "viewer-table") {
    const t = theme();
    const parse = this.tableParse(text);
    const opts = this.tableOptions();
    const charW = codeSize() * 0.62;
    const height = rowHeight();
    const rows = parse.rows;
    const header = opts.header && rows.length > 0;
    const first = header ? 1 : 0;
    const count = Math.max(0, rows.length - first);
    const widths = this.tableWidths(parse, charW);
    const lead = Math.ceil((String(Math.max(count, 1)).length + 2) * charW);
    const left = [lead];
    for (let c = 0; c < widths.length; c++) left.push(left[c] + widths[c]);
    const total = left[widths.length];
    const { from, to } = this.tableColumns(widths, lead);
    this.tableShown = { widths, lead, from, to };
    const cells = (row, bold) =>
      [div().flex_none().w(left[from] - lead)].concat(
        widths.slice(from, to).map((width, i) =>
          div()
            .flex_none()
            .w(width)
            .px(6)
            .truncate()
            .whitespace_nowrap()
            .when(bold, (el) => el.font_medium())
            .child(cellText(row[from + i] ?? "")),
        ),
      );
    const delimiter = parse.delimiter;
    const listId = `${id}-rows-${this.viewerId}`;
    const list = v_virtual_list(listId, count, height, (i) => `r${i}`, (range) =>
      rows.slice(first + range.start, first + range.end).map((row, n) => {
        const index = range.start + n;
        return h_flex()
          .id(`${id}-r${index}`)
          .h(height)
          .w(total)
          .items_center()
          .border_b_1()
          .border_color(t.border)
          .when(this.tableSelected === index, (el) => el.bg(activeFill(t)))
          .child(div().flex_none().w(lead).pr(6).text_right().text_color(t.dim).child(String(index + 1)))
          .children(cells(row, false));
      }),
    )
      .on_item_click((key, cx) => {
        const index = Number(key.slice(1));
        this.tableSelected = this.tableSelected === index ? null : index;
        cx.notify();
      })
      .flex_1()
      .min_h(0)
      .w(total);
    const headerRow = header
      ? h_flex()
          .id(`${id}-head`)
          .flex_none()
          .h(height + 4)
          .w(total)
          .items_center()
          .bg(t.surface ?? t.background)
          .border_b_1()
          .border_color(t.dim)
          .child(div().flex_none().w(lead))
          .child(div().flex_none().w(left[from] - lead))
          .children(
            widths.slice(from, to).map((width, i) =>
              div()
                .id(`${id}-h${from + i}`)
                .relative()
                .flex_none()
                .w(width)
                .h_full()
                .flex()
                .items_center()
                .child(div().px(6).truncate().whitespace_nowrap().font_medium().child(cellText(rows[0][from + i] ?? "")))
                .child(
                  div()
                    .id(`${id}-edge${from + i}`)
                    .absolute()
                    .top(0)
                    .right(0)
                    .w(7)
                    .h_full()
                    .cursor_col_resize()
                    .hover((s) => s.bg(t.border))
                    .on_mouse_down("left", (event, cx) => this.tableResizeStart(from + i, event, cx)),
                ),
            ),
          )
      : null;
    const notes = [
      `${count} rows × ${parse.columns} columns`,
      parse.done ? null : "reading…",
      parse.truncated ? "cut short: the table view has limits, Source shows all" : null,
      parse.broken ? "a quote never closes" : null,
      this.raw === undefined && this.text?.endsWith("… (file truncated)") ? "file cut short" : null,
    ].filter(Boolean);
    const choose = (value, label) =>
      TextButton({
        id: `${id}-delim-${label}`,
        label,
        active: (opts.delimiter ?? null) === value,
        onClick: (cx) => {
          opts.delimiter = value;
          opts.widths = [];
          cx.notify();
        },
      });
    return v_flex()
      .id(id)
      .flex_1()
      .min_h(0)
      .min_w(0)
      .child(
        h_flex()
          .id(`${id}-bar`)
          .flex_none()
          .h(30)
          .px(8)
          .gap(4)
          .items_center()
          .border_b_1()
          .border_color(t.border)
          .text_size(TEXT.caption)
          .text_color(t.dim)
          .child(div().flex_none().pr(2).child("Delimiter"))
          .child(choose(null, `Auto (${DELIMITER_NAMES[delimiter] ?? "?"})`))
          .children(Object.entries(DELIMITER_NAMES).map(([value, label]) => choose(value, label)))
          .child(div().w(8).flex_none())
          .child(TextButton({ id: `${id}-header`, label: "Header row", active: opts.header, onClick: (cx) => {
            opts.header = !opts.header;
            this.tableSelected = null;
            cx.notify();
          } }))
          .child(div().flex_1().min_w(0).truncate().text_right().child(notes.join(" · "))),
      )
      .child(
        div()
          .id(`${id}-body`)
          .flex_1()
          .min_h(0)
          .relative()
          .font_family(codeFont())
          .text_size(codeSize())
          .on_size_change((size, cx) => {
            const width = size.width / zoom();
            if (Math.abs(width - (this.tableBox?.width ?? 0)) < 1) return;
            this.tableBox = { width };
            cx.notify();
          })
          .on_scroll_wheel((event, cx) => {
            if (event.delta?.x) this.followTable(cx);
          })
          .on_window_mouse_move((event, cx) => this.tableResizeMove(event, cx))
          .on_window_mouse_up("left", () => (this.tableDrag = null))
          .child(
            div()
              .id(`${id}-x`)
              .size_full()
              .overflow_x_scrollbar()
              .when(Boolean(this.tableX), (el) => el.track_scroll(this.tableX))
              .child(v_flex().w(total).h_full().when(Boolean(headerRow), (el) => el.child(headerRow)).child(list)),
          )
          .child(Scrollbar.vertical(listId).viewport_from_layout().absolute().inset_0()),
      )
      .when(count === 0 && parse.done, (el) => el.child(Message("No rows.")));
  },

  tableResizeStart(column, event, cx) {
    cx.stop_propagation();
    const opts = this.tableOptions();
    if (event.click_count >= 2) {
      // A double click on the edge fits the column to its cells.
      const parse = this.jobs?.table?.work;
      if (parse) opts.widths[column] = columnWidths(parse.rows.map((row) => [row[column] ?? ""]), 1, codeSize() * 0.62, 2000)[0];
      this.tableDrag = null;
      cx.notify();
      return;
    }
    this.tableDrag = { column, x: event.position.x / zoom(), width: opts.widths[column] ?? 120 };
  },

  tableResizeMove(event, cx) {
    const drag = this.tableDrag;
    if (!drag) return;
    if (event.pressed_button !== "left") {
      this.tableDrag = null;
      return;
    }
    const opts = this.tableOptions();
    const width = clampWidth(drag.width + event.position.x / zoom() - drag.x);
    if (opts.widths[drag.column] === width) return;
    opts.widths[drag.column] = width;
    cx.notify();
  },

  // ---- pictures: zoom and pan ----

  // The view of `subject` (a file, a page), kept until the subject changes.
  pictureState(subject) {
    if (this.picFor !== subject) {
      this.picFor = subject;
      this.picView = null;
      this.picDrag = null;
    }
    return this;
  },

  // The picture at `path` (under Herdr's folder), `size` its natural pixels or null.
  pictureView(id, path, size, subject = path) {
    this.pictureState(subject);
    const box = this.picBox;
    this.picSize = size;
    if (size && box) this.picView = !this.picView || this.picView.fit ? fitView(size, box) : clampView(this.picView, size, box);
    const view = size && box ? this.picView : null;
    const z = () => zoom();
    const local = (event) => (event.local_position ? { x: event.local_position.x / z(), y: event.local_position.y / z() } : { x: box.width / 2, y: box.height / 2 });
    return div()
      .id(id)
      .flex_1()
      .min_h(0)
      .min_w(0)
      .relative()
      .overflow_hidden()
      .on_size_change((next, cx) => {
        const b = { width: next.width / z(), height: next.height / z() };
        if (Math.abs(b.width - (this.picBox?.width ?? 0)) < 1 && Math.abs(b.height - (this.picBox?.height ?? 0)) < 1) return;
        this.picBox = b;
        cx.notify();
      })
      .when(Boolean(view), (el) =>
        el
          .on_scroll_wheel((event, cx) => {
            if (!this.picView || !this.picBox) return;
            const lines = event.delta_lines;
            const dx = lines ? lines.x * 20 : event.delta.x / z();
            const dy = lines ? lines.y * 20 : event.delta.y / z();
            const m = event.modifiers ?? {};
            this.picView = m.platform || m.control
              ? zoomAt(this.picView, this.picView.scale * Math.exp(dy * 0.01), local(event), size, this.picBox)
              : panBy(this.picView, dx, dy, size, this.picBox);
            cx.stop_propagation();
            cx.notify();
          })
          .on_pinch((event, cx) => {
            if (!this.picView || !this.picBox) return;
            this.picView = zoomAt(this.picView, this.picView.scale * (1 + event.delta), local(event), size, this.picBox);
            cx.notify();
          })
          .on_mouse_down("left", (event, cx) => {
            this.codeFocus?.focus();
            if (!this.picView || !this.picBox) return;
            if (event.click_count === 2) {
              this.picView = this.picView.fit || Math.abs(this.picView.scale - 1) > 0.001 ? actualView(this.picView, size, this.picBox) : fitView(size, this.picBox);
              this.picDrag = null;
              cx.notify();
              return;
            }
            this.picDrag = { x: event.position.x / z(), y: event.position.y / z(), vx: this.picView.x, vy: this.picView.y };
          })
          .on_window_mouse_move((event, cx) => {
            const drag = this.picDrag;
            if (!drag || !this.picView || !this.picBox) return;
            if (event.pressed_button !== "left") {
              this.picDrag = null;
              return;
            }
            this.picView = clampView({ ...this.picView, x: drag.vx + event.position.x / z() - drag.x, y: drag.vy + event.position.y / z() - drag.y, fit: false }, size, this.picBox);
            cx.notify();
          })
          .on_window_mouse_up("left", () => (this.picDrag = null))
          .when(view.scale * size.width > box.width || view.scale * size.height > box.height, (el) => (this.picDrag ? el.cursor_grabbing() : el.cursor_grab())),
      )
      .child(
        view
          ? image(path).absolute().left(view.x).top(view.y).w(size.width * view.scale).h(size.height * view.scale)
          : h_flex().size_full().p(16).child(image(path).flex_1().min_w(0).h_full()),
      );
  },

  // Fit, 1:1, smaller and larger, for the picture on show; null when there's none.
  pictureActions(prefix = "viewer-pic") {
    if (!this.picView || !this.picSize || !this.picBox) return null;
    const size = this.picSize;
    const box = this.picBox;
    const set = (make) => (cx) => {
      if (!this.picView) return;
      this.picView = make(this.picView);
      cx.notify();
    };
    const center = { x: box.width / 2, y: box.height / 2 };
    return h_flex()
      .id(`${prefix}-zoom`)
      .gap(2)
      .items_center()
      .child(TextButton({ id: `${prefix}-out`, label: "−", onClick: set((v) => zoomAt(v, v.scale / STEP, center, size, box)) }))
      .child(div().flex_none().w(42).text_center().text_size(TEXT.caption).text_color(theme().dim).child(percent(this.picView.scale)))
      .child(TextButton({ id: `${prefix}-in`, label: "+", onClick: set((v) => zoomAt(v, v.scale * STEP, center, size, box)) }))
      .child(TextButton({ id: `${prefix}-fit`, label: "Fit", active: this.picView.fit, onClick: set(() => fitView(size, box)) }))
      .child(TextButton({ id: `${prefix}-actual`, label: "1:1", active: !this.picView.fit && Math.abs(this.picView.scale - 1) < 0.001, onClick: set((v) => actualView(v, size, box)) }));
  },

  async remoteCopy(file) {
    const old = this.remotePreview;
    const next = await remoteMedia({ exec, writeFile, unlink }, file, this.viewerId, absolute(CACHE), old);
    const copy = CACHE + "/" + next.name;
    if (this.closed || this.file !== file) {
      await this.releaseCopies([copy]);
      return null;
    }
    this.keepCopy(copy);
    this.remotePreview = next;
    if (old && old.name !== next.name) await this.releaseCopies([CACHE + "/" + old.name]);
    return copy;
  },

  readRemoteImage(cx) {
    const file = this.file;
    this.imageReading = file;
    cx.spawn(async (cx) => {
      try {
        const copy = await this.remoteCopy(file);
        if (!copy || this.closed || this.file !== file) return;
        if (this.imageShown !== copy || this.problem) {
          this.imageShown = copy;
          this.imageSize = { copy, size: this.remotePreview.size };
          this.problem = null;
          cx.notify();
        }
      } catch (e) {
        if (!this.closed && this.file === file) {
          this.problem = e.message;
          cx.notify();
        }
      } finally {
        this.imageReading = null;
        if (this.closed) this.releaseCacheOwner();
      }
    });
  },

  // A raster picture's natural size, read from its cached copy once per copy.
  async measureImage(copy) {
    if (!copy || this.imageSize?.copy === copy) return;
    let size = null;
    try {
      const counted = await exec("wc", ["-c", absolute(copy)], { timeout: 5000 });
      const bytes = Number.parseInt(counted.stdout, 10);
      if (counted.code === 0 && bytes > 0 && bytes <= MEASURE_MAX_BYTES) size = rasterSize(await readFile(absolute(copy)));
    } catch {
      size = null;
    }
    this.imageSize = { copy, size };
  },

  // ---- copies this tab made for previews (SVG, PDF pages) ----

  keepCopy(copy) {
    (this.previewCopies ??= new Set()).add(copy);
  },

  async releaseCopies(copies) {
    const gone = copies.filter(Boolean);
    if (!gone.length) return;
    for (const copy of gone) this.previewCopies?.delete(copy);
    if (!(await this.dropCopies(gone))) this.queueCleanup(gone);
  },

  // ---- SVG ----

  // The sanitized copy of `text`: { copy, width, height }, { problem }, or null while it's made.
  // While a new copy is made (typing beside the editor), the last one stays on show.
  svgPreview(text) {
    const job = this.job("svg", text, this.file?.path ?? "", () => new SvgSanitize(text), (done, cx) => this.publishSvg(done, cx));
    const last = this.svgLast?.path === this.file?.path ? this.svgLast.shown : null;
    if (!job.done) return last;
    const result = job.work.result();
    if (result.problem) return { problem: result.problem };
    if (job.failed) return { problem: job.failed };
    if (!job.copy) return last;
    const shown = { copy: job.copy, width: result.width, height: result.height };
    this.svgLast = { path: this.file.path, shown };
    return shown;
  },

  publishSvg(job, cx) {
    const result = job.work.result();
    if (result.problem || !this.viewerId) return;
    cx.spawn(async (cx) => {
      try {
        const digest = createHash("sha256").update(result.svg).digest("hex").slice(0, 16);
        const name = `${this.viewerId}-s0-${digest}-${result.svg.length}.svg`;
        const copy = `${CACHE}/${name}`;
        if (!this.previewCopies?.has(copy)) {
          await mkdir(absolute(CACHE), { recursive: true });
          await writeFile(absolute(copy), result.svg);
          this.keepCopy(copy);
        }
        const old = this.svgCopy;
        job.copy = copy;
        this.svgCopy = copy;
        if (old && old !== copy) await this.releaseCopies([old]);
      } catch (error) {
        job.failed = `The preview couldn't be written: ${error?.message ?? error}`;
      }
      if (!this.closed) cx.notify();
    });
  },

  svgView(text) {
    const shown = this.svgPreview(text);
    if (!shown) return Loading("viewer-svg-loading", "Preparing preview");
    if (shown.problem) return Message(shown.problem);
    return this.pictureView("viewer-svg", shown.copy, { width: shown.width, height: shown.height }, `svg:${this.file.path}`);
  },

  // ---- HTML ----

  // The page as Markdown for previewView, or null while it's converted.
  htmlMarkdown(source) {
    const job = this.job("html", source, "", () => new HtmlPreview(source));
    if (!job.done) return null;
    if (job.markdown === undefined) {
      const { markdown, stopped, truncated } = job.work.result();
      const note = stopped ?? (truncated ? "The preview stops here; Source shows the rest." : null);
      job.markdown = note ? `${markdown}\n\n---\n\n*${note}*` : markdown;
    }
    return job.markdown;
  },

  // ---- PDF ----

  pdfState() {
    const file = this.file;
    if (this.pdf?.file !== file) {
      const old = this.pdf;
      this.pdf = { file, page: 1, pages: null, pagesShown: new Map(), problem: null, busy: false, stamp: null };
      if (old) this.releaseCopies([...old.pagesShown.values()].map((p) => p.copy));
    }
    return this.pdf;
  },

  // Draws the page asked for when it isn't drawn yet or the file changed.
  readPdf(cx) {
    if (this.closed) return;
    const state = this.pdfState();
    const file = state.file;
    if (state.busy) return;
    state.busy = true;
    cx.spawn(async (cx) => {
      try {
        let source = file.path;
        let stamp;
        if (file.on) {
          const copy = await this.remoteCopy(file);
          if (!copy || this.closed || this.pdf !== state) return;
          source = absolute(copy);
          stamp = copy;
        } else {
          const stat = await exec("sh", ["-c", 'stat -c "%Y %s" -- "$1" 2>/dev/null || stat -f "%m %z" -- "$1"', "pdf-stat", file.path], { timeout: 5000 }).catch(() => null);
          stamp = stat?.code === 0 ? stat.stdout.trim() : null;
          if (this.pdf !== state) return;
          if (!stamp) {
            state.problem = `This file is no longer available: ${file.path}`;
            return;
          }
          if (Number(stamp.split(" ")[1]) > PDF_MAX_BYTES) {
            state.problem = "This PDF is too large to show here.";
            return;
          }
        }
        state.problem = null;
        if (stamp !== state.stamp) {
          const old = [...state.pagesShown.values()].map((p) => p.copy);
          state.pagesShown.clear();
          state.stamp = stamp;
          if (old.length) await this.releaseCopies(old);
        }
        const page = state.page;
        if (state.pagesShown.has(page)) return;
        const script = `${appHome()}/mods/myazin-files/files/pdf.py`;
        const result = await exec("python3", ["-I", "-B", "-S", script, absolute(CACHE), this.viewerId, source, String(page), String(PDF_WIDTH)], { timeout: 45000 }).catch(() => null);
        let out = null;
        try {
          if (result?.code === 0) out = JSON.parse(result.stdout);
        } catch {
          out = null;
        }
        const name = typeof out?.name === "string" && /^[A-Za-z0-9_-]+\.png$/.test(out.name) ? out.name : null;
        if (!name) {
          if (this.pdf === state) state.problem = `This PDF can't be shown${result?.stderr ? `: ${result.stderr.trim().split("\n").pop().slice(0, 160)}` : "."}`;
          return;
        }
        const copy = `${CACHE}/${name}`;
        this.keepCopy(copy);
        if (this.pdf !== state || this.closed) return this.releaseCopies([copy]);
        state.problem = null;
        state.pages = Number(out.pages) || state.pages;
        state.pagesShown.set(Number(out.page) || page, { copy, width: Number(out.width) || 0, height: Number(out.height) || 0 });
        // A few pages stay drawn for going back and forth; older ones go.
        const keys = [...state.pagesShown.keys()];
        const drop = keys.filter((p) => p !== state.page).slice(0, Math.max(0, keys.length - PDF_KEEP));
        const gone = drop.map((p) => state.pagesShown.get(p).copy);
        for (const p of drop) state.pagesShown.delete(p);
        if (gone.length) await this.releaseCopies(gone);
      } catch (e) {
        state.problem = e.message || "Couldn't load the PDF.";
      } finally {
        state.busy = false;
        if (!this.closed) {
          cx.notify();
          // Another page was asked for while this one was drawn.
          if (this.pdf === state && !state.problem && !state.pagesShown.has(state.page)) this.readPdf(cx);
        }
      }
    });
  },

  pdfGo(page, cx) {
    const state = this.pdfState();
    const last = state.pages ?? Infinity;
    const next = Math.max(1, Math.min(last, page));
    if (next === state.page) return;
    state.page = next;
    this.readPdf(cx);
    cx.notify();
  },

  pdfKey(event, cx) {
    const state = this.pdf;
    if (!state) return;
    const key = event.key;
    if (key === "right" || key === "pagedown" || key === "space" || key === "down") this.pdfGo(state.page + 1, cx);
    else if (key === "left" || key === "pageup" || key === "up") this.pdfGo(state.page - 1, cx);
    else if (key === "home") this.pdfGo(1, cx);
    else if (key === "end" && state.pages) this.pdfGo(state.pages, cx);
    else return;
    cx.stop_propagation();
  },

  pdfView() {
    const state = this.pdfState();
    if (state.problem) return Message(state.problem);
    const shown = state.pagesShown.get(state.page);
    if (!shown) return Loading("viewer-pdf-loading", state.pages ? `Drawing page ${state.page}` : "Loading PDF");
    const size = shown.width && shown.height ? { width: shown.width, height: shown.height } : null;
    return v_flex()
      .id("viewer-pdf")
      .flex_1()
      .min_h(0)
      .min_w(0)
      .track_focus(this.codeFocus)
      .on_key_down((event, cx) => this.pdfKey(event, cx))
      .child(this.pictureView("viewer-pdf-page", shown.copy, size, `pdf:${state.file.path}:${state.page}`));
  },

  pdfActions() {
    const state = this.pdf;
    if (!state || state.problem) return null;
    const t = theme();
    return h_flex()
      .id("viewer-pdf-pages")
      .gap(2)
      .items_center()
      .child(TextButton({ id: "viewer-pdf-prev", label: "‹", disabled: state.page <= 1, onClick: (cx) => this.pdfGo(state.page - 1, cx) }))
      .child(div().flex_none().px(2).text_size(TEXT.caption).text_color(t.dim).child(`${state.page} / ${state.pages ?? "…"}`))
      .child(TextButton({ id: "viewer-pdf-next", label: "›", disabled: state.pages !== null && state.page >= state.pages, onClick: (cx) => this.pdfGo(state.page + 1, cx) }));
  },
};
