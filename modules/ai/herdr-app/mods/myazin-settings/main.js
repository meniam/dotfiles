// Myazin's Settings: every installed mod's settings in one dialog, drawn like
// Herdr's own Settings. Values stay in each mod's mod.json `settings` block,
// where the mod (and any helper beside it) already reads them, and Herdr
// reloads a mod when that file is saved. Nothing is copied elsewhere: the
// owner's mods are never replaced by an update. Started from Better Config
// (munza/herdr-mods), see meta.json.
import { activeFill, fieldBorder, fieldLine } from "./field.js";
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, ScrollHandle, InputState, Input, EditorState, Editor, Select, Popup } from "gpui-base";
import { checking, appHome, exec, home, playSound, readTextFile, writeTextFile, theme, props, closeOverlay, run, window, layout, shared, setShared } from "herdr";
import {
  fieldsOf,
  getPath,
  problemWith,
  parseInput,
  showValue,
  boxValue,
  isChanged,
  editSettings,
  equal,
  modTitle,
  modUse,
  shippedMods,
  installedRows,
  filterInstalled,
  rebind,
} from "./model.js";
import { pickListMods } from "./shell.js";

const I = (name) => `mods/myazin-settings/icons/${name}.svg`;
// What a key did before a key setting took it, { key: action }: given back when the setting moves off.
const DISPLACED = "myazin-settings.displaced-keys";
const POLL_MS = 3000;
// The Installed page's place in the list; no mod folder can have this name.
const INSTALLED = "*installed";
const USE = { layout: "In this layout", key: "Opens by key" };
const INSTALLED_TABS = { yours: "Yours", herdr: "Herdr's" };

// macOS sound settings ("sound" format). The names in the person's, the computer's and the
// system's Sounds folders, one per line, without extensions; afplay plays these kinds. $1 is
// the home folder: exec gives the script no $HOME.
const SOUND_LIST = `for dir in "$1/Library/Sounds" /Library/Sounds /System/Library/Sounds; do
  for f in "$dir"/*.aiff "$dir"/*.aif "$dir"/*.wav "$dir"/*.mp3 "$dir"/*.m4a "$dir"/*.caf; do
    [ -f "$f" ] && { n=\${f##*/}; echo "\${n%.*}"; }
  done
done`;
// $1 a sound pack's folder: its sound files' names, one per line.
const SOUND_FILES = `for f in "$1"/*.mp3 "$1"/*.wav "$1"/*.aiff "$1"/*.m4a "$1"/*.caf; do [ -f "$f" ] && echo "\${f##*/}"; done`;
// $1 a name or a path, found the way myazin-alerts finds it, then played once; $2 the home folder.
const SOUND_PLAY = `case "$1" in
  /*) file="$1" ;;
  "~"*) file="$2\${1#?}" ;;
  *) file=
     for dir in "$2/Library/Sounds" /Library/Sounds /System/Library/Sounds; do
       for ext in aiff aif wav mp3 m4a caf; do
         [ -f "$dir/$1.$ext" ] && { file="$dir/$1.$ext"; break 2; }
       done
     done ;;
esac
[ -n "$file" ] && [ -f "$file" ] && exec afplay "$file"`;

// A JSON setting's editor is this tall (px) whatever it holds; longer JSON scrolls inside it.
const JSON_HEIGHT = 200;
// An open dropdown is at most this tall (px); a longer list scrolls.
const MENU_MAX_HEIGHT = 300;

