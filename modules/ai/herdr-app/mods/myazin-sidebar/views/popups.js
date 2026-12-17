// The spaces list's popups, opened with openOverlay({ mod: "myazin-sidebar", props: { view } }):
//   folder-menu (props.machine, props.folder): color, New space here, Edit, Move up/down, Delete.
//   machine-menu (props.machine, props.state): New space, New folder, its color; another
//     machine also Update hc there and Forget.
//   list-menu: the list's empty space, New space and New folder, then the sort.
//   folder-dialog (props.machine, props.folder, props.fresh): name, start folder, rules.
// They change shared state only; work that outlives the popup (a new space in a folder, a
// machine command) is asked of the list through shared "myazin-sidebar.ask".
// Ideas from falcon-sidebar (HugoFMiranda/herdr-falconherd), code our own.
import { displayNames } from "../privacy.js";
import { fieldBorder, fieldLine } from "../field.js";
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, closeOverlay, openOverlay, run, theme, setShared, pickFolder, home } from "herdr";
import { Icon, TEXT, activeFill } from "./ui.js";
import {
  ASK,
  COLOR_GRID,
  colorFill,
  machineColor,
  machinePaint,
  setMachineColor,
  foldersOf,
  changeFolders,
  foldAll,
  assignFolder,
  withoutFolder,
  newFolderId,
} from "./folders.js";
import { SPACE_SORTS, spaceSortOf } from "./spaces-order.js";

const close = () => closeOverlay(props()?.overlay);
const ask = (action, extra) => setShared(ASK, { action, ...extra, at: Date.now() });
const lastName = (p) => {
  const s = String(p ?? "").trim().replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  return s === "~" ? "" : s;
};

// `checked`: the option in force, with a check mark at the end (the list's sort).
function item(t, id, label, action, { danger = false, icon = null, checked = false } = {}) {
  // A menu row as in every Myazin menu: 24 high, 8 in, 9 between icon and label, radius 7.
  return h_flex()
    .id(id)
    .h(24)
    .px(8)
    .gap(9)
    .flex_none()
    .items_center()
    .rounded(7)
    .cursor_pointer()
    .text_color(danger ? t.blocked : t.foreground)
    .hover((s) => s.bg(activeFill(t)))
    .on_click((_e, cx) => action(cx))
    .when(Boolean(icon), (el) => el.child(Icon(icon, 13).text_color(t.muted)))
    .child(div().flex_1().child(label))
    .when(checked, (el) => el.child(Icon("check", 13).text_color(t.muted)));
}

// The color grid as in the space menu, the current color ringed; with a color picked, a last
// line takes it off.
function swatches(t, id, current, pick) {
  const dot = (c) =>
    div()
      .id(`${id}-${c.replace("#", "")}`)
      .size(16)
      .flex_none()
      .rounded_full()
      .cursor_pointer()
      .bg(colorFill(c, t))
      .when(c === current, (el) => el.border_2().border_color(t.foreground))
      .hover((s) => s.opacity(0.8))
      .on_click((_e, cx) => pick(c, cx));
  return v_flex()
    .id(id)
    .px(8)
    .py(4)
    .gap(6)
    .children(COLOR_GRID.map((line, n) => h_flex().id(`${id}-line-${n}`).gap(6).items_center().children(line.map(dot))))
    .when(Boolean(current), (el) =>
      el.child(
        h_flex()
          .id(`${id}-none`)
          .mt(2)
          .gap(6)
          .items_center()
          .cursor_pointer()
          .text_size(TEXT.small)
          .text_color(t.dim)
          .hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => pick(null, cx))
          .child(div().size(16).flex_none().rounded_full().border_1().border_color(t.dim))
          .child("No color"),
      ),
    );
}

const divider = (t) => div().h(1).mx(8).my(4).flex_none().bg(t.border);

// A menu fades in (FADE): its first frame is drawn transparent, then made opaque, and Herdr
// animates the change. The flip waits for that frame, up to ~0.3 s; a new id each time, since
// Herdr keeps a transition's last value per element. Closing is instant.
const FADE = { duration: 120, easing: "ease-out" };
function fadeIn(view, cx) {
  view.fadeId = `myazin-sidebar-popup-${Date.now()}`;
  view.shown = false;
  view.drawn = false;
  let tries = 0;
  const flip = (cx) => {
    if (!view.drawn && ++tries < 20) return cx.timer.after(16, flip);
    view.shown = true;
    cx.notify();
  };
  cx.timer.after(16, flip);
}

