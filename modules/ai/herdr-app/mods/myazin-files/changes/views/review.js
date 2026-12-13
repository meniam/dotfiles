import { div, image } from "gpui-kit";
import { h_flex, v_flex, TextareaState, VirtualListScrollHandle } from "gpui-base";
import { theme, settings, run } from "herdr";
import { TextBox, TextButton, IconButton, TEXT, Message, PaneBar } from "../../views/ui.js";
import { askGit } from "../../actions/fileops.js";
import { applyHunk, gapBefore, readContext } from "../git/patch.js";
import { stored, saveReview } from "./tools.js";
import { diffRows, splitDiffRows, markWords } from "../git/model.js";

const button = (id, label, onClick, disabled = false, active = false) =>
  TextButton({ id, label, onClick, disabled, active, framed: true });

export const reviewMethods = {
  initReview() {
    this.diffScroll = VirtualListScrollHandle.new();
    this.noteInput = TextareaState.new({ placeholder: "Write a local review note", rows: 3 });
    this.noteInput.on("change", (_, cx) => cx.notify());
    this.noteInput.on("focus", (_, cx) => {
      this.noteFocus = true;
      cx.notify();
    });
    this.noteInput.on("blur", (_, cx) => {
      this.noteFocus = false;
      cx.notify();
    });
  },

  // Parse only the displayed part, preserving complete replacement runs for
  // word matching. Yield between blocks to keep input responsive.
  async prepareDiff(lines, cx, stale) {
    const { diff_lines: count, line_length: width } = this.settings.limits;
    let truncated = lines.length > count;
    const visible = lines.slice(0, count).map((line) => {
      if (line.length <= width) return line;
      truncated = true;
      return line.slice(0, width) + "…";
    });
    const rows = diffRows(visible);
    let began = Date.now(),
      index = -1;
    for (let i = 0; i < rows.length;) {
      const row = rows[i];
      if (row.kind === "@") row.hunk = ++index;
      if (row.kind === "-") {
        const start = i;
        while (rows[i]?.kind === "-") i++;
        const middle = i;
        while (rows[i]?.kind === "+") i++;
        for (let j = 0; j < Math.min(middle - start, i - middle); j++) {
          markWords([rows[start + j], rows[middle + j]]);
          if (Date.now() - began >= 10) {
            await cx.sleep(0);
            if (stale()) return null;
            began = Date.now();
          }
        }
      } else i++;
    }
    return { rows, truncated };
  },

  visiblePatch() {
    const doc = this.patchDoc;
    if (!doc) return;
    const rows = [];
    for (const row of doc.rows) {
      if (row.kind === "@") {
        const h = doc.parts.starts[row.hunk];
        const extra = doc.extra.get(row.hunk) ?? [];
        if (h)
          extra.forEach((text, i) =>
            rows.push({ kind: " ", text, old: h.old - extra.length + i, next: h.next - extra.length + i }),
          );
      }
      rows.push(row);
    }
    this.rows = rows;
    this.pairedRows = splitDiffRows(rows);
  },

  stagePart(cx) {
    const doc = this.patchDoc,
      index = this.hunkIndex;
    if (!doc?.editable || this.busy || this.diffLoading) return;
    const { root, on, path, scope } = this;
    const staged = scope === "staged";
    const perform = () =>
      applyHunk(
        (args) => this.git(args, root, on),
        (script, args) => {
          if (doc !== this.patchDoc || this.path !== path || this.scope !== scope || this.disposed)
            throw Error("Selection changed. Reopen the hunk.");
          return this.shell(script, args, root, on);
        },
        path,
        staged,
        doc.raw,
        index,
      );
    this.runWrite(staged ? "Unstage hunk" : "Stage hunk", [perform], cx, {
      expected: doc.snapshot,
      done: staged ? "Hunk unstaged" : "Hunk staged",
    });
  },

  expandGap(cx) {
    const doc = this.patchDoc,
      index = this.hunkIndex;
    if (!doc || this.gapBusy) return;
    const current = doc.extra.get(index) ?? [];
    const gap = gapBefore(doc.parts, index, current.length);
    if (!gap) return;
    this.gapBusy = true;
    cx.spawn(async (cx) => {
      try {
        const lines = await readContext((script, args) => this.shell(script, args), doc.parts.oldBlob, gap);
        if (doc !== this.patchDoc) return;
        doc.extra.set(index, [...lines, ...current]);
        this.visiblePatch();
      } catch (e) {
        if (doc === this.patchDoc) this.note = e.message;
      } finally {
        this.gapBusy = false;
        cx.notify();
      }
    });
  },

  selectHunk(index, cx) {
    this.hunkIndex = index;
    const rows = this.diffLayout === "split" ? this.pairedRows : this.rows;
    const at = rows.findIndex((r) => r.hunk === index);
    if (at >= 0) this.diffScroll.scroll_to_item(at);
    cx.notify();
  },

  clickDiff(row, cx) {
    if (!row) return;
    if (row.kind === "@" && row.hunk !== undefined) return this.selectHunk(row.hunk, cx);
    if (this.scope !== "review") return;
    const line = row.kind === "pair" ? (this.rightSide ? (row.right ?? row.left) : (row.left ?? row.right)) : row;
    if (!line || !["+", "-"].includes(line.kind)) return;
    this.noteAnchor = {
      path: this.path,
      side: line.kind === "+" ? "new" : "old",
      line: line.next ?? line.old,
      excerpt: line.text.slice(0, 320),
      tip: this.commitRef.tip,
      from: this.commitRef.from,
    };
    this.noteInput.set_value("");
    cx.timer.after(16, () => {
      if (this.noteAnchor) this.noteInput.focus();
    });
    cx.notify();
  },

  reviewBar() {
    const { key } = this.commitRef,
      file = this.commitFile;
    const data = stored(key);
    const viewed = data.viewed?.[file.path] === file.signature;
    return PaneBar()
      .child(
        button("review-viewed", viewed ? "Viewed ✓" : "Mark viewed", (cx) => {
          const viewed = { ...stored(key).viewed };
          if (viewed[file.path] === file.signature) delete viewed[file.path];
          else Object.defineProperty(viewed, file.path, { value: file.signature, enumerable: true, configurable: true });
          saveReview(key, { viewed });
          cx.notify();
        }),
      )
      .child(div().truncate().child("Click a changed line to add a local note."));
  },

  noteEditor() {
    const anchor = this.noteAnchor;
    return v_flex()
      .p(6)
      .gap(4)
      .child(
        div()
          .text_size(TEXT.small)
          .truncate()
          .child(anchor.side + " · " + anchor.line + " · " + anchor.excerpt),
      )
      .child(TextBox({ id: "review-input", state: this.noteInput, focused: this.noteFocus, label: "Review note", height: 64 }))
      .child(
        h_flex()
          .gap(4)
          .child(
            button("cancel-note", "Cancel", (cx) => {
              this.noteAnchor = null;
              cx.notify();
            }),
          )
          .child(
            button(
              "save-note",
              "Save note",
              (cx) => {
                const key = this.commitRef.key,
                  text = this.noteInput.value().trim();
                if (!text || this.noteAnchor !== anchor) return;
                const note = { ...anchor, text, id: Date.now() + "-" + Math.random() };
                saveReview(key, { notes: [...(stored(key).notes ?? []), note] });
                this.noteAnchor = null;
                cx.notify();
              },
              !this.noteInput.value().trim(),
            ),
          ),
      );
  },

  patchBar() {
    const doc = this.patchDoc;
    const bar = PaneBar().child(
      IconButton({
        id: "file-history",
        icon: "commit",
        label: "File history",
        small: true,
        onClick: () => {
          askGit(this.root, "history", this.path, this.on, this.commitRef?.hash ?? this.commitRef?.tip ?? "HEAD");
          run("layout.show", { id: "panel" });
        },
      }),
    );
    if (this.picture)
      return bar.child(
        button("image-toggle", this.overlayImage ? "Side by side" : "Slider", (cx) => {
          this.overlayImage = !this.overlayImage;
          cx.notify();
        }),
      );
    const finish = () => bar.child(div().flex_1()).child(this.diffLayoutSwitch());
    if (!doc?.count) return finish();
    const i = this.hunkIndex;
    const extra = doc.extra.get(i) ?? [];
    const gap = gapBefore(doc.parts, i, extra.length);
    const arrow = (icon, delta) =>
      IconButton({
        id: "hunk-" + icon,
        icon,
        small: true,
        label: delta < 0 ? "Previous hunk" : "Next hunk",
        disabled: i + delta < 0 || i + delta >= doc.count,
        onClick: (cx) => this.selectHunk(i + delta, cx),
      });
    if (doc.count > 1)
      bar
        .child(arrow("arrow-up", -1))
        .child(div().child(i + 1 + " / " + doc.count))
        .child(arrow("arrow-down", 1));
    if (doc.editable)
      bar.child(
        button(
          "stage-hunk",
          this.scope === "staged" ? "Unstage hunk" : "Stage hunk",
          (cx) => this.stagePart(cx),
          Boolean(this.busy),
        ),
      );
    if (gap) bar.child(button("expand-gap", "+" + gap.count + " lines", (cx) => this.expandGap(cx), this.gapBusy));
    if (extra.length)
      bar.child(
        button("hide-gap", "Hide context", (cx) => {
          doc.extra.delete(i);
          this.visiblePatch();
          cx.notify();
        }),
      );
    return finish();
  },

  pictureView() {
    const doc = this.picture;
    const side = (title, path) =>
      v_flex()
        .flex_1()
        .min_w(0)
        .gap(6)
        .p(6)
        .child(div().text_size(TEXT.small).child(title))
        .child(path ? image(path).flex_1().min_w(0).w_full() : Message("No image on this side."));
    if (!this.overlayImage || !doc.before || !doc.after)
      return h_flex().flex_1().min_h(0).child(side("Before", doc.before)).child(side("After", doc.after));
    const w = this.imageWidth ?? 1,
      x = Math.round(w * (this.imageFraction ?? 0.5));
    const drag = (event, cx) => {
      if (event.bounds?.width) this.imageFraction = Math.max(0, Math.min(1, event.local_position.x / event.bounds.width));
      cx.notify();
    };
    return div()
      .relative()
      .flex_1()
      .min_h(0)
      .overflow_hidden()
      .on_size_change((size, cx) => {
        const width = Math.round(size.width / (settings().zoom || 1));
        if (width !== this.imageWidth) {
          this.imageWidth = width;
          cx.notify();
        }
      })
      .on_mouse_down("left", drag)
      .on_mouse_move((e, cx) => {
        if (e.pressed_button === "left") drag(e, cx);
      })
      .child(image(doc.after).size_full())
      .child(div().absolute().left(0).top(0).h_full().w(x).overflow_hidden().child(image(doc.before).w(w).h_full().flex_none()))
      .child(div().absolute().top(0).left(x).h_full().w(1).bg(theme().foreground));
  },
};