export default class MyazinSettings extends View {
  init(_props, cx) {
    this.mods = [];
    this.installed = []; // every mod folder, for the Installed page
    this.keys = null; // keys.json, to tell which mods open by a key
    this.installedTab = "yours";
    // Made here, since Herdr allows making a text box only outside render.
    this.installedSearch = InputState.new({ placeholder: "Search mods" });
    this.installedSearch.on("change", (_e, cx) => cx.notify());
    this.installedSearch.on("focus", (_e, cx) => {
      this.installedFocused = true;
      cx.notify();
    });
    this.installedSearch.on("blur", (_e, cx) => {
      this.installedFocused = false;
      cx.notify();
    });
    this.loaded = false;
    // props.section: the mod whose page opens first, as myazin-cron's Settings row asks.
    this.section = props()?.section ?? null;
    this.inputs = {}; // "mod:key" → { state, focused, shown }
    this.notes = {}; // "mod:key" → a note on a save, such as keys.json not changing; "mod:*" for the whole mod
    this.refused = {}; // "mod:key" → why the typed value wasn't saved
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.menuFocus = cx.focus_handle();
    this.menuScroll = ScrollHandle.new(); // the open dropdown's list, so the arrows keep its highlight in view
    this.triggerFocus = cx.focus_handle();
    this.openMenu = null; // the dropdown that's open
    this.keyDropdown = null; // { id, step(by, cx) }: the closed dropdown the arrows drive
    this.menuIndex = 0;
    this.sounds = []; // names in the Sounds folders, for "sound" settings, read once
    this.soundFiles = Object.create(null); // x-sounds folder → [{ path, name }], read once after the first load
    if (checking()) return;
    if (window()?.platform === "macos")
      cx.spawn(async (cx) => {
        const r = await exec("sh", ["-c", SOUND_LIST, "sh", home()]).catch(() => null);
        this.sounds = [...new Set((r?.stdout ?? "").split("\n").filter(Boolean))].sort((a, b) => a.localeCompare(b));
        cx.notify();
      });
    cx.spawn(async (cx) => {
      await this.load();
      await this.loadSoundFiles();
      cx.notify();
    });
    // Picks up edits made by hand, or by an update, while the dialog is open.
    cx.timer.every(POLL_MS, (cx) =>
      cx.spawn(async (cx) => {
        if (await this.load()) cx.notify();
      }),
    );
  }

  // Every installed mod with settings: described by its mod.schema.json, or set in its mod.json. Returns whether anything changed.
  async load() {
    const { program, args } = pickListMods(`${appHome()}/mods`, window()?.platform);
    const listing = await exec(program, args);
    const names = listing.stdout.split("\n").map((n) => n.replace(/\/$/, "")).filter(Boolean);
    const previous = new Map(this.mods.map((mod) => [mod.name, mod]));
    const mods = [];
    const entries = [];
    for (const name of names) {
      const path = `${appHome()}/mods/${name}/mod.json`;
      const raw = await readTextFile(path);
      if (raw === null) {
        entries.push({ name, manifest: null, missing: true });
        continue;
      }
      let schemaRaw = null;
      try {
        schemaRaw = await readTextFile(`${appHome()}/mods/${name}/mod.schema.json`);
      } catch {}
      const old = previous.get(name);
      if (old && old.raw === raw && old.schemaRaw === schemaRaw) {
        entries.push({ name, manifest: old.manifest });
        if (!old.manifest || old.fields.length) mods.push(old);
        continue;
      }
      let manifest = null;
      let error = null;
      try {
        manifest = JSON.parse(raw);
      } catch (e) {
        error = `mod.json isn't valid JSON, so nothing here can be changed until it's fixed: ${e.message}`;
      }
      entries.push({ name, manifest });
      let schema = null;
      try {
        schema = JSON.parse(schemaRaw ?? "null");
      } catch {}
      const fields = fieldsOf(schema, manifest?.settings);
      if (manifest && !fields.length) continue;
      if (!manifest && !schema?.properties?.settings && !/"settings"/.test(raw)) continue;
      mods.push({ name, path, raw, manifest, schemaRaw, schema, fields, error });
    }
    mods.sort((a, b) => this.titleOf(a).localeCompare(this.titleOf(b)));
    const installed = installedRows(entries, shippedMods(await this.readJson(`${appHome()}/installed.json`)));
    const keys = await this.readJson(`${appHome()}/keys.json`);
    const shown = layout();
    const changed = mods.length !== this.mods.length || mods.some((mod, i) => mod !== this.mods[i])
      || !equal(installed, this.installed) || !equal(keys, this.keys) || !equal(shown, this.layout);
    this.mods = mods;
    this.installed = installed;
    this.keys = keys;
    this.layout = shown;
    this.loaded = true;
    if (this.section !== INSTALLED && !mods.some((m) => m.name === this.section)) this.section = mods[0]?.name ?? INSTALLED;
    this.makeInputs();
    return changed;
  }

  // A JSON file, or null when it's missing or unreadable.
  async readJson(path) {
    try {
      return JSON.parse((await readTextFile(path)) ?? "null");
    } catch {
      return null;
    }
  }

  titleOf(mod) {
    return modTitle(mod.name, mod.manifest);
  }