// `view`: a menu that called fadeIn. Opened with frame: "none" (props.frame), the box draws
// Herdr's border, corners and shadow itself, so the whole menu fades, not only its rows.
function box(t, handle, view = null) {
  if (view) view.drawn = true;
  return v_flex()
    .id(view?.fadeId ?? "myazin-sidebar-popup")
    .when(Boolean(view), (el) => el.opacity(view.shown === false ? 0 : 1).transition("opacity", FADE))
    .when(Boolean(props()?.frame), (el) => el.rounded(7).border_1().border_color(t.border).shadow_lg())
    .track_focus(handle)
    .w_full()
    .min_h(0)
    .p(5)
    .gap(1)
    .bg(t.popover)
    .text_color(t.foreground)
    .text_size(TEXT.menu)
    .on_key_down((e, cx) => {
      if (e.key !== "escape") return;
      cx.stop_propagation();
      close();
    });
}

function openFolderDialog(machine, folder, fresh = false) {
  openOverlay({
    mod: "myazin-sidebar",
    kind: "dialog",
    width: 470,
    height: 400,
    props: { view: "folder-dialog", machine, folder, fresh },
  });
}

export class FolderMenu {
  init(_given, cx) {
    this.asking = false;
    this.handle = cx.focus_handle();
    this.handle.focus();
    fadeIn(this, cx);
  }

  render() {
    const t = theme();
    const { machine = null, folder: id } = props() ?? {};
    const data = foldersOf(machine);
    const i = data.list.findIndex((f) => f.id === id);
    const f = data.list[i];
    if (!f) return box(t, this.handle, this).child(div().p(8).text_color(t.dim).child("This folder is gone"));
    const set = (patch) =>
      changeFolders(machine, (d) => ({ ...d, list: d.list.map((x) => (x.id === id ? { ...x, ...patch } : x)) }));
    const move = (by) =>
      changeFolders(machine, (d) => {
        const list = [...d.list];
        const [it] = list.splice(i, 1);
        list.splice(Math.max(0, Math.min(list.length, i + by)), 0, it);
        return { ...d, list };
      });
    if (this.asking)
      return box(t, this.handle, this)
        .child(div().px(8).py(6).text_color(t.muted).child(`Delete ${displayNames().name(f.name)}? Its spaces stay, out of any folder.`))
        .child(
          h_flex()
            .px(4)
            .gap(6)
            .justify_end()
            .child(item(t, "folder-keep", "Keep", (cx) => {
              this.asking = false;
              cx.notify();
            }))
            .child(
              item(t, "folder-delete-yes", "Delete", () => {
                changeFolders(machine, (d) => withoutFolder(d, id));
                close();
              }, { danger: true }),
            ),
        );
    return box(t, this.handle, this)
      .child(swatches(t, "folder-color", f.color ?? null, (c) => {
        set({ color: c });
        close();
      }))
      .child(item(t, "folder-new-space", "New space here", () => {
        ask("new-space", { machine, folder: id });
        close();
      }, { icon: "plus" }))
      .child(item(t, "folder-edit", "Edit folder…", () => {
        close();
        openFolderDialog(machine, id);
      }, { icon: "square-pen" }))
      .when(i > 0, (el) => el.child(item(t, "folder-up", "Move up", () => {
        move(-1);
        close();
      }, { icon: "arrow-up" })))
      .when(i < data.list.length - 1, (el) => el.child(item(t, "folder-down", "Move down", () => {
        move(1);
        close();
      }, { icon: "arrow-down" })))
      .child(divider(t))
      .child(item(t, "folder-delete", "Delete folder…", (cx) => {
        this.asking = true;
        cx.notify();
      }, { icon: "x", danger: true }));
  }
}

// The list's empty space: New space and New folder, on this computer, as the header's buttons.
export class ListMenu {
  init(_given, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    fadeIn(this, cx);
  }

