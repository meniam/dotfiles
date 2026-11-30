// exclude.js: the "Exclude folders" dialog. The search popup opens this mod again as a dialog
// with props { view: "exclude", root, on }; these methods run that copy. Every change is saved
// at once to data/myazin-search/projects.json, beside the mod rather than in its folder: a
// write into the mod's own folder would reload it and close the dialog.
import { activeFill, fieldBorder, fieldLine } from "./field.js";
import { div, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { appHome, closeOverlay, exec, props, readTextFile, writeTextFile } from "herdr";
import { fileIcon, isLight } from "./file-icons.js";
import { folderRows, grouped, parseFolders, projectExclude, storeWith, toggle } from "./folders.js";

export const PROJECTS_DIR = "data/myazin-search";
export const PROJECTS = `${PROJECTS_DIR}/projects.json`;

// Every folder of the repository with how many files lie under it, as "count<TAB>path" lines.
// The same files file search lists: tracked and untracked, without what .gitignore leaves out.
const COUNT_FOLDERS = `git -C "$1" -c core.quotePath=false ls-files -z --cached --others --exclude-standard | tr '\\0' '\\n' |
awk -F/ '{ p = ""; for (i = 1; i < NF; i++) { p = i == 1 ? $1 : p "/" $i; c[p]++ } } END { for (k in c) print c[k] "\\t" k }'`;

// This project's list from projects.json, [] when there is none.
export async function readProjectExclude(on, root) {
  const text = await readTextFile(`${appHome()}/${PROJECTS}`).catch(() => null);
  return projectExclude(text, on, root);
}

export const excludeMethods = {
  initExclude(p, cx) {
    this.ex = { root: p.root, on: p.on ?? null, tree: null, list: [], open: new Set(), filter: "", problem: null, saveProblem: null, everywhere: p.everywhere ?? [] };
    this.at = 0;
    this.scroll = 0;
    this.exInput = InputState.new({ placeholder: "Filter folders" });
    this.exInput.on("change", (_e, cx) => {
      this.ex.filter = this.exInput.value();
      this.at = 0;
      this.scroll = 0;
      cx.notify();
    });
    this.exInput.on("submit", (_e, cx) => this.exToggle(this.exRows()[this.at], cx));
    this.exInput.focus();
    cx.timer.after(600, () => this.exInput.focus());
    cx.spawn(async (cx) => {
      this.ex.list = await readProjectExclude(this.ex.on, this.ex.root);
      const r = await exec("sh", ["-c", COUNT_FOLDERS, "sh", this.ex.root], { cwd: this.ex.root, on: this.ex.on }).catch((e) => ({ code: -1, stdout: "", stderr: e?.message ?? "" }));
      if (r.code !== 0) this.ex.problem = r.stderr.trim() || "Couldn't list the folders.";
      this.ex.tree = parseFolders(r.stdout);
      cx.notify();
    });
  },

  exRows() {
    if (!this.ex.tree) return [];
    return folderRows({ tree: this.ex.tree, open: this.ex.open, list: this.ex.list, filter: this.ex.filter });
  },

  // Leaves the folder out or brings it back, and saves at once.
  exToggle(r, cx) {
    if (!r) return;
    const next = toggle(this.ex.list, r.path);
    if (next === this.ex.list) return;
    this.ex.list = next;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await this.exSave(next);
        this.ex.saveProblem = null;
      } catch (e) {
        this.ex.saveProblem = `Not saved: ${e.message}`;
      }
      cx.notify();
    });
  },

  // Writes the list into projects.json without losing another project's change made meanwhile.
  async exSave(list) {
    await exec("mkdir", ["-p", `${appHome()}/${PROJECTS_DIR}`]);
    const path = `${appHome()}/${PROJECTS}`;
    for (let tries = 0; ; tries++) {
      const text = await readTextFile(path).catch(() => null);
      try {
        return await writeTextFile(path, storeWith(text, this.ex.on, this.ex.root, list), text);
      } catch (e) {
        if (tries >= 2) throw e;
      }
    }
  },

  exOpen(r, open) {
    if (!r?.has || this.ex.filter) return;
    if (open) this.ex.open.add(r.path);
    else this.ex.open.delete(r.path);
  },

  exKey(e, cx, rows) {
    const k = e.key;
    const r = rows[this.at];
    if (k === "escape") return closeOverlay(props().overlay);
    if (k === "down") this.move(rows, 1);
    else if (k === "up") this.move(rows, -1);
    else if (k === "pagedown") this.move(rows, 10);
    else if (k === "pageup") this.move(rows, -10);
    else if (k === "right" && r?.has && !this.ex.filter) this.exOpen(r, true);
    else if (k === "left" && !this.ex.filter) {
      // A closed folder, or one without folders under it: up to its parent.
      if (r?.open) this.exOpen(r, false);
      else if (r?.depth) this.at = rows.findIndex((x) => x.path === r.path.slice(0, r.path.lastIndexOf("/")));
    } else return;
    cx.stop_propagation();
    cx.notify();
  },

  exRow(t, r, i, on) {
    const light = isLight(t.background);
    const box = r.state === "on"
      ? div().size(14).flex_none().rounded(4).bg(t.lavender).text_color(t.popover).text_size(11).flex().items_center().justify_center().child("✓")
      : r.state === "above"
        ? div().size(14).flex_none().rounded(4).border_1().border_color(t.lavender).text_color(t.lavender).text_size(11).flex().items_center().justify_center().child("✓")
        : div().size(14).flex_none().rounded(4).border_1().border_color(t.border);
    const picture = fileIcon(this.fileIcons, r.path, { dir: true, open: r.open, light });
    const out = r.state !== "off";
    return h_flex()
      .id(`ms-ex-${i}`)
      .mx(6)
      .px(10)
      .gap(8)
      .items_center()
      .rounded(7)
      .cursor_pointer()
      .text_size(12.8)
      .when(on, (el) => el.bg(activeFill(t)))
      .hover((s) => s.bg(activeFill(t)))
      .on_click((_e, cx) => {
        this.at = i;
        this.exToggle(r, cx);
      })
      .child(div().w(r.depth * 16).flex_none())
      .child(
        div().w(12).flex_none().text_color(t.dim).text_size(11)
          .when(r.has && !this.ex.filter, (el) => el.cursor_pointer().on_click((_e, cx) => {
            this.at = i;
            this.exOpen(r, !r.open);
            cx.stop_propagation();
            cx.notify();
          }))
          .child(r.has && !this.ex.filter ? (r.open ? "▾" : "▸") : ""),
      )
      .child(box)
      .child(picture ? image(picture).size(16).flex_none() : div().w(16).flex_none())
      .child(div().flex_1().min_w(0).truncate().text_color(out ? t.dim : t.foreground).when(r.state === "on", (el) => el.line_through()).child(r.title))
      .when(r.state === "above", (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child("with its parent")))
      .child(div().flex_none().text_size(11.5).text_color(t.dim).child(`${grouped(r.count)} files`));
  },

  exView(t) {
    const rows = this.exRows();
    this.at = Math.min(this.at, Math.max(0, rows.length - 1));
    const name = this.ex.root.slice(this.ex.root.lastIndexOf("/") + 1);
    const n = this.ex.list.length;
    const say = !this.ex.tree ? "Counting files in each folder…" : this.ex.problem ?? (this.ex.filter ? `No folder matches "${this.ex.filter}".` : "No folders here.");
    return v_flex()
      .id("myazin-search-exclude")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(18)
      .gap(10)
      .bg(t.popover)
      .on_key_down((e, cx) => this.exKey(e, cx, rows))
      .child(h_flex().px(16).gap(8).items_end()
        .child(div().text_size(14).font_semibold().text_color(t.foreground).child(`Exclude folders · ${name}`))
        .when(Boolean(this.ex.on), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(`on ${this.ex.on}`)))
        .child(div().flex_1())
        .child(div().text_size(11.5).text_color(n ? t.lavender : t.dim).child(n ? `${n} left out` : "nothing left out")))
      .child(h_flex().h(36).flex_none().px(15).gap(10).items_center().rounded(9).border(fieldLine()).border_color(fieldBorder(t, true))
        .child(Input.new(this.exInput).flex_1().h_full().text_size(12.8).text_color(t.foreground))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .when(this.ex.everywhere.length > 0, (el) => el.child(div().px(16).text_size(11.5).text_color(t.dim).truncate()
        .child(`Left out everywhere (settings): ${this.ex.everywhere.join(", ")}`)))
      .when(Boolean(this.ex.saveProblem), (el) => el.child(div().px(16).text_size(12).text_color(t.blocked).child(this.ex.saveProblem)))
      .child(rows.length ? this.list(t, rows, (r, i, on) => this.exRow(t, r, i, on)) : div().px(16).py(14).text_size(13).text_color(t.dim).child(say))
      .child(h_flex().px(16).gap(16).text_size(11).text_color(t.dim)
        .child(div().flex_1().min_w(0).truncate().child(this.ex.filter ? "↵ leave out or bring back" : "↵ leave out or bring back   → open   ← close"))
        .child(div().flex_none().child("Applies the next time search opens")));
  },
};