  // Changes one setting in a mod's mod.json, the way Herdr's Settings changes its own file:
  // only if nobody changed it meanwhile, else read again and redo.
  change(name, edits, cx) {
    cx.spawn(async (cx) => {
      let failed = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        const mod = this.mods.find((m) => m.name === name);
        if (!mod || mod.error) break;
        try {
          const updates = edits.map(([key, value]) => [mod.fields.find((f) => f.key === key) ?? { key }, value]);
          const text = editSettings(mod.raw, updates);
          await writeTextFile(mod.path, text, mod.raw);
          mod.raw = text;
          mod.manifest = JSON.parse(text);
          mod.fields = fieldsOf(mod.schema, mod.manifest.settings);
          for (const [key, value] of edits) {
            const field = mod.fields.find((f) => f.key === key);
            if (field?.type === "key") await this.bindKey(name, field, value ?? field.default);
          }
          failed = null;
          break;
        } catch (e) {
          failed = e?.message ?? String(e);
          await this.load();
        }
      }
      if (failed) this.notes[`${name}:*`] = `Couldn't save: ${failed}`;
      else delete this.notes[`${name}:*`];
      await this.load();
      cx.notify();
    });
  }

  // A key setting changes keys.json too: its action moves to the new key. What the key did
  // before is kept in shared state (DISPLACED), and comes back when the action moves off it.
  async bindKey(name, field, key) {
    const path = `${appHome()}/keys.json`;
    const note = `${name}:${field.key}`;
    try {
      const raw = await readTextFile(path);
      const before = shared(DISPLACED) ?? {};
      const next = rebind(JSON.parse(raw ?? "{}"), before, field.action, key);
      await writeTextFile(path, `${JSON.stringify(next.keys, null, 2)}\n`, raw);
      if (!equal(next.displaced, before)) setShared(DISPLACED, next.displaced);
      delete this.notes[note];
    } catch (e) {
      this.notes[note] = `Saved, but keys.json wasn't changed: ${e?.message ?? e}`;
    }
  }

  // Back to what the mod ships with: its described default, or nothing.
  reset(mod, field, cx) {
    const id = `${mod.name}:${field.key}`;
    delete this.refused[id];
    // Text that was refused goes too, even when the file has nothing to change.
    const box = this.inputs[id];
    if (box) {
      box.shown = boxValue(field, undefined);
      box.state.set_value(box.shown);
    }
    this.change(mod.name, [[field.key, field.default]], cx);
  }

  close() {
    const overlay = props()?.overlay;
    if (overlay) closeOverlay(overlay);
  }

  // Pieces, as Herdr's Settings draws them -------------------------------

  heading(t, text) {
    return div().pt(18).pb(2).text_size(12).font_semibold().text_color(t.dim).child(text.toUpperCase());
  }

  button(t, id, label, onClick) {
    return div()
      .id(id)
      .flex_none()
      .px(12)
      .py(5)
      .rounded(7)
      .border_1()
      .border_color(t.border)
      .bg(t.raised)
      .cursor_pointer()
      .text_size(13)
      .text_color(t.foreground)
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => onClick(cx))
      .child(label);
  }

  toggle(t, id, on, onClick) {
    return div()
      .id(id)
      .w(36)
      .h(20)
      .rounded(10)
      .p(2)
      .cursor_pointer()
      .bg(on ? t.accent : t.hover)
      .flex()
      .when(on, (el) => el.justify_end())
      .on_click((_e, cx) => onClick(cx))
      .child(div().w(16).h(16).rounded_full().bg(on ? t.accent_foreground : t.muted));
  }

  segments(t, id, choices, now, onPick) {
    return h_flex()
      .p(2)
      .gap(2)
      .rounded_full()
      .border_1()
      .border_color(t.border)
      .bg(t.background)
      .children(
        Object.entries(choices).map(([value, label]) =>
          div()
            .id(`${id}-${value}`)
            .px(12)
            .py(4)
            .rounded(6)
            .text_size(13)
            .cursor_pointer()
            .when(now === value, (el) => el.bg(activeFill(t)).text_color(t.foreground))
            .when(now !== value, (el) => el.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
            .on_click((_e, cx) => onPick(value, cx))
            .child(label),
        ),
      );
  }

  // A dropdown for a choice with too many options for buttons. Arrows, Enter and Esc work in it.
  // onMove(value, cx), if given, hears each option the arrows reach, as a sound list plays it.
  dropdown(t, id, label, choices, now, onPick, onMove = null, width = 200) {
    const entries = Object.entries(choices);
    const open = this.openMenu === id;
    const setOpen = (value, cx) => {
      this.openMenu = value ? id : null;
      this.menuIndex = Math.max(0, entries.findIndex(([v]) => v === now));
      if (value) this.menuScroll.scroll_to_item(this.menuIndex);
      // Opened by a click, the keyboard would stay on the trigger.
      if (value) this.menuFocus.focus();
      else this.handle.focus();
      cx.notify();
    };
    // The last dropdown clicked or picked from keeps the arrows while closed: each press picks
    // the next or previous option at once (a sound list plays it), with no list opening.
    const keyed = this.keyDropdown?.id === id;
    if (keyed)
      this.keyDropdown.step = (by, cx) => {
        const at = entries.findIndex(([v]) => v === now);
        const next = entries[Math.min(entries.length - 1, Math.max(0, (at < 0 ? 0 : at) + by))][0];
        if (next !== now) onPick(next, cx);
      };
    const pick = (value, cx) => {
      this.keyDropdown = { id };
      setOpen(false, cx);
      if (value !== now) onPick(value, cx);
    };
    const trigger = h_flex()
      .id(`${id}-trigger`)
      .h(28)
      .min_w(140)
      .px(10)
      .gap(6)
      .items_center()
      .rounded(7)
      .border_1()
      .border_color(t.border)
      .bg(t.raised)
      .text_size(13)
      .text_color(t.foreground)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .when(keyed && !open, (el) => el.border_color(t.accent))
      .on_click((_e, cx) => {
        this.keyDropdown = { id };
        setOpen(!open, cx);
      })
      .child(div().flex_1().truncate().child(Object.prototype.hasOwnProperty.call(choices, now) ? choices[now] : String(now ?? "")))
      .child(svg(I("chevron-down")).size(12).text_color(t.dim));
    // A scroll area scrolls only at a set height, so the list gets one: all its rows (30 px and
    // a 1 px gap each) up to MENU_MAX_HEIGHT. The frame around it carries the padding and the keys.
    if (open && this.menuIndex >= entries.length) this.menuIndex = 0;
    const listHeight = Math.min(MENU_MAX_HEIGHT, entries.length * 31 - 1);
    const menu = open && v_flex()
      .id(`${id}-menu`)
      .w(width)
      .p(5)
      .rounded(7)
      .border_1()
      .border_color(t.border)
      .bg(t.popover)
      .track_focus(this.menuFocus)
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") setOpen(false, cx);
        else if (k === "up" || k === "down") {
          this.menuIndex = (this.menuIndex + (k === "down" ? 1 : entries.length - 1)) % entries.length;
          onMove?.(entries[this.menuIndex][0], cx);
          this.menuScroll.scroll_to_item(this.menuIndex);
          cx.notify();
        } else if (k === "enter" || k === "space") pick(entries[this.menuIndex][0], cx);
        else return;
        cx.stop_propagation();
      })
      .child(v_flex().id(`${id}-list`).h(listHeight).gap(1).overflow_y_scrollbar().track_scroll(this.menuScroll).children(
        entries.map(([value, label], i) =>
          h_flex()
            .id(`${id}-option-${value}`)
            .h(30)
            .px(8)
            .gap(8)
            .items_center()
            .rounded(6)
            .text_size(13)
            .text_color(t.foreground)
            .cursor_pointer()
            .role("list_box_option")
            .aria_selected(value === now)
            .when(i === this.menuIndex, (el) => el.aria_active_descendant().bg(activeFill(t)))
            .hover((s) => s.bg(activeFill(t)))
            .on_click((_e, cx) => pick(value, cx))
            .child(div().flex_1().truncate().child(label))
            .when(value === now, (el) => el.child(svg(I("check")).size(12).text_color(t.accent))),
        ),
      ));
    // Base owns the open state and moving the keyboard onto the list; the list moves its highlight.
    return Select.new(id)
      .accessibility_label(label)
      .open(open)
      .when(open, (el) => el.track_focus(this.triggerFocus))
      .content_focus_handle(this.menuFocus)
      .on_open_change((value, cx) => setOpen(value, cx))
      .child(Popup.new(`${id}-popup`, trigger).anchor("top_right").when(open, (el) => el.content(menu)));
  }

  // The files of every x-sounds folder the settings name, once: sound packs don't change while
  // the dialog is open.
  async loadSoundFiles() {
    const folders = new Set(this.mods.flatMap((m) => m.fields.filter((f) => f.type === "sound" && f.sounds).map((f) => f.sounds)));
    for (const folder of folders) {
      if (this.soundFiles[folder]) continue;
      const dir = `${appHome()}/${folder}`;
      const r = await exec("sh", ["-c", SOUND_FILES, "sh", dir]).catch(() => null);
      this.soundFiles[folder] = (r?.stdout ?? "").split("\n").filter(Boolean).sort((a, b) => a.localeCompare(b))
        .map((name) => ({ path: `${dir}/${name}`, name: name.replace(/\.[^.]+$/, "") }));
    }
  }

  // A sound setting's list: none, Herdr's own, then its pack's files (as paths), or without a
  // pack the Sounds folders' names, and last a value set by hand that is none of them. A plain
  // name the pack holds ("Tink", from before the pack) stands in for that file's row.
  soundChoices(field, now) {
    const key = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const choices = { __proto__: null, "": "No sound", herdr: "Herdr" };
    const files = this.soundFiles[field.sounds] ?? [];
    const mine = typeof now === "string" && !now.includes("/") ? key(now) : null;
    for (const f of files) {
      if (key(f.name) === mine) choices[now] = f.name;
      else choices[f.path] = f.name;
    }
    if (!files.length) for (const name of this.sounds) choices[name] = name;
    if (typeof now === "string" && !(now in choices)) choices[now] = now.split("/").at(-1).replace(/\.[^.]+$/, "");
    return choices;
  }

  // Plays a sound as the setting would: Herdr's own by the setting's last key part (blocked or done).
  playSound(field, value) {
    if (!value) return;
    if (value === "herdr") return playSound(field.key.endsWith("blocked") ? "blocked" : "done");
    if (window()?.platform !== "macos") return playSound(value);
    exec("sh", ["-c", SOUND_PLAY, "sh", value, home()]).catch(() => {});
  }

  // − value +
  stepper(t, id, value, step, onStep) {
    const b = (k, label, by) =>
      div()
        .id(`${id}-${k}`)
        .w(28)
        .h(28)
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .text_size(13)
        .text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => onStep(by, cx))
        .child(label);
    return h_flex()
      .items_center()
      .rounded(7)
      .border_1()
      .border_color(t.border)
      .bg(t.raised)
      .overflow_hidden()
      .child(b("minus", "−", -step))
      .child(div().min_w(54).px(6).text_size(13).text_color(t.foreground).flex().justify_center().child(String(value)))
      .child(b("plus", "+", step));
  }

  // Text boxes for the settings typed in. Herdr allows making them only outside render,
  // so they're made here, after each load.
  makeInputs() {
    for (const mod of this.mods) {
      if (!mod.manifest) continue;
      for (const field of mod.fields)
        if (this.usesBox(field, getPath(mod.manifest.settings, field.key))) this.makeInput(mod.name, field);
    }
  }

  usesBox(field, value) {
    const shown = value === undefined ? field.default : value;
    if (field.type === "boolean") return false;
    if (field.type === "choice" && field.choices) return false;
    if (field.type === "sound") return false;
    return !(field.type === "number" && typeof shown === "number");
  }

  makeInput(name, field) {
    const id = `${name}:${field.key}`;
    if (this.inputs[id]) return;
    const value = getPath(this.mods.find((m) => m.name === name)?.manifest?.settings, field.key);
    const shown = boxValue(field, value);
    // A JSON setting gets a multi-line editor with highlighting. Enter there is a new line,
    // so it saves only when it loses focus.
    const json = field.type === "json";
    const t = theme();
    const state = json
      ? EditorState.new({
          language: "json",
          value: shown,
          line_numbers: false,
          folding: false,
          soft_wrap: true,
          // The colours of syntaxColors in Myazin Files; true and false are constants there.
          syntax: { string: t.ansi2, number: t.ansi1, constant: t.ansi6, boolean: t.ansi6 },
        })
      : InputState.new({ placeholder: field.default === undefined ? "" : showValue(field.default) });
    if (!json) state.set_value(shown);
    const box = (this.inputs[id] = { state, focused: false, shown });
    // Saves on Enter in a text box, or when either loses focus.
    const commit = (cx) => {
      const now = this.mods.find((m) => m.name === name);
      const f = now?.manifest && now.fields.find((x) => x.key === field.key);
      if (!f) return;
      const typed = state.value();
      if (typed === boxValue(f, getPath(now.manifest.settings, f.key))) return;
      const parsed = parseInput(f, typed);
      if (parsed.error) this.refused[id] = parsed.error;
      else {
        delete this.refused[id];
        this.change(name, [[f.key, parsed.value]], cx);
      }
      cx.notify();
    };
    state.on("focus", (_e, cx) => {
      box.focused = true;
      cx.notify();
    });
    state.on("blur", (_e, cx) => {
      box.focused = false;
      commit(cx);
    });
    state.on("submit", (_e, cx) => commit(cx));
  }

  // A box's text follows the file while the person isn't typing in it.
  follow(id, box, field, value) {
    const shown = boxValue(field, value);
    if (box.focused || box.shown === shown) return;
    box.state.set_value(shown);
    box.shown = shown;
    delete this.refused[id];
  }

  // The frame of a box typed in: red when what was typed was refused, accent while typing.
  boxFrame(t, id, box) {
    return div()
      .rounded(7)
      .border(fieldLine())
      .border_color(this.refused[id] ? t.ansi1 : fieldBorder(t, box.focused));
  }

  textBox(t, mod, field, value) {
    const id = `${mod.name}:${field.key}`;
    const box = this.inputs[id];
    if (!box) return div().text_size(13).text_color(t.dim).child(showValue(value));
    this.follow(id, box, field, value);
    return this.boxFrame(t, id, box)
      .w(field.type === "text" || field.type === "list" ? 240 : 120)
      .h(28)
      .px(8)
      .flex()
      .items_center()
      .text_size(13)
      .child(Input.new(box.state).h(26).w_full().text_color(t.foreground));
  }

  // A JSON setting's editor, the full width of its row, under it.
  jsonBox(t, mod, field, value) {
    const id = `${mod.name}:${field.key}`;
    const box = this.inputs[id];
    if (!box) return div().text_size(13).text_color(t.dim).child(boxValue(field, value));
    this.follow(id, box, field, value);
    return this.boxFrame(t, id, box).w_full().h(JSON_HEIGHT).p(6).child(Editor.new(box.state).size_full());
  }

  control(t, mod, field, value) {
    const id = `bc-${mod.name}-${field.key}`;
    const set = (v, cx) => this.change(mod.name, [[field.key, v]], cx);
    const shown = value === undefined ? field.default : value;
    if (field.type === "boolean") return this.toggle(t, id, shown === true, (cx) => set(!(shown === true), cx));
    if (field.type === "choice" && field.choices)
      return Object.keys(field.choices).length <= 4
        ? this.segments(t, id, field.choices, shown, (v, cx) => set(v, cx))
        : this.dropdown(t, id, field.title, field.choices, shown, (v, cx) => set(v, cx));
    if (field.type === "sound") {
      const choices = this.soundChoices(field, shown);
      return this.dropdown(t, id, field.title, choices, shown ?? "", (v, cx) => { set(v, cx); this.playSound(field, v); }, (v) => this.playSound(field, v), 320);
    }
    if (field.type === "number" && typeof shown === "number") {
      const clamp = (v) => Math.min(field.max ?? Infinity, Math.max(field.min ?? -Infinity, v));
      return h_flex()
        .gap(6)
        .items_center()
        .child(this.stepper(t, id, shown, field.step, (by, cx) => set(clamp(shown + by), cx)))
        .when(Boolean(field.unit), (el) => el.child(div().text_size(12.8).text_color(t.dim).child(field.unit)));
    }
    if (field.type === "json") return this.jsonBox(t, mod, field, value);
    return this.textBox(t, mod, field, value);
  }

  // One setting: what it is on the left, the control on the right, any problem under it.
  // A JSON setting's editor goes under it instead, the row's full width.
  row(t, mod, field) {
    const value = getPath(mod.manifest.settings, field.key);
    const id = `${mod.name}:${field.key}`;
    const refused = this.refused[id];
    const problem = refused ?? this.notes[id] ?? problemWith(field, value);
    const changed = isChanged(field, value);
    const about = field.description;
    const json = field.type === "json";
    const header = h_flex()
      .w_full()
      .gap(16)
      .items_center()
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(3)
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .child(div().text_size(13).text_color(t.foreground).child(field.title))
              .when(changed, (el) => el.child(div().w(6).h(6).rounded_full().bg(t.accent))),
          )
          .when(Boolean(about), (el) =>
            el.child(div().text_size(12.8).line_height("18px").text_color(t.dim).child(about)),
          )
          .child(div().text_size(11).text_color(t.dim).font_family("JetBrains Mono").child(field.key))
          .when(Boolean(problem), (el) => el.child(div().text_size(12.8).text_color(t.ansi1).child(problem))),
      )
      // Reset also takes back typed text that was refused, which the file never got.
      .when(changed || Boolean(refused), (el) =>
        el.child(
          div()
            .id(`bc-reset-${mod.name}-${field.key}`)
            .flex_none()
            .px(6)
            .py(3)
            .rounded(6)
            .text_size(12)
            .text_color(t.dim)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            // A JSON default is many lines, too long for a tooltip.
            .tooltip(json ? "Back to the default" : `Back to ${showValue(field.default) || "the default"}`)
            .on_click((_e, cx) => this.reset(mod, field, cx))
            .child("Reset"),
        ),
      )
      .when(!json, (el) => el.child(div().flex_none().child(this.control(t, mod, field, value))));
    return v_flex()
      .w_full()
      .gap(10)
      .py(12)
      .border_b(1)
      .border_color(t.border)
      .child(header)
      .when(json, (el) => el.child(this.control(t, mod, field, value)));
  }

  // Every mod folder: the person's own, then Herdr's, with its version, where it's used, and
  // a way to its settings.
  installedPage(t) {
    const shown = layout();
    const group = (rows) =>
      v_flex()
        .pt(6)
        .children(
          rows.map((row) => {
            const use = modUse(row.name, shown, this.keys);
            const settings = this.mods.some((m) => m.name === row.name);
            return h_flex()
              .id(`bc-installed-${row.name}`)
              .w_full()
              .gap(16)
              .py(10)
              .items_center()
              .border_b(1)
              .border_color(t.border)
              .child(
                v_flex()
                  .flex_1()
                  .min_w(0)
                  .gap(2)
                  .child(div().text_size(13).text_color(t.foreground).truncate().child(row.title))
                  .child(
                    div()
                      .text_size(11)
                      .text_color(t.dim)
                      .font_family("JetBrains Mono")
                      .child(row.missing ? `${row.name} · no mod.json` : row.name),
                  ),
              )
              .child(div().flex_none().w(60).text_size(12.8).text_color(t.dim).child(row.version ?? ""))
              .child(
                div()
                  .flex_none()
                  .w(110)
                  .text_size(12.8)
                  .text_color(use ? t.muted : t.dim)
                  .child(USE[use] ?? "Not used here"),
              )
              .child(
                div()
                  .flex_none()
                  .w(80)
                  .flex()
                  .justify_end()
                  .when(settings, (el) =>
                    el.child(
                      this.button(t, `bc-installed-settings-${row.name}`, "Settings", (cx) => {
                        this.section = row.name;
                        this.handle.focus();
                        cx.notify();
                      }),
                    ),
                  ),
              );
          }),
        );
    const rows = filterInstalled(this.installed, this.installedTab, this.installedSearch.value());
    const count = (tab) => this.installed.filter((r) => r.herdr === (tab === "herdr")).length;
    const tabs = Object.fromEntries(Object.entries(INSTALLED_TABS).map(([id, label]) => [id, `${label} ${count(id)}`]));
    return v_flex()
      .child(
        h_flex()
          .h(30)
          .gap(10)
          .items_center()
          .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Installed mods"))
          .child(div().text_size(12.8).text_color(t.dim).child(String(this.installed.length))),
      )
      .child(
        div()
          .pt(4)
          .text_size(12.8)
          .text_color(t.dim)
          .child(
            this.installedTab === "herdr"
              ? "Herdr's own mods, which it replaces on every start. Where each is used is for the layout on screen now."
              : "Every mod you added to mods/. Where each is used is for the layout on screen now.",
          ),
      )
      .child(
        h_flex()
          .pt(14)
          .pb(4)
          .gap(12)
          .items_center()
          .child(
            this.segments(t, "bc-installed-tab", tabs, this.installedTab, (tab, cx) => {
              this.installedTab = tab;
              cx.notify();
            }),
          )
          .child(div().flex_1())
          .child(
            div()
              .w(220)
              .h(28)
              .px(8)
              .flex()
              .items_center()
              .rounded(7)
              .border(fieldLine())
              .border_color(fieldBorder(t, this.installedFocused))
              .text_size(13)
              .child(Input.new(this.installedSearch).h(26).w_full().text_color(t.foreground)),
          ),
      )
      .when(rows.length > 0, (el) => el.child(group(rows)))
      .when(!rows.length, (el) =>
        el.child(
          div()
            .py(14)
            .text_size(13)
            .text_color(t.dim)
            .child(this.installedSearch.value().trim() ? "No mods match your search." : "No mods here."),
        ),
      );
  }

  page(t, mod) {
    if (this.section === INSTALLED) return this.installedPage(t);
    const fields = mod.manifest ? mod.fields : [];
    const changed = fields.filter((f) => isChanged(f, getPath(mod.manifest.settings, f.key)));
    // Grouped by the first part of the key; one-part keys go first, with no heading.
    const groups = [];
    for (const field of fields) {
      const name = field.key.includes(".") ? field.key.split(".")[0] : "";
      let group = groups.find((g) => g.name === name);
      if (!group) groups.push((group = { name, fields: [] }));
      group.fields.push(field);
    }
    groups.sort((a, b) => (a.name === "" ? -1 : b.name === "" ? 1 : 0));
    const saveNote = this.notes[`${mod.name}:*`];
    return v_flex()
      .child(
        h_flex()
          .h(30)
          .gap(10)
          .items_center()
          .child(div().text_size(13).font_semibold().text_color(t.foreground).child(this.titleOf(mod)))
          .when(Boolean(mod.manifest?.version), (el) =>
            el.child(div().text_size(12.8).text_color(t.dim).child(mod.manifest.version)),
          )
          .child(div().flex_1())
          .when(changed.length > 0, (el) =>
            el.child(
              this.button(t, `bc-reset-all-${mod.name}`, "Reset all", (cx) =>
                this.change(mod.name, changed.map((f) => [f.key, f.default]), cx),
              ),
            ),
          ),
      )
      .child(
        div()
          .pt(4)
          .text_size(12.8)
          .text_color(t.dim)
          .child(`Saved to mods/${mod.name}/mod.json, which the mod reloads at once.`),
      )
      .when(Boolean(mod.error), (el) => el.child(div().pt(14).text_size(13).text_color(t.ansi1).child(mod.error)))
      .when(Boolean(saveNote), (el) => el.child(div().pt(14).text_size(13).text_color(t.ansi1).child(saveNote)))
      .children(
        groups.map((g) =>
          v_flex()
            .when(Boolean(g.name), (el) => el.child(this.heading(t, g.name.replaceAll("_", " "))))
            .when(!g.name, (el) => el.pt(10))
            .children(g.fields.map((f) => this.row(t, mod, f))),
        ),
      );
  }

  nav(t) {
    return v_flex()
      .flex_none()
      .w(190)
      .h_full()
      .p(10)
      .gap(2)
      .border_r(1)
      .border_color(t.border)
      .child(div().px(10).pt(6).pb(12).text_size(13).font_semibold().text_color(t.foreground).child("Myazin's Settings"))
      .child(this.navItem(t, INSTALLED, "Installed mods", false))
      .child(div().mx(10).my(6).h(1).bg(t.border))
      .child(
        div()
          .id("bc-nav")
          .flex_1()
          .min_h(0)
          .overflow_y_scroll()
          .child(
            v_flex()
              .gap(2)
              .children(
                this.mods.map((mod) =>
                  this.navItem(t, mod.name, this.titleOf(mod), Boolean(mod.error)),
                ),
              ),
          ),
      )
      .child(this.button(t, "bc-herdr", "Herdr settings", () => {
        this.close();
        run("app.settings");
      }));
  }

  // One entry in the list on the left: a mod's settings, or the Installed page.
  navItem(t, section, label, attention) {
    const on = section === this.section;
    return h_flex()
      .id(section === INSTALLED ? "bc-s-installed" : `bc-s-${section}`)
      .gap(10)
      .px(10)
      .py(7)
      .items_center()
      .rounded(7)
      .cursor_pointer()
      .bg(on ? activeFill(t) : "#00000000")
      .hover((s) => s.bg(on ? activeFill(t) : t.hover))
      .on_click((_e, cx) => {
        this.section = section;
        this.handle.focus();
        cx.notify();
      })
      .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(on ? t.foreground : t.muted).child(label))
      .when(Boolean(attention), (el) => el.child(div().w(7).h(7).rounded(4).bg(t.ansi1)));
  }

  render(cx) {
    const t = theme();
    const mod = this.mods.find((m) => m.name === this.section);
    return h_flex()
      .id("myazin-settings")
      .track_focus(this.handle)
      .size_full()
      .min_h(0)
      .items_start()
      .bg(t.popover)
      // A press anywhere lets go of the dropdown the arrows drive; its own click takes them back.
      .on_mouse_down("left", () => {
        this.keyDropdown = null;
      })
      .on_key_down((e, cx) => {
        if ((e.key === "up" || e.key === "down") && this.keyDropdown?.step && !this.openMenu) {
          cx.stop_propagation();
          this.keyDropdown.step(e.key === "down" ? 1 : -1, cx);
          cx.notify();
          return;
        }
        if (e.key === "escape" && this.keyDropdown) {
          cx.stop_propagation();
          this.keyDropdown = null;
          cx.notify();
          return;
        }
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(this.nav(t))
      .child(
        div()
          .relative()
          .flex_1()
          .min_w(0)
          .h_full()
          .child(
            div()
              .id("bc-body")
              .size_full()
              .overflow_y_scroll()
              .child(
                div()
                  .px(28)
                  .py(22)
                  .child(this.loaded ? this.page(t, mod) : div().text_size(13).text_color(t.dim).child("Loading…")),
              ),
          )
          .child(Scrollbar.vertical("bc-body").mode("always").absolute().inset_0()),
      );
  }
}