  render() {
    const t = theme();
    return box(t, this.handle, this)
      .child(item(t, "list-new-space", "New space", () => {
        close();
        run("space.new");
      }, { icon: "plus" }))
      .child(item(t, "list-new-folder", "New folder", () => {
        close();
        openFolderDialog(null, newFolderId(), true);
      }, { icon: "folder-plus" }))
      .child(item(t, "fold-all", "Collapse all folders", () => {
        foldAll(true);
        close();
      }, { icon: "chevron-right" }))
      .child(item(t, "unfold-all", "Expand all folders", () => {
        foldAll(false);
        close();
      }, { icon: "chevron-down" }))
      // The sort, as in the lists view's menu; the one in force is checked. No heading, as in
      // Myazin Files' menus: each row says it sorts.
      .child(divider(t))
      .children(SPACE_SORTS.map((s) => item(t, `list-sort-${s.id}`, `Sort: ${s.label}`, () => {
        setShared("spaces.sort", s.id);
        close();
      }, { icon: s.icon, checked: s.id === spaceSortOf().id })));
  }
}

export class MachineMenu {
  init(_given, cx) {
    this.asking = false;
    this.handle = cx.focus_handle();
    this.handle.focus();
    fadeIn(this, cx);
  }

  render() {
    const t = theme();
    const { machine = null, state = null } = props() ?? {};
    const color = machineColor(machine);
    const paint = machinePaint(color);
    const title = h_flex()
      .h(26)
      .px(10)
      .gap(6)
      .flex_none()
      .items_center()
      .text_size(TEXT.label)
      .text_color(t.dim)
      .child(Icon(machine ? "server" : "monitor", 12).when(Boolean(paint), (el) => el.text_color(paint)))
      .child(div().when(Boolean(paint), (el) => el.text_color(paint)).child(displayNames().name(machine) ?? "This computer"))
      .when(Boolean(machine && state), (el) => el.child(`· ${String(state).replace(/_/g, " ")}`));
    if (this.asking)
      return box(t, this.handle, this)
        .child(title)
        .child(
          div()
            .px(10)
            .py(6)
            .text_color(t.muted)
            .child(`Forget ${displayNames().name(machine)}? Its terminals keep running there; it leaves this list until it's added again.`),
        )
        .child(
          h_flex()
            .px(4)
            .gap(6)
            .justify_end()
            .child(item(t, "machine-keep", "Cancel", (cx) => {
              this.asking = false;
              cx.notify();
            }))
            .child(item(t, "machine-forget-yes", "Forget", () => {
              ask("forget", { machine });
              close();
            }, { danger: true })),
        );
    const picked = machineColor(machine, {}) === color ? null : color;
    return box(t, this.handle, this)
      .child(title)
      .child(item(t, "machine-new-space", "New space", () => {
        ask("new-space", { machine });
        close();
      }, { icon: "plus" }))
      .child(item(t, "machine-new-folder", "New folder…", () => {
        close();
        openFolderDialog(machine, newFolderId(), true);
      }, { icon: "folder-plus" }))
      .child(swatches(t, "machine-color", picked, (c) => {
        setMachineColor(machine, c);
        close();
      }))
      .when(Boolean(machine), (el) =>
        el
          .child(divider(t))
          .child(item(t, "machine-update", "Update hc there", () => {
            ask("update", { machine });
            close();
          }, { icon: "arrow-up" }))
          .child(item(t, "machine-forget", `Forget ${displayNames().name(machine)}…`, (cx) => {
            this.asking = true;
            cx.notify();
          }, { icon: "x", danger: true })),
      );
  }
}

export class FolderDialog {
  init(_given, cx) {
    const { machine = null, folder: id } = props() ?? {};
    const f = foldersOf(machine).list.find((x) => x.id === id) ?? { name: "New folder" };
    this.name = InputState.new({ value: f.name ?? "" });
    this.start = InputState.new({ value: f.start ?? "", placeholder: "~/code/my-project" });
    this.rules = InputState.new({ value: f.rules ?? "", placeholder: "my-project, ~/code/client-*" });
    // Which field has the keyboard, for its lavender border.
    for (const input of [this.name, this.start, this.rules]) {
      input.on("focus", (_e, cx) => {
        this.focusedInput = input;
        cx.notify();
      });
      input.on("blur", (_e, cx) => {
        if (this.focusedInput === input) this.focusedInput = null;
        cx.notify();
      });
    }
    // The rules follow the start folder, and the name its last part, until given their own.
    this.rulesFollow = !f.rules || f.rules === f.start;
    this.nameFollows = !f.name || f.name === "New folder" || f.name === lastName(f.start);
    this.start.on("change", (_e, cx) => {
      this.followStart();
      cx.notify();
    });
    this.rules.on("change", () => {
      this.rulesFollow = this.rules.value() === this.start.value();
    });
    this.name.on("change", () => {
      const n = this.name.value();
      this.nameFollows = !n || n === "New folder" || n === lastName(this.start.value());
    });
    for (const input of [this.name, this.start, this.rules]) input.on("submit", () => this.save());
    this.name.focus();
  }

  followStart() {
    if (this.rulesFollow) this.rules.set_value(this.start.value());
    const last = lastName(this.start.value());
    if (this.nameFollows && last) this.name.set_value(last);
  }

  save() {
    const { machine = null, folder: id, fresh = false, moveSpace, project } = props() ?? {};
    const name = this.name.value().trim();
    const start = this.start.value().trim() || null;
    const rules = this.rules.value().trim() || null;
    changeFolders(machine, (d) => {
      const has = d.list.some((x) => x.id === id);
      if (!has && !fresh) return d; // deleted meanwhile
      const list = has ? d.list : [...d.list, { id, name: "New folder", folded: false, color: null }];
      const next = fresh && moveSpace ? assignFolder(d, moveSpace, id, project) : d;
      return { ...next, list: list.map((x) => (x.id === id ? { ...x, name: name || x.name, start, rules } : x)) };
    });
    close();
  }

  render() {
    const t = theme();
    const { machine = null, fresh = false } = props() ?? {};
    const field = (label, input, hint, extra = null) =>
      v_flex()
        .gap(5)
        .child(div().text_size(TEXT.small).font_medium().text_color(t.muted).child(label))
        .child(
          h_flex()
            .gap(6)
            .child(
              Input.new(input)
                .flex_1()
                .h(34)
                .px(10)
                .rounded(7)
                .border(fieldLine())
                .border_color(fieldBorder(t, this.focusedInput === input))
                .text_size(TEXT.body)
                .text_color(t.foreground),
            )
            .when(Boolean(extra), (el) => el.child(extra)),
        )
        .when(Boolean(hint), (el) => el.child(div().text_size(TEXT.label).text_color(t.dim).child(hint)));
    const button = (id, label, primary, action) =>
      div()
        .id(id)
        .h(32)
        .px(14)
        .flex()
        .items_center()
        .rounded(6)
        .cursor_pointer()
        .text_size(TEXT.menu)
        .font_medium()
        .bg(primary ? t.solid : t.raised)
        .text_color(primary ? t.solid_foreground : t.foreground)
        .border_1()
        .border_color(primary ? t.solid : t.input)
        .hover((s) => s.opacity(0.9))
        .on_click(action)
        .child(label);
    // Picking a folder works on this computer only.
    const choose = machine
      ? null
      : button("folder-choose", "Choose…", false, (_e, cx) =>
          cx.spawn(async (cx) => {
            const picked = await pickFolder({ prompt: "Start new spaces in" }).catch(() => null);
            if (!picked) return;
            const h = home();
            this.start.set_value(picked === h || picked.startsWith(`${h}/`) ? `~${picked.slice(h.length)}` : picked);
            this.followStart();
            cx.notify();
          }),
        );
    return v_flex()
      .id("myazin-sidebar-folder-dialog")
      .size_full()
      .p(20)
      .gap(14)
      .bg(t.popover)
      .text_color(t.foreground)
      .text_size(TEXT.body)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        close();
      })
      .child(div().text_size(13).font_semibold().child(fresh ? `New folder${machine ? ` on ${displayNames().name(machine)}` : ""}` : "Edit folder"))
      .child(field("Name", this.name, null))
      .child(field("Start new spaces in", this.start, "Its + and New space here open a space there.", choose))
      .child(
        field(
          "Collect spaces from",
          this.rules,
          "Spaces working in these folders join it. Comma-separated: a folder name like my-project, or a path like ~/code/client-*.",
        ),
      )
      .child(div().flex_1())
      .child(
        h_flex()
          .gap(8)
          .justify_end()
          .child(button("folder-cancel", "Cancel", false, () => close()))
          .child(button("folder-save", "Save", true, () => this.save())),
      );
  }
}
